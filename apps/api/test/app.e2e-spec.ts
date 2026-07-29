import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { Server } from 'http';

import { AppModule } from './../src/app.module';
import { OpenRouterClient } from './../src/classification/llm/openrouter.client';
import { TriageProcessor } from './../src/processing/triage.processor';
import { AppConfigService } from './../src/config/app-config.service';
import { SettingsService } from './../src/config/settings.service';

/** Το σχήμα της απάντησης του Terminus, όσο χρειάζεται εδώ. */
interface HealthBody {
  status: string;
  details: Record<string, { status: string; message?: string }>;
  /** Οι indicators που έπεσαν — υπάρχει μόνο σε 503. */
  error?: Record<string, { status: string; message?: string }>;
}

const bodyOf = (response: { body: unknown }): HealthBody =>
  response.body as HealthBody;

/**
 * Ανεβάζει ολόκληρο το `AppModule` πάνω στις **πραγματικές** εξαρτήσεις του
 * `.env` (Mongo και Redis του `docker-compose.yml`). Είναι σκόπιμο: το μόνο
 * πράγμα που αποδεικνύει ότι τα health checks λένε την αλήθεια είναι να
 * χτυπηθούν με ζωντανές υποδομές.
 *
 * Το app σηκώνεται **μία φορά** (`beforeAll`): κάθε boot ανοίγει σύνδεση
 * Mongo, σύνδεση Redis και έναν BullMQ worker — ένα boot ανά test θα άνοιγε
 * και θα έκλεινε δεκάδες συνδέσεις χωρίς κανένα κέρδος σε απομόνωση.
 */
