import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { Server } from 'http';

import { AppModule } from './../src/app.module';
import { AppConfigService } from './../src/config/app-config.service';

/** Το σχήμα της απάντησης του Terminus, όσο χρειάζεται εδώ. */
interface HealthBody {
  status: string;
  details: Record<string, { status: string; message?: string }>;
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

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    config = app.get(AppConfigService);
  }, 60_000);

  afterAll(async () => {
    await app.close();
  }, 30_000);

  /** Χτυπά το `/metrics` με token μόνο όταν το config το απαιτεί. */
  const requestMetrics = () => {
    const call = request(httpServer()).get('/metrics');
    return config.metricsRequireAuth
      ? call.set('Authorization', `Bearer ${config.adminBearerToken}`)
      : call;
  };

  it('σηκώνεται χωρίς σφάλμα', () => {
    expect(app).toBeDefined();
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
    it('απαντά 200 και επιβεβαιώνει ότι ο BullMQ worker τρέχει', async () => {
      const response = await request(httpServer()).get('/health/ready');

      expect(response.status).toBe(200);
      expect(bodyOf(response).details.triage_worker.status).toBe('up');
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

    it('με METRICS_REQUIRE_AUTH=true απορρίπτει αίτημα χωρίς token', async () => {
      if (!config.metricsRequireAuth) {
        // Το `.env` αυτού του περιβάλλοντος έχει την προστασία απενεργοποιημένη
        // — ο έλεγχος του 401 καλύπτεται από το unit test του controller.
        return;
      }

      const response = await request(httpServer()).get('/metrics');

      expect(response.status).toBe(401);
    });
  });
});
