import { INestApplication } from '@nestjs/common';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Connection, Model } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import type {
  MessageListView,
  ProcessedMessageDetail,
  StatsView,
} from '@auto-tickets/shared';

import { MessagesController } from '../src/admin/messages.controller';
import { BearerGuard } from '../src/admin/bearer.guard';
import { StatsService } from '../src/admin/stats.service';
import { AppConfigService } from '../src/config/app-config.service';
import { PersistenceModule } from '../src/persistence/persistence.module';
import {
  ClassificationAudit,
  ClassificationAuditDocument,
} from '../src/persistence/schemas/classification-audit.schema';
import {
  ProcessedMessage,
  ProcessedMessageDocument,
} from '../src/persistence/schemas/processed-message.schema';

const ADMIN_TOKEN = 'e2e-admin-token-0123456789';

interface ErrorBody {
  statusCode: number;
  message?: string;
  errors?: { param: string; message: string }[];
}

const decision = (overrides: Record<string, unknown> = {}) => ({
  isSupportRequest: true,
  confidence: 0.87,
  reasoning: 'αναλυτική αιτιολόγηση που δεν ανήκει στη λίστα',
  category: 'hosting',
  priority: 'Normal',
  suggestedSubject: 'Πρόβλημα φιλοξενίας',
  summary: 'σύνοψη',
  containsCredentials: false,
  department: 'support',
  departmentConfidence: 0.79,
  ...overrides,
});

/**
 * **End-to-end του read-model του admin** (T42) πάνω σε αληθινή Mongo: λίστα
 * με φίλτρα, λεπτομέρεια με audit, aggregates.
 *
 * Τι είναι πραγματικό: η Mongo (`MongoMemoryServer` — standalone αρκεί, καμία
 * εγγραφή δεν γίνεται μέσα σε transaction εδώ), τα schemas, τα indexes και τα
 * repositories. Τι λείπει επίτηδες: **κάθε** εξωτερικό service. Τα endpoints
 * του T42 δεν καλούν Zoho ούτε OpenRouter — αν κάποτε αρχίσουν, αυτό το test
 * θα σκάσει με `Nest can't resolve dependencies`, που είναι ακριβώς το
 * επιθυμητό δίχτυ.
 */