describe('AppModule (e2e)', () => {
  let app: INestApplication<App>;
  const httpServer = (): Server => app.getHttpServer() as Server;
  let config: AppConfigService;
  let settings: SettingsService;

  /**
   * Είχε ξεκινήσει ο BullMQ worker τη στιγμή που δηλώθηκε η pipeline;
   * `null` = όχι, δηλαδή η σειρά είναι η σωστή (δες `TriageProcessor`).
   */
  let workerWhenPipelineRegistered: unknown = 'δεν δηλώθηκε ποτέ pipeline';

  beforeAll(async () => {
    // Καμία παράκαμψη: η γνήσια μέθοδος εκτελείται κανονικά — απλώς
    // σημειώνουμε αν ο worker είχε ήδη ξεκινήσει τη στιγμή της δήλωσης.
    // Η αναφορά δεν μένει ποτέ αδέσμευτη: καλείται με ρητό `.call(this, …)`.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const register = TriageProcessor.prototype.setPipeline;
    jest
      .spyOn(TriageProcessor.prototype, 'setPipeline')
      .mockImplementation(function (this: TriageProcessor, handler) {
        workerWhenPipelineRegistered = this.getWorker();
        register.call(this, handler);
      });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      // Ο έλεγχος του D10 δεν τρέχει πια στο boot (T29/D18) αλλά από το
      // `/health/ready`, το οποίο **αυτό** το test χτυπά. Ο λόγος που τον
      // αντικαθιστούμε μένει ο ίδιος: δεν θέλουμε τα health endpoints να
      // εξαρτώνται από δίκτυο και από τρίτο API. Ο ίδιος ο έλεγχος καλύπτεται
      // από το `openrouter.client.spec.ts` και παραμένει ενεργός στην παραγωγή.
      .overrideProvider(OpenRouterClient)
      .useValue({
        verifyModelSupportsStructuredOutputs: () =>
          Promise.resolve({ supported: true }),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    config = app.get(AppConfigService);
    settings = app.get(SettingsService);
  }, 60_000);

  afterAll(async () => {
    await app.close();
  }, 30_000);

  /**
   * Το `metricsRequireAuth` είναι πλέον **λειτουργική** ρύθμιση (D17): έρχεται
   * από τον `SettingsService` (Mongo → env → default), όχι από το
   * `AppConfigService`. Το `ADMIN_BEARER_TOKEN` μένει bootstrap secret.
   */
  const metricsRequireAuth = async (): Promise<boolean> =>
    (await settings.snapshot()).metricsRequireAuth;

  /** Χτυπά το `/metrics` με token μόνο όταν η ρύθμιση το απαιτεί. */
  const requestMetrics = async () => {
    const call = request(httpServer()).get('/metrics');
    return (await metricsRequireAuth())
      ? call.set('Authorization', `Bearer ${config.adminBearerToken}`)
      : call;
  };

  it('σηκώνεται χωρίς σφάλμα', () => {
    expect(app).toBeDefined();
  });

  describe('wiring της pipeline (T22)', () => {
    it('δηλώνει την pipeline στον worker πριν αυτός αρχίσει να καταναλώνει', () => {
      // `null` = ο worker δεν είχε δημιουργηθεί ακόμη όταν δηλώθηκε η
      // pipeline. Οτιδήποτε άλλο σημαίνει ότι υπήρξε παράθυρο στο οποίο ένα
      // job θα καταναλωνόταν χωρίς να εκτελεστεί κανένα stage.
      expect(workerWhenPipelineRegistered).toBeNull();
    });

    it('έχει ενεργό worker μετά το boot', () => {
      expect(app.get(TriageProcessor).getWorker()).not.toBeNull();
    });
  });

  describe('GET /health', () => {
    it('απαντά 200 με Mongo και Redis σε κατάσταση up', async () => {
      const response = await request(httpServer()).get('/health');

      expect(response.status).toBe(200);
      expect(bodyOf(response).status).toBe('ok');
      expect(bodyOf(response).details.mongodb.status).toBe('up');
      expect(bodyOf(response).details.redis.status).toBe('up');
    });
  });

  describe('GET /health/ready', () => {
    /**
     * Το Terminus βάζει τους indicators στο `details` όταν όλα είναι up και
     * στο `error` όταν κάτι έπεσε — εδώ μας ενδιαφέρει η κατάσταση καθενός,
     * όχι σε ποιο από τα δύο κλειδιά κατέληξε.
     */
    const indicatorsOf = (response: {
      body: unknown;
    }): Record<string, { status: string }> => ({
      ...bodyOf(response).details,
      ...(bodyOf(response).error ?? {}),
    });

    it('επιβεβαιώνει ότι Mongo, Redis και ο BullMQ worker είναι ζωντανά', async () => {
      const indicators = indicatorsOf(
        await request(httpServer()).get('/health/ready'),
      );

      expect(indicators.mongodb.status).toBe('up');
      expect(indicators.redis.status).toBe('up');
      expect(indicators.triage_worker.status).toBe('up');
    });

    /**
     * D18: το readiness είναι 200 **μόνο** όταν το instance μπορεί όντως να
     * δουλέψει μηνύματα — δηλαδή και οι ρυθμίσεις είναι στη θέση τους.
     *
     * Το test δεν προδικάζει την κατάσταση **αυτού** του περιβάλλοντος: αν το
     * `.env`/η βάση δεν έχουν τις υποχρεωτικές λειτουργικές ρυθμίσεις, το
     * σωστό αποτέλεσμα είναι 503 με τη λίστα τους — και αυτό ακριβώς ελέγχεται
     * εδώ, ως **συνέπεια**. Η ίδια η κατάσταση `UNCONFIGURED` δοκιμάζεται
     * ντετερμινιστικά στο `test/e2e/unconfigured.e2e-spec.ts`.
     */
    it('απαντά 200 ή 503 ανάλογα με το αν οι ρυθμίσεις είναι πλήρεις', async () => {
      const response = await request(httpServer()).get('/health/ready');
      const indicators = indicatorsOf(response);

      expect(indicators.settings).toBeDefined();
      expect(response.status).toBe(
        indicators.settings.status === 'up' ? 200 : 503,
      );
    });
  });

  describe('GET /metrics', () => {
    it('επιστρέφει τις μετρικές του T24 σε Prometheus format', async () => {
      const response = await requestMetrics();

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('text/plain');
      for (const name of [
        'triage_messages_total',
        'triage_llm_latency_ms',
        'triage_llm_tokens_total',
        'triage_queue_depth',
        'triage_failures_total',
        'triage_circuit_breaker_open',
        'triage_poll_cycle_ms',
      ]) {
        expect(response.text).toContain(`# TYPE ${name} `);
      }
    });

    it('διαβάζει πραγματικό βάθος ουράς από το Redis', async () => {
      const response = await requestMetrics();

      expect(response.text).toMatch(/^triage_queue_depth \d+$/m);
    });

    it('με metricsRequireAuth=true απορρίπτει αίτημα χωρίς token', async () => {
      if (!(await metricsRequireAuth())) {
        // Το `.env` αυτού του περιβάλλοντος έχει την προστασία απενεργοποιημένη
        // — ο έλεγχος του 401 καλύπτεται από το unit test του controller.
        return;
      }

      const response = await request(httpServer()).get('/metrics');

      expect(response.status).toBe(401);
    });
  });
});
