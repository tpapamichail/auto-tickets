import { Logger } from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Connection } from 'mongoose';

import { Classification } from '../../src/classification/llm/classification.schema';
import { LlmClassifierService } from '../../src/classification/llm/classifier.service';
import { RuleEngineService } from '../../src/classification/rules/rule-engine.service';
import type { DepartmentMapping } from '../../src/config/settings.schema';
import { SettingsService } from '../../src/config/settings.service';
import type {
  Disposition,
  SettingsSnapshot,
} from '../../src/config/settings.types';
import { MetricsService } from '../../src/metrics/metrics.service';
import { PersistenceModule } from '../../src/persistence/persistence.module';
import { ProcessedMessageRepository } from '../../src/persistence/repositories/processed-message.repository';
import { ThreadTicketMapRepository } from '../../src/persistence/repositories/thread-ticket-map.repository';
import { ProcessedMessage } from '../../src/persistence/schemas/processed-message.schema';
import { Decision, PipelineContext } from '../../src/processing/pipeline.types';
import { ActStage } from '../../src/processing/stages/act.stage';
import { FetchContentStage } from '../../src/processing/stages/fetch-content.stage';
import { FinalizeStage } from '../../src/processing/stages/finalize.stage';
import { LlmStage } from '../../src/processing/stages/llm.stage';
import { NormalizeStage } from '../../src/processing/stages/normalize.stage';
import { RuleStage } from '../../src/processing/stages/rule.stage';
import { TriagePipeline } from '../../src/processing/triage.pipeline';
import { TriageProcessor } from '../../src/processing/triage.processor';
import { DeskContact } from '../../src/zoho/desk/dto/contact.dto';
import { DeskTicket } from '../../src/zoho/desk/dto/ticket.dto';
import { ZohoDeskClient } from '../../src/zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../../src/zoho/mail/zoho-mail.client';
import {
  EmailFixture,
  FIXTURE_CONFIG,
  FIXTURE_MAX_CONTENT_CHARS,
  emailFixtures,
  fixtureBody,
} from '../fixtures/emails';

/**
 * **End-to-end της pipeline** — το πρώτο σημείο όπου όλα τα stages τρέχουν
 * μαζί πάνω σε αληθινή Mongo.
 *
 * Τι είναι πραγματικό και τι όχι, και γιατί:
 *
 * - **Mongo: `mongodb-memory-server`.** Το ίδιο μοτίβο με τα integration tests
 *   του `persistence/`. Η εναλλακτική (η πραγματική Mongo του
 *   `docker-compose`) θα σήμαινε ότι το test γράφει statuses στην ίδια βάση
 *   που κοιτά ο άνθρωπος, και ότι αποτυγχάνει σε μηχάνημα χωρίς τη βάση
 *   σηκωμένη. Το τι γράφεται στο Mongo το ελέγχουν εδώ αληθινά queries.
 * - **Zoho Mail / Desk / LLM: mocks.** Είναι τα σύνορα του συστήματος·
 *   πραγματικές κλήσεις θα σήμαιναν χρέωση tokens και tickets σε πραγματικό
 *   org για κάθε `pnpm test:e2e`.
 * - **Χωρίς BullMQ/Redis.** Καλείται απευθείας το `TriagePipeline.run()`, που
 *   είναι ακριβώς ό,τι εκτελεί ο worker για κάθε job. Ότι ο worker την καλεί
 *   το κατοχυρώνει το `triage.processor.spec.ts`.
 *
 * Τα 19 fixtures του T17 χρησιμοποιούνται **αυτούσια** — το ίδιο corpus που
 * κλειδώνει τη συμπεριφορά `normalize → redact → rules` περνά εδώ ολόκληρη
 * την pipeline.
 */

const CLASSIFICATION: Classification = {
  isSupportRequest: true,
  confidence: 0.95,
  reasoning: 'Ο πελάτης περιγράφει τεχνικό πρόβλημα.',
  category: 'hosting',
  priority: 'Normal',
  suggestedSubject: 'Πρόβλημα στο hosting',
  summary: 'Ο πελάτης αναφέρει πρόβλημα πρόσβασης.',
  containsCredentials: false,
};

const REVIEW_FOLDER_ID = 'folder-review';
const TICKETED_FOLDER_ID = 'folder-ticketed';
const SKIPPED_FOLDER_ID = 'folder-skipped';
const SKIPPED_LABEL_ID = 'label-skipped';