describe('Read-only endpoints του admin (e2e)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let app: INestApplication<App>;
  let messages: Model<ProcessedMessageDocument>;
  let audits: Model<ClassificationAuditDocument>;

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

  const anonymous = (path: string) => request(app.getHttpServer()).get(path);

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();

    const moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(mongod.getUri()), PersistenceModule],
      controllers: [MessagesController],
      providers: [
        StatsService,
        BearerGuard,
        {
          provide: AppConfigService,
          useValue: { adminBearerToken: ADMIN_TOKEN },
        },
      ],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    messages = moduleRef.get<Model<ProcessedMessageDocument>>(
      getModelToken(ProcessedMessage.name),
    );
    audits = moduleRef.get<Model<ClassificationAuditDocument>>(
      getModelToken(ClassificationAudit.name),
    );
    await connection.syncIndexes();

    app = moduleRef.createNestApplication();
    await app.init();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (connection) {
      await connection.close();
    }
    if (mongod) {
      await mongod.stop();
    }
    // Το κλείσιμο της in-memory Mongo ξεπερνά συχνά το προεπιλεγμένο όριο των
    // 5s του jest — και ένα timeout στο teardown θα εμφανιζόταν ως αποτυχία
    // suite που δεν έχει καμία σχέση με τη συμπεριφορά που ελέγχεται.
  }, 60_000);

  afterEach(async () => {
    await messages.deleteMany({});
    await audits.deleteMany({});
  });

  /** Τέσσερα μηνύματα με ρητούς χρόνους, statuses και μονοπάτια. */
  const seed = async (): Promise<void> => {
    await messages.insertMany([
      {
        zohoMessageId: 'msg-ticketed',
        zohoThreadId: 'thread-1',
        folderId: 'F-inbox',
        fromAddress: 'pelatis@example.com',
        subject: 'Δεν ανοίγει το site μου',
        receivedTime: new Date('2026-07-20T10:00:00.000Z'),
        status: 'TICKETED',
        decisionPath: 'LLM',
        decision: decision(),
        deskTicketId: 'TCK-1',
        attempts: 1,
        shadowMode: false,
      },
      {
        zohoMessageId: 'msg-review',
        folderId: 'F-inbox',
        fromAddress: 'allos@example.com',
        subject: 'Ερώτηση για τιμολόγιο (10.5 ευρώ)',
        receivedTime: new Date('2026-07-21T10:00:00.000Z'),
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
        decision: decision({ confidence: 0.42, category: 'billing' }),
        decisionReason: 'LOW_CONFIDENCE',
        attempts: 2,
        lastError: 'χαμηλή βεβαιότητα',
        shadowMode: true,
      },
      {
        zohoMessageId: 'msg-skipped',
        folderId: 'F-inbox',
        fromAddress: 'newsletter@example.com',
        subject: 'Ενημερωτικό δελτίο',
        receivedTime: new Date('2026-07-22T10:00:00.000Z'),
        status: 'SKIPPED',
        decisionPath: 'RULE',
        decisionReason: 'AUTO_SUBMITTED',
        attempts: 0,
        shadowMode: false,
      },
      {
        zohoMessageId: 'msg-claimed',
        folderId: 'F-inbox',
        fromAddress: 'kapoios@example.com',
        subject: 'Χωρίς απόφαση ακόμη',
        receivedTime: new Date('2026-07-23T10:00:00.000Z'),
        status: 'CLAIMED',
        attempts: 0,
        shadowMode: false,
      },
    ]);
  };

  describe('Bearer guard', () => {
    it('χωρίς token κανένα από τα τρία endpoints δεν απαντά (401)', async () => {
      await anonymous('/admin/messages').expect(401);
      await anonymous('/admin/messages/msg-ticketed').expect(401);
      await anonymous('/admin/stats').expect(401);
    });

    it('με λάθος token επίσης 401', async () => {
      await request(app.getHttpServer())
        .get('/admin/messages')
        // Μόνο ASCII: το Node απορρίπτει μη latin-1 χαρακτήρες σε header πριν
        // καν φύγει το αίτημα, οπότε ένα «λάθος» token με ελληνικά δεν θα
        // δοκίμαζε ποτέ τον guard.
        .set('Authorization', 'Bearer wrong-token-9876543210')
        .expect(401);
    });
  });

  describe('GET /admin/messages', () => {
    it('επιστρέφει τα μηνύματα νεότερα πρώτα, με τα totals της σελίδας', async () => {
      await seed();

      const body = (await get('/admin/messages').expect(200))
        .body as MessageListView;

      expect(body.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-claimed',
        'msg-skipped',
        'msg-review',
        'msg-ticketed',
      ]);
      expect(body).toMatchObject({ total: 4, page: 1, pageSize: 25 });
    });

    it('σελιδοποιεί χωρίς να χάνει το συνολικό πλήθος', async () => {
      await seed();

      const first = (await get('/admin/messages?page=1&pageSize=2').expect(200))
        .body as MessageListView;
      const second = (
        await get('/admin/messages?page=2&pageSize=2').expect(200)
      ).body as MessageListView;

      expect(first.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-claimed',
        'msg-skipped',
      ]);
      expect(second.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-review',
        'msg-ticketed',
      ]);
      expect(second.total).toBe(4);
    });

    it('η λίστα δεν κουβαλά ολόκληρη την απόφαση — μόνο την περίληψή της', async () => {
      await seed();

      const body = (await get('/admin/messages?status=TICKETED').expect(200))
        .body as MessageListView;

      expect(body.items[0].decision).toEqual({
        category: 'hosting',
        department: 'support',
        confidence: 0.87,
      });
      expect(JSON.stringify(body)).not.toContain('αναλυτική αιτιολόγηση');
      expect(JSON.stringify(body)).not.toContain('lastError');
    });

    it('φιλτράρει ανά status', async () => {
      await seed();

      const body = (
        await get('/admin/messages?status=NEEDS_REVIEW').expect(200)
      ).body as MessageListView;

      expect(body.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-review',
      ]);
      expect(body.total).toBe(1);
    });

    it('φιλτράρει ανά decisionPath', async () => {
      await seed();

      const body = (await get('/admin/messages?decisionPath=RULE').expect(200))
        .body as MessageListView;

      expect(body.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-skipped',
      ]);
    });

    /** D37/T99 — «δείξε μου όλα όσα κόπηκαν ως AUTO_SUBMITTED». */
    it('φιλτράρει ανά reason SKIP', async () => {
      await seed();

      const body = (
        await get('/admin/messages?reason=AUTO_SUBMITTED').expect(200)
      ).body as MessageListView;

      expect(body.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-skipped',
      ]);
    });

    it('φιλτράρει ανά reason NEEDS_REVIEW το ίδιο — δεν είναι μόνο για SKIP', async () => {
      await seed();

      const body = (
        await get('/admin/messages?reason=LOW_CONFIDENCE').expect(200)
      ).body as MessageListView;

      expect(body.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-review',
      ]);
    });

    it('reason μαζί με status τέμνονται, δεν αντικαθιστά το ένα το άλλο', async () => {
      await seed();

      const matching = (
        await get(
          '/admin/messages?status=SKIPPED&reason=AUTO_SUBMITTED',
        ).expect(200)
      ).body as MessageListView;
      const empty = (
        await get(
          '/admin/messages?status=NEEDS_REVIEW&reason=AUTO_SUBMITTED',
        ).expect(200)
      ).body as MessageListView;

      expect(matching.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-skipped',
      ]);
      expect(empty.items).toEqual([]);
    });

    it('απορρίπτει με 422 άγνωστο reason', async () => {
      await get('/admin/messages?reason=ΑΓΝΩΣΤΟ').expect(422);
    });

    it('φιλτράρει ανά εύρος receivedTime', async () => {
      await seed();

      const body = (
        await get(
          '/admin/messages?from=2026-07-21T00:00:00.000Z&to=2026-07-22T23:59:59.000Z',
        ).expect(200)
      ).body as MessageListView;

      expect(body.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-skipped',
        'msg-review',
      ]);
    });

    it('ψάχνει με q σε subject και fromAddress χωρίς πεζά/κεφαλαία', async () => {
      await seed();

      const bySubject = (await get('/admin/messages?q=τιμολόγιο').expect(200))
        .body as MessageListView;
      const byAddress = (await get('/admin/messages?q=NEWSLETTER').expect(200))
        .body as MessageListView;

      expect(bySubject.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-review',
      ]);
      expect(byAddress.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-skipped',
      ]);
    });

    /** Το `q` δεν είναι regex του χρήστη: `.*` δεν φέρνει τα πάντα. */
    it('δεν εκτελεί το q ως regex', async () => {
      await seed();

      const wildcard = (await get('/admin/messages?q=.*').expect(200))
        .body as MessageListView;
      const literal = (await get('/admin/messages?q=10.5').expect(200))
        .body as MessageListView;
      // Ασυμπλήρωτη παρένθεση: ως regex θα έριχνε τη Mongo με `BadRegex`· ως
      // κείμενο είναι απλώς substring του θέματος και το βρίσκει.
      const unbalanced = (await get('/admin/messages?q=%2810.5').expect(200))
        .body as MessageListView;

      expect(wildcard.items).toEqual([]);
      expect(literal.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-review',
      ]);
      expect(unbalanced.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-review',
      ]);
    });

    it('συνδυάζει τα φίλτρα με AND', async () => {
      await seed();

      const body = (
        await get(
          '/admin/messages?status=NEEDS_REVIEW&decisionPath=LLM&q=τιμολόγιο&from=2026-07-21T00:00:00.000Z',
        ).expect(200)
      ).body as MessageListView;

      expect(body.items.map((item) => item.zohoMessageId)).toEqual([
        'msg-review',
      ]);

      const empty = (
        await get('/admin/messages?status=SKIPPED&decisionPath=LLM').expect(200)
      ).body as MessageListView;

      expect(empty.items).toEqual([]);
      expect(empty.total).toBe(0);
    });

    it('σε κενή βάση απαντά κενό αλλά έγκυρο σχήμα', async () => {
      const body = (await get('/admin/messages').expect(200))
        .body as MessageListView;

      expect(body).toEqual({ items: [], total: 0, page: 1, pageSize: 25 });
    });

    it('απορρίπτει με 422 άγνωστο status, με ελληνικό μήνυμα', async () => {
      const body = (await get('/admin/messages?status=ΑΓΝΩΣΤΟ').expect(422))
        .body as ErrorBody;

      expect(body.statusCode).toBe(422);
      expect(body.errors?.[0].param).toBe('status');
      expect(body.message).toMatch(/[α-ωΑ-Ω]/);
    });

    it('απορρίπτει με 422 άγνωστο decisionPath', async () => {
      await get('/admin/messages?decisionPath=MAGIC').expect(422);
    });

    it('απορρίπτει με 422 pageSize πάνω από το όριο', async () => {
      await get('/admin/messages?pageSize=101').expect(422);
      await get('/admin/messages?pageSize=100').expect(200);
    });

    it('απορρίπτει με 422 άκυρη ημερομηνία', async () => {
      await get('/admin/messages?from=χθες').expect(422);
    });
  });

  describe('GET /admin/messages/:zohoMessageId', () => {
    /**
     * Το user message όπως φεύγει στο μοντέλο (T72). Η **πρώτη** εγγραφή μένει
     * επίτηδες χωρίς το πεδίο: είναι εγγραφή πριν το T72, και οι εγγραφές αυτές
     * δεν παίρνουν ποτέ migration.
     */
    const SENT_PROMPT = [
      'Ταξινόμησε το παρακάτω εισερχόμενο email.',
      '',
      '<email_content nonce="deadbeefdeadbeef">',
      'Αποστολέας: pelatis@example.com',
      'Θέμα: Χρέωση [CARD_1]',
      '',
      'δεύτερη προσπάθεια',
      '</email_content nonce="deadbeefdeadbeef">',
    ].join('\n');

    it('επιστρέφει το πλήρες έγγραφο με το audit, νεότερο πρώτο', async () => {
      await seed();
      await audits.collection.insertMany([
        {
          zohoMessageId: 'msg-review',
          redactedInput: 'πρώτη προσπάθεια',
          rawResponse: '{}',
          parsedResult: null,
          model: '',
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: 5,
          promptVersion: 'v1',
          settingsVersion: 2,
          createdAt: new Date('2026-07-21T10:00:01.000Z'),
        },
        {
          zohoMessageId: 'msg-review',
          redactedInput: 'δεύτερη προσπάθεια',
          sentPrompt: SENT_PROMPT,
          rawResponse: '{"category":"billing"}',
          parsedResult: { category: 'billing' },
          model: 'vendor/model-x',
          inputTokens: 120,
          outputTokens: 30,
          latencyMs: 900,
          promptVersion: 'v2',
          settingsVersion: 3,
          createdAt: new Date('2026-07-21T10:00:09.000Z'),
        },
      ]);

      const body = (await get('/admin/messages/msg-review').expect(200))
        .body as ProcessedMessageDetail;

      expect(body.zohoMessageId).toBe('msg-review');
      expect(body.decision).toMatchObject({
        reasoning: 'αναλυτική αιτιολόγηση που δεν ανήκει στη λίστα',
        confidence: 0.42,
      });
      expect(body.lastError).toBe('χαμηλή βεβαιότητα');
      expect(body.shadowMode).toBe(true);
      expect(body.audits.map((audit) => audit.promptVersion)).toEqual([
        'v2',
        'v1',
      ]);
      expect(body.audits[0].createdAt).toBe('2026-07-21T10:00:09.000Z');
    });

    /**
     * T72 — Το `sentPrompt` φτάνει στο wire **αυτούσιο**: εκεί μέσα είναι και
     * το λογοκριμένο θέμα, που μέχρι τώρα ήταν αόρατο σε όποιον ήθελε να
     * επαληθεύσει τη λογοκρισία. Η παλιότερη εγγραφή γράφτηκε πριν υπάρξει το
     * πεδίο και απαντά με κενό, χωρίς migration και χωρίς `undefined`.
     */
    it('δίνει το sentPrompt αυτούσιο, και κενό για τις εγγραφές πριν το T72', async () => {
      await seed();
      await audits.collection.insertMany([
        {
          zohoMessageId: 'msg-review',
          redactedInput: 'πρώτη προσπάθεια',
          rawResponse: '{}',
          parsedResult: null,
          model: '',
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: 5,
          promptVersion: 'v1',
          settingsVersion: 2,
          createdAt: new Date('2026-07-21T10:00:01.000Z'),
        },
        {
          zohoMessageId: 'msg-review',
          redactedInput: 'δεύτερη προσπάθεια',
          sentPrompt: SENT_PROMPT,
          rawResponse: '{"category":"billing"}',
          parsedResult: { category: 'billing' },
          model: 'vendor/model-x',
          inputTokens: 120,
          outputTokens: 30,
          latencyMs: 900,
          promptVersion: 'v2',
          settingsVersion: 3,
          createdAt: new Date('2026-07-21T10:00:09.000Z'),
        },
      ]);

      const body = (await get('/admin/messages/msg-review').expect(200))
        .body as ProcessedMessageDetail;

      expect(body.audits[0].sentPrompt).toBe(SENT_PROMPT);
      expect(body.audits[1].sentPrompt).toBe('');
    });

    it('δίνει κενή λίστα audits όταν δεν υπάρχει καμία εγγραφή', async () => {
      await seed();

      const body = (await get('/admin/messages/msg-claimed').expect(200))
        .body as ProcessedMessageDetail;

      expect(body.audits).toEqual([]);
      expect(body.decision).toBeNull();
      expect(body.decisionPath).toBeNull();
    });

    it('απαντά 404 για zohoMessageId που δεν υπάρχει', async () => {
      await seed();

      await get('/admin/messages/δεν-υπάρχει').expect(404);
    });
  });

  describe('GET /admin/stats', () => {
    /** Μηνύματα «τώρα», ώστε το παράθυρο ωρών να τα πιάνει πραγματικά. */
    const seedRecent = async (): Promise<void> => {
      const now = Date.now();
      const at = (hoursAgo: number) =>
        new Date(now - hoursAgo * 60 * 60 * 1000);

      await messages.insertMany([
        {
          zohoMessageId: 'recent-1',
          folderId: 'F',
          fromAddress: 'a@example.com',
          subject: 'Ένα',
          receivedTime: at(1),
          status: 'TICKETED',
          decisionPath: 'LLM',
          attempts: 0,
          shadowMode: true,
        },
        {
          zohoMessageId: 'recent-2',
          folderId: 'F',
          fromAddress: 'b@example.com',
          subject: 'Δύο',
          receivedTime: at(2),
          status: 'TICKETED',
          decisionPath: 'RULE',
          attempts: 0,
          shadowMode: false,
        },
        {
          zohoMessageId: 'recent-3',
          folderId: 'F',
          fromAddress: 'c@example.com',
          subject: 'Τρία',
          receivedTime: at(3),
          status: 'NEEDS_REVIEW',
          decisionPath: 'LLM',
          attempts: 0,
          shadowMode: true,
        },
        {
          zohoMessageId: 'old-1',
          folderId: 'F',
          fromAddress: 'd@example.com',
          subject: 'Παλιό',
          receivedTime: at(100),
          status: 'FAILED',
          decisionPath: 'FALLBACK',
          attempts: 6,
          shadowMode: true,
        },
      ]);
    };

    it('μετρά μόνο όσα πέφτουν μέσα στο παράθυρο ωρών', async () => {
      await seedRecent();

      const body = (await get('/admin/stats?hours=24').expect(200))
        .body as StatsView;

      expect(body.total).toBe(3);
      expect(body.byStatus.TICKETED).toBe(2);
      expect(body.byStatus.NEEDS_REVIEW).toBe(1);
      expect(body.byStatus.FAILED).toBe(0);
      expect(body.byDecisionPath).toEqual({
        RULE: 1,
        LLM: 2,
        THREAD_MATCH: 0,
        FALLBACK: 0,
        // D33 — το μονοπάτι του χειριστή μετριέται όπως κάθε άλλο.
        OPERATOR: 0,
      });
      expect(body.shadow).toBe(2);
    });

    it('με μεγαλύτερο παράθυρο πιάνει και τα παλιότερα', async () => {
      await seedRecent();

      const body = (await get('/admin/stats?hours=720').expect(200))
        .body as StatsView;

      expect(body.total).toBe(4);
      expect(body.byStatus.FAILED).toBe(1);
      expect(body.byDecisionPath.FALLBACK).toBe(1);
      expect(body.shadow).toBe(3);
    });

    it('σε κενή βάση δίνει μηδενικά σε όλα τα κλειδιά', async () => {
      const body = (await get('/admin/stats').expect(200)).body as StatsView;

      expect(body).toEqual({
        total: 0,
        byStatus: {
          CLAIMED: 0,
          CLASSIFIED: 0,
          TICKETED: 0,
          APPENDED: 0,
          SKIPPED: 0,
          NEEDS_REVIEW: 0,
          FAILED: 0,
        },
        byDecisionPath: {
          RULE: 0,
          LLM: 0,
          THREAD_MATCH: 0,
          FALLBACK: 0,
          OPERATOR: 0,
        },
        shadow: 0,
      });
    });

    it('απορρίπτει με 422 hours πάνω από το όριο των 720', async () => {
      const body = (await get('/admin/stats?hours=721').expect(422))
        .body as ErrorBody;

      expect(body.errors?.[0].param).toBe('hours');
    });

    it('απορρίπτει με 422 hours που δεν είναι θετικός ακέραιος', async () => {
      await get('/admin/stats?hours=0').expect(422);
      await get('/admin/stats?hours=πολλές').expect(422);
    });
  });
});