/**
 * Μεταβλητό stub των ρυθμίσεων — κάθε test ορίζει μόνο ό,τι το αφορά.
 *
 * Οι λειτουργικές ρυθμίσεις του job. Το e2e τις δίνει απευθείας ως snapshot —
 * η αλυσίδα Mongo → env → default δοκιμάζεται στο `settings.service.spec.ts`·
 * εδώ ελέγχεται η **συμπεριφορά** της pipeline με δεδομένες ρυθμίσεις (D17).
 */
interface SettingsStub {
  maxContentChars: number;
  shadowMode: boolean;
  blockedDomains: string[];
  dropSenders: string[];
  zohoDeskDefaultDepartmentId: string;
  zohoDeskDepartments: DepartmentMapping[];
  zohoMailReviewFolderId: string;
  zohoMailTicketedFolderId: string;
  zohoMailSkippedFolderId: string;
  /** D24 — απούσα ρύθμιση σημαίνει `move`, δηλαδή ό,τι ίσχυε στο D16. */
  zohoMailSkippedDisposition?: Disposition;
  zohoMailSkippedLabelId?: string;
}

describe('Pipeline (e2e — πραγματική Mongo, mocked Zoho και LLM)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let connection: Connection;

  let pipeline: TriagePipeline;
  let processedMessages: ProcessedMessageRepository;
  let threadTicketMap: ThreadTicketMapRepository;

  let settings: SettingsStub;

  let getContent: jest.Mock<Promise<string>, [string]>;
  let getOriginalMessage: jest.Mock<Promise<string>, [string]>;
  let moveToFolder: jest.Mock<Promise<void>, [string, string]>;
  let applyLabel: jest.Mock<Promise<void>, [string, string]>;
  let markAsRead: jest.Mock<Promise<void>, [string]>;
  let findContactByEmail: jest.Mock<Promise<DeskContact | null>, [string]>;
  let createContact: jest.Mock<Promise<DeskContact>, [unknown]>;
  let createTicket: jest.Mock<Promise<DeskTicket>, [{ description: string }]>;
  let addComment: jest.Mock<Promise<void>, [string, string]>;
  let classify: jest.Mock<Promise<Decision>, [PipelineContext]>;

  /** Τα κείμενα που είδε το LLM — ο έλεγχος «redacted προς το μοντέλο». */
  let seenByLlm: (string | undefined)[];

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();

    settings = {
      maxContentChars: FIXTURE_MAX_CONTENT_CHARS,
      shadowMode: true,
      blockedDomains: [...FIXTURE_CONFIG.blockedDomains],
      dropSenders: [...FIXTURE_CONFIG.dropSenders],
      zohoDeskDefaultDepartmentId: 'dept-1',
      zohoDeskDepartments: [],
      zohoMailReviewFolderId: REVIEW_FOLDER_ID,
      zohoMailTicketedFolderId: TICKETED_FOLDER_ID,
      zohoMailSkippedFolderId: SKIPPED_FOLDER_ID,
    };

    const contact: DeskContact = { id: 'contact-1', email: 'x@example.com' };
    const ticket: DeskTicket = {
      id: 'ticket-new',
      subject: CLASSIFICATION.suggestedSubject,
      priority: 'Normal',
      departmentId: 'dept-1',
      contactId: contact.id,
    };

    getContent = jest.fn<Promise<string>, [string]>();
    getOriginalMessage = jest.fn<Promise<string>, [string]>();
    moveToFolder = jest.fn<Promise<void>, [string, string]>(() =>
      Promise.resolve(),
    );
    applyLabel = jest.fn<Promise<void>, [string, string]>(() =>
      Promise.resolve(),
    );
    markAsRead = jest.fn<Promise<void>, [string]>(() => Promise.resolve());
    findContactByEmail = jest.fn<Promise<DeskContact | null>, [string]>(() =>
      Promise.resolve(contact),
    );
    createContact = jest.fn<Promise<DeskContact>, [unknown]>(() =>
      Promise.resolve(contact),
    );
    createTicket = jest.fn<Promise<DeskTicket>, [{ description: string }]>(() =>
      Promise.resolve(ticket),
    );
    addComment = jest.fn<Promise<void>, [string, string]>(() =>
      Promise.resolve(),
    );

    seenByLlm = [];
    classify = jest.fn((ctx: PipelineContext) => {
      seenByLlm.push(ctx.redactedText);
      return Promise.resolve<Decision>({
        kind: 'CREATE_TICKET',
        classification: CLASSIFICATION,
      });
    });

    moduleRef = await Test.createTestingModule({
      imports: [MongooseModule.forRoot(mongod.getUri()), PersistenceModule],
      providers: [
        FetchContentStage,
        NormalizeStage,
        RuleStage,
        LlmStage,
        ActStage,
        FinalizeStage,
        RuleEngineService,
        TriagePipeline,
        MetricsService,
        {
          provide: SettingsService,
          useValue: {
            // Shallow clone σε κάθε κλήση — έτσι συμπεριφέρεται και η
            // πραγματική `SettingsService.snapshot()` (επιστρέφει καινούριο,
            // παγωμένο αντικείμενο). Χωρίς το clone, το T30 test παρακάτω
            // («αλλαγή shadowMode στη μέση του job») θα ήταν ψευδώς κόκκινο:
            // το `ctx.settings` θα ήταν η ΙΔΙΑ αναφορά με το mutable `settings`
            // του describe block, οπότε μια μεταγενέστερη μετάλλαξη θα
            // φαινόταν αναδρομικά και στο ήδη εκδοθέν snapshot.
            snapshot: () =>
              Promise.resolve({ ...settings } as unknown as SettingsSnapshot),
          },
        },
        { provide: TriageProcessor, useValue: { setPipeline: jest.fn() } },
        {
          provide: ZohoMailClient,
          useValue: {
            getContent,
            getOriginalMessage,
            moveToFolder,
            applyLabel,
            markAsRead,
          },
        },
        {
          provide: ZohoDeskClient,
          useValue: {
            findContactByEmail,
            createContact,
            createTicket,
            addComment,
          },
        },
        { provide: LlmClassifierService, useValue: { classify } },
      ],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    await connection.syncIndexes();

    pipeline = moduleRef.get(TriagePipeline);
    processedMessages = moduleRef.get(ProcessedMessageRepository);
    threadTicketMap = moduleRef.get(ThreadTicketMapRepository);
  }, 60_000);

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  }, 30_000);

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    jest.clearAllMocks();

    settings.shadowMode = true;
    settings.blockedDomains = [...FIXTURE_CONFIG.blockedDomains];
    settings.dropSenders = [...FIXTURE_CONFIG.dropSenders];
    settings.zohoDeskDepartments = [];
    settings.zohoMailReviewFolderId = REVIEW_FOLDER_ID;
    settings.zohoMailTicketedFolderId = TICKETED_FOLDER_ID;
    settings.zohoMailSkippedFolderId = SKIPPED_FOLDER_ID;
    delete settings.zohoMailSkippedDisposition;
    delete settings.zohoMailSkippedLabelId;
    seenByLlm = [];

    if (connection.db) {
      for (const collection of await connection.db.collections()) {
        await collection.deleteMany({});
      }
    }
  });

  /** Στήνει claim + mocks του Zoho για ένα fixture και τρέχει την pipeline. */
  const runFixture = async (
    fixture: EmailFixture,
    messageId: string,
  ): Promise<ProcessedMessage> => {
    settings.blockedDomains = [
      ...(fixture.config?.blockedDomains ?? FIXTURE_CONFIG.blockedDomains),
    ];
    settings.dropSenders = [
      ...(fixture.config?.dropSenders ?? FIXTURE_CONFIG.dropSenders),
    ];

    // Το `threadId` του fixture είναι το κλειδί που **περιμένουμε** να παράξει
    // το fetch-content stage από τα RFC 5322 headers (References →
    // In-Reply-To → Message-ID). Δεν το δίνει το Zoho και δεν μπαίνει στο
    // claim· αν η παραγωγή του αλλάξει, το mapping εδώ αστοχεί και ο κανόνας
    // #3 δεν ταιριάζει — που είναι ακριβώς το σενάριο που θέλουμε να πιάνουμε.
    const threadId = fixture.threadId ?? `thread-${messageId}`;

    if (fixture.threadTicketId !== undefined) {
      await threadTicketMap.upsert({
        zohoThreadId: threadId,
        deskTicketId: fixture.threadTicketId,
        contactId: 'contact-1',
      });
    }

    await processedMessages.claim({
      zohoMessageId: messageId,
      folderId: 'inbox',
      fromAddress: fixture.from,
      subject: fixture.subject,
      receivedTime: new Date('2026-07-27T10:00:00.000Z'),
      shadowMode: settings.shadowMode,
    });

    getContent.mockResolvedValue(fixtureBody(fixture));
    getOriginalMessage.mockResolvedValue(fixture.headers);

    await pipeline.run(messageId);

    const stored = await processedMessages.findByMessageId(messageId);
    if (stored === null) {
      throw new Error(`Το fixture ${fixture.file} δεν άφησε εγγραφή στο Mongo`);
    }
    return stored;
  };

  describe('shadow mode — ολόκληρο το corpus', () => {
    it.each(emailFixtures.map((fixture) => [fixture.name, fixture] as const))(
      '%s',
      async (_name, fixture) => {
        const stored = await runFixture(fixture, `msg-${fixture.file}`);

        const expected = fixture.expected.outcome;

        if (expected === null) {
          // Κανένας κανόνας δεν έκοψε → το μήνυμα πήγε στο LLM, που σε αυτό
          // το test απαντά πάντα «αίτημα υποστήριξης».
          expect(stored.status).toBe('TICKETED');
          expect(stored.decisionPath).toBe('LLM');
        } else if (expected.kind === 'APPEND_TO_TICKET') {
          expect(stored.status).toBe('APPENDED');
          expect(stored.decisionPath).toBe('THREAD_MATCH');
        } else {
          expect(stored.status).toBe('SKIPPED');
          expect(stored.decisionPath).toBe('RULE');
        }

        // Shadow mode: καμία εγγραφή προς τα έξω, καμία μετακίνηση, κανένα id.
        expect(stored.shadowMode).toBe(true);
        expect(stored.deskTicketId).toBeNull();
        expect(createTicket).not.toHaveBeenCalled();
        expect(addComment).not.toHaveBeenCalled();
        expect(moveToFolder).not.toHaveBeenCalled();
      },
    );

    it('αφήνει το processed_messages γεμάτο για κάθε fixture του corpus', async () => {
      expect(emailFixtures.length).toBeGreaterThanOrEqual(10);

      for (const [index, fixture] of emailFixtures.entries()) {
        await runFixture(fixture, `bulk-${index}`);
      }

      const stored = await Promise.all(
        emailFixtures.map((_fixture, index) =>
          processedMessages.findByMessageId(`bulk-${index}`),
        ),
      );

      expect(stored.every((record) => record !== null)).toBe(true);
      expect(stored.every((record) => record?.status !== 'CLAIMED')).toBe(true);
      expect(stored.every((record) => record?.shadowMode === true)).toBe(true);
    }, 30_000);
  });

  describe('κανόνας που κόβει', () => {
    const autoReply = emailFixtures.find((fixture) =>
      fixture.file.startsWith('03-'),
    )!;

    it('δεν καλεί ποτέ το LLM όταν αποφασίζει κανόνας', async () => {
      const stored = await runFixture(autoReply, 'rule-1');

      expect(classify).not.toHaveBeenCalled();
      expect(stored.status).toBe('SKIPPED');
      expect(stored.decisionPath).toBe('RULE');
    });

    it('χαρακτηρίζει THREAD_MATCH την απάντηση σε νήμα με ticket', async () => {
      const threadReply = emailFixtures.find((fixture) =>
        fixture.file.startsWith('08-'),
      )!;

      const stored = await runFixture(threadReply, 'rule-2');

      expect(classify).not.toHaveBeenCalled();
      expect(stored.decisionPath).toBe('THREAD_MATCH');
    });
  });

  describe('εκτός shadow mode', () => {
    const supportRequest = emailFixtures.find((fixture) =>
      fixture.file.startsWith('12-'),
    )!;

    beforeEach(() => {
      settings.shadowMode = false;
    });

    it('στέλνει στο Desk το πλήρες κείμενο και στο LLM το λογοκριμένο', async () => {
      const stored = await runFixture(supportRequest, 'live-1');

      const sentToDesk = createTicket.mock.calls[0][0].description;
      const sentToLlm = seenByLlm[0] ?? '';

      // Δύο **διαφορετικά** strings: ο agent βλέπει τα πάντα, το μοντέλο όχι.
      expect(sentToDesk).not.toBe(sentToLlm);
      expect(sentToLlm).toContain('[REDACTED]');
      expect(sentToDesk).not.toContain('[REDACTED]');
      expect(stored.status).toBe('TICKETED');
      expect(stored.deskTicketId).toBe('ticket-new');
      expect(stored.shadowMode).toBe(false);
    });

    /**
     * Το κλειδί είναι το `Message-ID` του μηνύματος — όχι κάποιο id του Zoho,
     * που δεν υπάρχει. Την άλλη άκρη του κανόνα #3 την κλειδώνει το σενάριο
     * 08 του corpus: εκεί το fixture απαντά με `References:
     * <fixture-01@pelatis.example>` και ταιριάζει με το ticket του 01.
     */
    it('γράφει το thread_ticket_map ώστε η επόμενη απάντηση να γίνει σχόλιο', async () => {
      await runFixture(supportRequest, 'live-2');

      const mapped = await threadTicketMap.findByThreadId(
        'fixture-12@pelatis.example',
      );

      expect(mapped?.deskTicketId).toBe('ticket-new');
    });

    /**
     * Πριν, το SKIP μετακινούνταν στο Ticketed. Ο χρήστης το άλλαξε: το
     * SKIP έχει τώρα δικό του φάκελο (Skipped), ώστε να ξεχωρίζει από ό,τι
     * κατέληξε σε ticket.
     */
    it('μετακινεί στον φάκελο skipped ό,τι απορρίφθηκε από κανόνα', async () => {
      const autoReply = emailFixtures.find((fixture) =>
        fixture.file.startsWith('03-'),
      )!;

      await runFixture(autoReply, 'live-3');

      expect(moveToFolder).toHaveBeenCalledWith('live-3', SKIPPED_FOLDER_ID);
    });

    /**
     * D24 (T51) — με disposition `label` το μήνυμα **μένει στη θέση του** και
     * σημαίνεται με ετικέτα. Η Mongo γράφεται κανονικά: το status είναι η πηγή
     * αλήθειας, ο φάκελος (ή η ετικέτα) μόνο η ορατή σήμανση.
     */
    it('σημαίνει με ετικέτα και αφήνει το μήνυμα στη θέση του όταν το disposition είναι label', async () => {
      const autoReply = emailFixtures.find((fixture) =>
        fixture.file.startsWith('03-'),
      )!;
      settings.zohoMailSkippedDisposition = 'label';
      settings.zohoMailSkippedLabelId = SKIPPED_LABEL_ID;

      const stored = await runFixture(autoReply, 'label-1');

      expect(applyLabel).toHaveBeenCalledWith('label-1', SKIPPED_LABEL_ID);
      expect(moveToFolder).not.toHaveBeenCalled();
      // Το μήνυμα μένει στο inbox, άρα πρέπει να φαίνεται αδιάβαστο.
      expect(markAsRead).not.toHaveBeenCalled();
      expect(stored.status).toBe('SKIPPED');
      expect(stored.decisionPath).toBe('RULE');
    });

    it('μετακινεί στον φάκελο ticketed ό,τι κατέληξε σε ticket', async () => {
      const supportRequest = emailFixtures.find((fixture) =>
        fixture.file.startsWith('12-'),
      )!;

      await runFixture(supportRequest, 'live-6');

      expect(moveToFolder).toHaveBeenCalledWith('live-6', TICKETED_FOLDER_ID);
    });

    it('κρατά το status όταν αποτύχει η μετακίνηση του email', async () => {
      const autoReply = emailFixtures.find((fixture) =>
        fixture.file.startsWith('03-'),
      )!;
      moveToFolder.mockRejectedValue(new Error('zoho κάτω'));

      const stored = await runFixture(autoReply, 'live-4');

      expect(moveToFolder).toHaveBeenCalled();
      expect(stored.status).toBe('SKIPPED');
      expect(stored.decisionPath).toBe('RULE');
    });

    it('γράφει πρώτα το Mongo και μετακινεί μετά', async () => {
      const autoReply = emailFixtures.find((fixture) =>
        fixture.file.startsWith('03-'),
      )!;
      let statusWhenMoved: string | undefined;

      moveToFolder.mockImplementation(async (messageId: string) => {
        const record = await processedMessages.findByMessageId(messageId);
        statusWhenMoved = record?.status;
      });

      await runFixture(autoReply, 'live-5');

      // Τη στιγμή της μετακίνησης το τελικό status υπάρχει ήδη στη Mongo.
      expect(statusWhenMoved).toBe('SKIPPED');
    });
  });

  /**
   * D20 (T39) — όταν ο διαχειριστής έχει ρυθμίσει λίστα τμημάτων (T37) και το
   * LLM επιστρέφει `department` (T38), το `act` stage δρομολογεί το ticket
   * στο αντίστοιχο Zoho department· κάτω από το κατώφλι βεβαιότητας το
   * μήνυμα καταλήγει σε ανθρώπινο έλεγχο, όπως ήδη κάνει το `LOW_CONFIDENCE`.
   */
  describe('δρομολόγηση τμήματος (D20)', () => {
    const supportRequest = emailFixtures.find((fixture) =>
      fixture.file.startsWith('12-'),
    )!;

    const DEPARTMENTS: DepartmentMapping[] = [
      {
        key: 'sales',
        label: 'Πωλήσεις',
        description: 'Ερωτήσεις πριν την αγορά',
        zohoDepartmentId: 'dept-sales',
      },
      {
        key: 'technical',
        label: 'Τεχνικό',
        description: 'Τεχνικά προβλήματα',
        zohoDepartmentId: 'dept-technical',
      },
    ];

    beforeEach(() => {
      settings.shadowMode = false;
      settings.zohoDeskDepartments = DEPARTMENTS;
    });

    it('δημιουργεί το ticket στο Zoho department που επέλεξε το μοντέλο, όταν το departmentConfidence είναι υψηλό', async () => {
      classify.mockImplementationOnce((ctx: PipelineContext) => {
        seenByLlm.push(ctx.redactedText);
        return Promise.resolve<Decision>({
          kind: 'CREATE_TICKET',
          classification: {
            ...CLASSIFICATION,
            department: 'technical',
            departmentConfidence: 0.95,
          },
        });
      });

      const stored = await runFixture(supportRequest, 'dept-1');

      expect(stored.status).toBe('TICKETED');
      expect(createTicket).toHaveBeenCalledTimes(1);
      expect(createTicket.mock.calls[0][0]).toMatchObject({
        departmentId: 'dept-technical',
      });
    });

    it('καταλήγει σε NEEDS_REVIEW στον φάκελο Review, χωρίς κανένα ticket, όταν το departmentConfidence είναι χαμηλό', async () => {
      classify.mockImplementationOnce((ctx: PipelineContext) => {
        seenByLlm.push(ctx.redactedText);
        return Promise.resolve<Decision>({
          kind: 'NEEDS_REVIEW',
          reason: 'LOW_DEPARTMENT_CONFIDENCE',
          detail: 'departmentConfidence=0.30 department=technical',
        });
      });

      const stored = await runFixture(supportRequest, 'dept-2');

      expect(stored.status).toBe('NEEDS_REVIEW');
      expect(createTicket).not.toHaveBeenCalled();
      expect(moveToFolder).toHaveBeenCalledWith('dept-2', REVIEW_FOLDER_ID);
    });
  });

  /**
   * T30 (D17) — «ένα snapshot ανά job». Το `run()` παίρνει το snapshot **πριν**
   * το `fetchContent`· αν το `SHADOW_MODE` αλλάξει ενώ το job βρίσκεται ήδη σε
   * εξέλιξη (π.χ. κάποιος πάτησε αποθήκευση στο `PUT /admin/settings` ενώ
   * περιμένουμε απάντηση από το Zoho), το `act` stage πρέπει να δει την τιμή
   * που ίσχυε **όταν ξεκίνησε** το job, όχι αυτή που ισχύει τώρα.
   *
   * Το test προσομοιώνει τη μετάλλαξη μέσα στο mock του `getContent` —
   * τρέχει *μέσα* στο `fetchContent` stage, δηλαδή αφού το snapshot έχει ήδη
   * ληφθεί, αλλά πολύ πριν φτάσει η pipeline στο `act`.
   */
  describe('shadowMode — αλλαγή στη μέση του job (T30, D17)', () => {
    const supportRequest = emailFixtures.find((fixture) =>
      fixture.file.startsWith('12-'),
    )!;

    it('αγνοεί μεταβολή του shadowMode που συμβαίνει αφού ξεκίνησε το job — καμία εγγραφή στο Desk', async () => {
      settings.shadowMode = true;
      settings.blockedDomains = [...FIXTURE_CONFIG.blockedDomains];
      settings.dropSenders = [...FIXTURE_CONFIG.dropSenders];

      await processedMessages.claim({
        zohoMessageId: 'mid-job-shadow',
        folderId: 'inbox',
        fromAddress: supportRequest.from,
        subject: supportRequest.subject,
        receivedTime: new Date('2026-07-27T10:00:00.000Z'),
        shadowMode: true,
      });

      getOriginalMessage.mockResolvedValue(supportRequest.headers);
      getContent.mockImplementationOnce(() => {
        // Το snapshot του job έχει ήδη ληφθεί (πριν το fetchContent). Η
        // μετάλλαξη εδώ προσομοιώνει ένα PUT /admin/settings που έγινε ενώ
        // το job περίμενε το Zoho — πρέπει να αγνοηθεί.
        settings.shadowMode = false;
        return Promise.resolve(fixtureBody(supportRequest));
      });

      await pipeline.run('mid-job-shadow');

      const stored = await processedMessages.findByMessageId('mid-job-shadow');
      expect(stored?.status).toBe('TICKETED');
      expect(stored?.shadowMode).toBe(true);
      expect(createTicket).not.toHaveBeenCalled();
      expect(addComment).not.toHaveBeenCalled();
      expect(moveToFolder).not.toHaveBeenCalled();
    });
  });

  describe('σφάλματα', () => {
    const supportRequest = emailFixtures.find((fixture) =>
      fixture.file.startsWith('01-'),
    )!;

    it('βάζει NEEDS_REVIEW —όχι FAILED, όχι SKIPPED— όταν σκάσει stage', async () => {
      await processedMessages.claim({
        zohoMessageId: 'err-1',
        folderId: 'inbox',
        fromAddress: supportRequest.from,
        subject: supportRequest.subject,
        receivedTime: new Date('2026-07-27T10:00:00.000Z'),
        shadowMode: true,
      });
      getContent.mockRejectedValue(new Error('zoho κάτω'));

      await expect(pipeline.run('err-1')).rejects.toThrow('zoho κάτω');

      const stored = await processedMessages.findByMessageId('err-1');
      expect(stored?.status).toBe('NEEDS_REVIEW');
      expect(stored?.status).not.toBe('FAILED');
      expect(stored?.decisionPath).toBe('FALLBACK');
      expect(stored?.lastError).toContain('fetchContent');
    });

    it('συνεχίζει κανονικά όταν λείπουν μόνο τα headers', async () => {
      await processedMessages.claim({
        zohoMessageId: 'err-2',
        folderId: 'inbox',
        fromAddress: supportRequest.from,
        subject: supportRequest.subject,
        receivedTime: new Date('2026-07-27T10:00:00.000Z'),
        shadowMode: true,
      });
      getContent.mockResolvedValue(fixtureBody(supportRequest));
      getOriginalMessage.mockRejectedValue(new Error('zoho κάτω'));

      await pipeline.run('err-2');

      const stored = await processedMessages.findByMessageId('err-2');
      expect(stored?.status).toBe('TICKETED');
      expect(classify).toHaveBeenCalledTimes(1);
    });
  });

  describe('logs', () => {
    it('κάθε γραμμή φέρει το zohoMessageId και καμία περιεχόμενο email', async () => {
      const log = jest.spyOn(Logger.prototype, 'log');
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const error = jest.spyOn(Logger.prototype, 'error');

      const secret = 'ΑΠΟΡΡΗΤΟ-ΠΕΡΙΕΧΟΜΕΝΟ-ΠΕΛΑΤΗ';
      const fixture: EmailFixture = {
        name: 'log fixture',
        file: 'log-fixture.json',
        headers: 'From: pelatis@example.com\r\nSubject: δοκιμή\r\n\r\nσώμα',
        from: 'pelatis@example.com',
        subject: 'δοκιμή',
        bodyText: `Καλησπέρα, ${secret} και ο κωδικός: hunter2`,
        expected: { outcome: null },
      };

      await runFixture(fixture, 'log-1');

      const lines = [
        ...log.mock.calls,
        ...warn.mock.calls,
        ...error.mock.calls,
      ];

      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(JSON.stringify(line)).toContain('log-1');
        expect(JSON.stringify(line)).not.toContain(secret);
        expect(JSON.stringify(line)).not.toContain('hunter2');
      }
    });
  });
});
