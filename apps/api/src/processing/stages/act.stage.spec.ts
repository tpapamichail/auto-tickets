import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { SkippedRule } from '@auto-tickets/shared';

import { Classification } from '../../classification/llm/classification.schema';
import {
  SUBJECT_MAX_LENGTH,
  sanitizeSubject,
  sanitizeSummary,
} from '../../common/text/sanitizer';
import type { SettingsSnapshot } from '../../config/settings.types';
import {
  ThreadTicketMapRepository,
  UpsertThreadTicketMapInput,
} from '../../persistence/repositories/thread-ticket-map.repository';
import {
  AttachmentUpload,
  DeskAttachment,
} from '../../zoho/desk/dto/attachment.dto';
import {
  CreateContactInput,
  DeskContact,
} from '../../zoho/desk/dto/contact.dto';
import { CreateTicketInput, DeskTicket } from '../../zoho/desk/dto/ticket.dto';
import { ZohoDeskClient } from '../../zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../../zoho/mail/zoho-mail.client';
import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_COUNT,
} from '../attachment-policy';
import {
  Decision,
  MailMessageSummary,
  PipelineContext,
} from '../pipeline.types';
import {
  ActResult,
  ActStage,
  DESCRIPTION_FALLBACK,
  DispositionResult,
  PriorityMismatchError,
} from './act.stage';

const DEPARTMENT_ID = 'dept-1';
const REVIEW_FOLDER_ID = 'folder-review';
const TICKETED_FOLDER_ID = 'folder-ticketed';
const SKIPPED_FOLDER_ID = 'folder-skipped';
const REVIEW_LABEL_ID = 'label-review';
const TICKETED_LABEL_ID = 'label-ticketed';
const SKIPPED_LABEL_ID = 'label-skipped';
/** Οι προορισμοί **του κανόνα** (D28) — άλλοι από τους προεπιλεγμένους. */
const RULE_FOLDER_ID = 'folder-rule-ads';
const RULE_LABEL_ID = 'label-rule-ads';

/** Ένας κανόνας τακτοποίησης SKIPPED, με ό,τι χρειάζεται κάθε disposition. */
function rule(overrides: Partial<SkippedRule> = {}): SkippedRule {
  return {
    key: 'ads',
    label: 'Διαφημιστικά',
    description: 'Προωθητικά email χωρίς αίτημα υποστήριξης.',
    disposition: 'move',
    folderId: RULE_FOLDER_ID,
    labelId: RULE_LABEL_ID,
    markAsRead: false,
    ...overrides,
  };
}

/** Το πλήρες κείμενο — πάει στο Desk. */
const RAW_BODY = 'Ο κωδικός μου είναι hunter2 και η κάρτα 4111111111111111';
/** Το redacted κείμενο — πάει **μόνο** στο LLM, ποτέ στο Desk. */
const REDACTED_BODY = 'Ο κωδικός μου είναι [REDACTED] και η κάρτα [REDACTED]';

const CLASSIFICATION: Classification = {
  isSupportRequest: true,
  confidence: 0.9,
  reasoning: 'Ο πελάτης αναφέρει πρόβλημα πρόσβασης.',
  category: 'hosting',
  priority: 'Normal',
  suggestedSubject: 'Πρόβλημα πρόσβασης στο hosting',
  summary: 'Ο πελάτης δεν μπορεί να μπει στο cPanel.',
  containsCredentials: false,
};

function createTicketDecision(
  overrides: Partial<Classification> = {},
): Decision {
  return {
    kind: 'CREATE_TICKET',
    classification: { ...CLASSIFICATION, ...overrides },
  };
}

function context(overrides: Partial<PipelineContext> = {}): PipelineContext {
  return {
    zohoMessageId: 'msg-1',
    summary: {
      messageId: 'msg-1',
      folderId: 'folder-inbox',
      fromAddress: 'pelatis@example.com',
      subject: 'Δεν μπαίνω στο cPanel',
      receivedTime: new Date('2026-01-01T10:00:00.000Z'),
      fromName: 'Μαρία Παπαδοπούλου',
    },
    // Placeholder — το harness.execute/disposeOf αντικαθιστά αυτή την
    // τιμή με το settingsStub() του συγκεκριμένου test πριν καλέσει το stage
    // (D17, T30). Υπάρχει εδώ μόνο ώστε το context() να παράγει πάντα valid
    // `PipelineContext`.
    settings: settingsStub(),
    threadId: 'thr-1',
    bodyText: RAW_BODY,
    redactedText: REDACTED_BODY,
    ...overrides,
  };
}

/** Οι τέσσερις τύποι απόφασης — η λίστα που σαρώνει ο έλεγχος του shadow guard. */
const ALL_DECISIONS: readonly Decision[] = [
  { kind: 'CREATE_TICKET', classification: CLASSIFICATION },
  { kind: 'APPEND_TO_TICKET', deskTicketId: 'ticket-42' },
  { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' },
  { kind: 'SKIP', reason: 'BLOCKED_DOMAIN' },
];

const CONTACT: DeskContact = { id: 'contact-7', email: 'pelatis@example.com' };

const TICKET: DeskTicket = {
  id: 'ticket-99',
  subject: CLASSIFICATION.suggestedSubject,
  priority: 'Normal',
  departmentId: DEPARTMENT_ID,
  contactId: CONTACT.id,
};

const UPLOADED: DeskAttachment = {
  id: 'att-1',
  name: 'αρχείο',
  isPublic: false,
};

/** Ένα MIME part όπως θα ερχόταν στο raw RFC822 του `getOriginalMessage`. */
interface FileFixture {
  readonly filename: string;
  readonly contentType: string;
  readonly disposition?: 'inline' | 'attachment';
  readonly bytes?: Uint8Array;
}

const MIME_BOUNDARY = 'act-stage-boundary';

/**
 * Χτίζει raw RFC822 μήνυμα με σώμα κειμένου και τα δοσμένα αρχεία — η ίδια
 * μορφή που κατεβάζει το `getOriginalMessage`. Τα tests μιλούν για αρχεία,
 * όχι για MIME.
 */
function rfc822With(files: readonly FileFixture[]): string {
  const sections = [
    ['Content-Type: text/plain; charset=utf-8', '', 'κείμενο του πελάτη'].join(
      '\r\n',
    ),
    ...files.map((file) =>
      [
        `Content-Type: ${file.contentType}`,
        `Content-Disposition: ${file.disposition ?? 'attachment'}; filename="${file.filename}"`,
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(file.bytes ?? Buffer.from('περιεχόμενο')).toString(
          'base64',
        ),
      ].join('\r\n'),
    ),
  ];

  return [
    'From: pelatis@example.com',
    `Content-Type: multipart/mixed; boundary="${MIME_BOUNDARY}"`,
    '',
    ...sections.map((section) => `--${MIME_BOUNDARY}\r\n${section}`),
    `--${MIME_BOUNDARY}--`,
    '',
  ].join('\r\n');
}

type SettingsOverrides = Record<string, unknown>;

/**
 * Τα overrides περνούν ως **descriptors** και όχι με σκέτο spread: το σενάριο
 * «η ρύθμιση δεν διαβάζεται» πρέπει να σκάσει μέσα στο stage, όχι στο
 * στήσιμο του test.
 */
function settingsStub(overrides: SettingsOverrides = {}): SettingsSnapshot {
  const base = {
    shadowMode: false,
    zohoDeskDefaultDepartmentId: DEPARTMENT_ID,
    zohoMailReviewFolderId: REVIEW_FOLDER_ID,
    zohoMailTicketedFolderId: TICKETED_FOLDER_ID,
    zohoMailSkippedFolderId: SKIPPED_FOLDER_ID,
    // Οι ετικέτες είναι ρυθμισμένες παντού· τα dispositions **όχι** — η
    // απουσία τους είναι ακριβώς η προεπιλογή του D24 (`move`), και τα
    // υπάρχοντα tests μετακίνησης πρέπει να περνούν χωρίς να τη δηλώνουν.
    zohoMailReviewLabelId: REVIEW_LABEL_ID,
    zohoMailTicketedLabelId: TICKETED_LABEL_ID,
    zohoMailSkippedLabelId: SKIPPED_LABEL_ID,
  };

  Object.defineProperties(base, Object.getOwnPropertyDescriptors(overrides));

  return base as unknown as SettingsSnapshot;
}

interface DeskMocks {
  findContactByEmail: jest.Mock<Promise<DeskContact | null>, [string]>;
  createContact: jest.Mock<Promise<DeskContact>, [CreateContactInput]>;
  createTicket: jest.Mock<Promise<DeskTicket>, [CreateTicketInput]>;
  associateTags: jest.Mock<Promise<void>, [string, readonly string[]]>;
  addComment: jest.Mock<Promise<void>, [string, string]>;
  uploadAttachment: jest.Mock<
    Promise<DeskAttachment>,
    [string, AttachmentUpload]
  >;
}

interface Harness {
  stage: ActStage;
  settings: SettingsSnapshot;
  /**
   * Το snapshot ταξιδεύει πλέον **μέσα** στο context, στο `ctx.settings`
   * (D17, T30 — ένα snapshot ανά job, το παίρνει η pipeline μία φορά και το
   * κουβαλά το context). Το wrapper κάνει merge το settingsStub() του test
   * πάνω στο context πριν καλέσει το stage, ώστε τα tests να μιλούν για
   * συμπεριφορά και όχι για το πού ζει το snapshot.
   */
  execute: (ctx: PipelineContext, decision: Decision) => Promise<ActResult>;
  disposeOf: (
    ctx: PipelineContext,
    decision: Decision,
  ) => Promise<DispositionResult>;
  /** **Κάθε** μέθοδος του Desk client — καμία δεν λείπει από τον έλεγχο. */
  desk: DeskMocks;
  mail: {
    moveToFolder: jest.Mock<Promise<void>, [string, string]>;
    applyLabel: jest.Mock<Promise<void>, [string, string]>;
    markAsRead: jest.Mock<Promise<void>, [string]>;
    getOriginalMessage: jest.Mock<Promise<string>, [string]>;
  };
  threadTicketMap: {
    upsert: jest.Mock<Promise<void>, [UpsertThreadTicketMapInput]>;
  };
  /**
   * Η **σειρά** των κλήσεων προς το Zoho Mail. Σε `both` δεν αρκεί να έγιναν
   * και τα δύο: η ετικέτα πρέπει να προηγηθεί της μετακίνησης (D24/T51).
   */
  mailCalls: string[];
  /** Όλα τα mocks μαζί — για το «μηδέν κλήσεις» του shadow mode. */
  allMocks: jest.Mock[];
}

async function createHarness(
  overrides: SettingsOverrides = {},
): Promise<Harness> {
  const desk: DeskMocks = {
    findContactByEmail: jest.fn<Promise<DeskContact | null>, [string]>(() =>
      Promise.resolve(CONTACT),
    ),
    createContact: jest.fn<Promise<DeskContact>, [CreateContactInput]>(() =>
      Promise.resolve(CONTACT),
    ),
    createTicket: jest.fn<Promise<DeskTicket>, [CreateTicketInput]>(() =>
      Promise.resolve(TICKET),
    ),
    associateTags: jest.fn<Promise<void>, [string, readonly string[]]>(() =>
      Promise.resolve(),
    ),
    addComment: jest.fn<Promise<void>, [string, string]>(() =>
      Promise.resolve(),
    ),
    uploadAttachment: jest.fn<
      Promise<DeskAttachment>,
      [string, AttachmentUpload]
    >(() => Promise.resolve(UPLOADED)),
  };
  const mailCalls: string[] = [];
  const mail = {
    moveToFolder: jest.fn<Promise<void>, [string, string]>(() => {
      mailCalls.push('moveToFolder');
      return Promise.resolve();
    }),
    applyLabel: jest.fn<Promise<void>, [string, string]>(() => {
      mailCalls.push('applyLabel');
      return Promise.resolve();
    }),
    markAsRead: jest.fn<Promise<void>, [string]>(() => {
      mailCalls.push('markAsRead');
      return Promise.resolve();
    }),
    // Το προεπιλεγμένο μήνυμα δεν έχει κανένα part με συνημμένο: τα tests που
    // δεν μιλούν για αρχεία δεν πρέπει να αλλάζουν συμπεριφορά επειδή
    // προστέθηκε η δεύτερη κλήση.
    getOriginalMessage: jest.fn<Promise<string>, [string]>(() =>
      Promise.resolve(''),
    ),
  };
  const threadTicketMap = {
    upsert: jest.fn<Promise<void>, [UpsertThreadTicketMapInput]>(() =>
      Promise.resolve(),
    ),
  };

  const moduleRef = await Test.createTestingModule({
    providers: [
      ActStage,
      { provide: ZohoDeskClient, useValue: desk },
      { provide: ZohoMailClient, useValue: mail },
      { provide: ThreadTicketMapRepository, useValue: threadTicketMap },
    ],
  }).compile();

  const stage = moduleRef.get(ActStage);
  const settings = settingsStub(overrides);

  return {
    stage,
    settings,
    execute: (ctx, decision) => stage.execute({ ...ctx, settings }, decision),
    disposeOf: (ctx, decision) =>
      stage.disposeOf({ ...ctx, settings }, decision),
    desk,
    mail,
    threadTicketMap,
    mailCalls,
    allMocks: [
      desk.findContactByEmail,
      desk.createContact,
      desk.createTicket,
      desk.associateTags,
      desk.addComment,
      desk.uploadAttachment,
      mail.moveToFolder,
      mail.applyLabel,
      mail.markAsRead,
      mail.getOriginalMessage,
      threadTicketMap.upsert,
    ],
  };
}

/**
 * Το payload που έφτασε στο `createTicket`, ως χαλαρό record: χρειάζεται
 * για να ελεγχθεί η **απουσία** πεδίου (`category`), που ο τύπος
 * `CreateTicketInput` δεν επιτρέπει καν να διατυπωθεί.
 */
function ticketPayload(desk: DeskMocks): Record<string, unknown> {
  return desk.createTicket.mock.calls[0][0] as unknown as Record<
    string,
    unknown
  >;
}

/** `PipelineContext` χωρίς `bodyText` — απέτυχε η ανάκτηση περιεχομένου. */
function contextWithoutBody(): PipelineContext {
  const ctx = context();
  return {
    zohoMessageId: ctx.zohoMessageId,
    summary: ctx.summary,
    settings: ctx.settings,
    redactedText: ctx.redactedText,
  };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('ActStage — shadow guard', () => {
  it.each(ALL_DECISIONS.map((decision) => [decision.kind, decision] as const))(
    'δεν αγγίζει κανέναν συνεργάτη σε shadow mode για απόφαση %s',
    async (_kind, decision) => {
      const harness = await createHarness({ shadowMode: true });

      await harness.execute(context(), decision);

      for (const mock of harness.allMocks) {
        expect(mock).not.toHaveBeenCalled();
      }
    },
  );

  it.each(ALL_DECISIONS.map((decision) => [decision.kind, decision] as const))(
    'επιστρέφει executed=false με την απόφαση που θα εκτελούσε για %s',
    async (_kind, decision) => {
      const harness = await createHarness({ shadowMode: true });

      const result = await harness.execute(context(), decision);

      expect(result).toEqual<ActResult>({
        executed: false,
        wouldBe: decision,
        deskWritesEnabled: true,
      });
    },
  );

  it('θεωρεί shadow mode το άγνωστο config και δεν εκτελεί τίποτα', async () => {
    const harness = await createHarness({
      get shadowMode(): boolean {
        throw new Error('το env δεν φορτώθηκε');
      },
    });

    const result = await harness.execute(context(), ALL_DECISIONS[0]);

    expect(result.executed).toBe(false);
    for (const mock of harness.allMocks) {
      expect(mock).not.toHaveBeenCalled();
    }
  });

  it('θεωρεί shadow mode κάθε τιμή που δεν είναι ρητά false', async () => {
    const harness = await createHarness({ shadowMode: undefined });

    const result = await harness.execute(context(), ALL_DECISIONS[0]);

    expect(result.executed).toBe(false);
    for (const mock of harness.allMocks) {
      expect(mock).not.toHaveBeenCalled();
    }
  });

  it('εκτελεί κανονικά όταν το shadow mode είναι κλειστό', async () => {
    const harness = await createHarness({ shadowMode: false });

    const result = await harness.execute(context(), ALL_DECISIONS[0]);

    expect(result.executed).toBe(true);
    expect(harness.desk.createTicket).toHaveBeenCalledTimes(1);
  });
});

/**
 * Μετά το D18 η εφαρμογή σηκώνεται και **χωρίς** τις υποχρεωτικές ρυθμίσεις,
 * οπότε η απουσία τους πρέπει να πιάνεται στο σημείο χρήσης — ρητά, με όνομα,
 * και **πριν** από κάθε I/O προς το Desk.
 */
describe('ActStage — υποχρεωτική ρύθμιση που λείπει', () => {
  it('δεν αγγίζει το Desk όταν λείπει το department, και λέει ποια ρύθμιση φταίει', async () => {
    const harness = await createHarness({
      zohoDeskDefaultDepartmentId: undefined,
    });

    await expect(
      harness.execute(context(), createTicketDecision()),
    ).rejects.toThrow(/zohoDeskDefaultDepartmentId/);

    expect(harness.desk.findContactByEmail).not.toHaveBeenCalled();
    expect(harness.desk.createContact).not.toHaveBeenCalled();
    expect(harness.desk.createTicket).not.toHaveBeenCalled();
  });
});

/**
 * D20 — το `act` stage δεν αποφασίζει ποτέ το τμήμα, μόνο μεταφράζει το `key`
 * που επέλεξε το LLM (T38) σε Zoho department id μέσω της λίστας του T37.
 */
describe('ActStage — CREATE_TICKET, δρομολόγηση τμήματος (D20)', () => {
  const DEPARTMENTS = [
    {
      key: 'sales',
      label: 'Πωλήσεις',
      description: 'Ερωτήσεις πριν την αγορά',
      zohoDepartmentId: 'zoho-dept-sales',
    },
    {
      key: 'technical',
      label: 'Τεχνικό',
      description: 'Τεχνικά προβλήματα',
      zohoDepartmentId: 'zoho-dept-technical',
    },
  ];

  it('κενή λίστα → το payload φέρει το προεπιλεγμένο τμήμα, όπως πριν το D20', async () => {
    const harness = await createHarness({ zohoDeskDepartments: [] });

    await harness.execute(context(), createTicketDecision());

    expect(ticketPayload(harness.desk).departmentId).toBe(DEPARTMENT_ID);
  });

  it('λίστα δύο τμημάτων → το payload φέρει το Zoho id της γραμμής sales, όχι το προεπιλεγμένο', async () => {
    const harness = await createHarness({ zohoDeskDepartments: DEPARTMENTS });

    await harness.execute(
      context(),
      createTicketDecision({ department: 'sales', departmentConfidence: 0.9 }),
    );

    expect(ticketPayload(harness.desk).departmentId).toBe('zoho-dept-sales');
    expect(ticketPayload(harness.desk).departmentId).not.toBe(DEPARTMENT_ID);
  });

  /** Δεύτερο τμήμα, ρητά, ώστε να μην περνά από τύχη λόγω σειράς της λίστας. */
  it('λίστα δύο τμημάτων → το payload φέρει το Zoho id της γραμμής technical', async () => {
    const harness = await createHarness({ zohoDeskDepartments: DEPARTMENTS });

    await harness.execute(
      context(),
      createTicketDecision({
        department: 'technical',
        departmentConfidence: 0.9,
      }),
    );

    expect(ticketPayload(harness.desk).departmentId).toBe(
      'zoho-dept-technical',
    );
  });

  it('department εκτός λίστας → σφάλμα, καμία κλήση createTicket ούτε createContact', async () => {
    const harness = await createHarness({ zohoDeskDepartments: DEPARTMENTS });

    await expect(
      harness.execute(
        context(),
        createTicketDecision({
          department: 'billing',
          departmentConfidence: 0.9,
        }),
      ),
    ).rejects.toThrow(/αποκλίνουν/);

    expect(harness.desk.findContactByEmail).not.toHaveBeenCalled();
    expect(harness.desk.createContact).not.toHaveBeenCalled();
    expect(harness.desk.createTicket).not.toHaveBeenCalled();
  });

  it('department απόν ενώ η λίστα δεν είναι κενή → σφάλμα, ποτέ σιωπηλό fallback στο προεπιλεγμένο', async () => {
    const harness = await createHarness({ zohoDeskDepartments: DEPARTMENTS });

    await expect(
      harness.execute(
        context(),
        createTicketDecision({ department: undefined }),
      ),
    ).rejects.toThrow(/αποκλίνουν/);

    expect(harness.desk.createTicket).not.toHaveBeenCalled();
  });

  it('shadow mode: καμία κλήση προς το Desk ανεξάρτητα από τη λίστα τμημάτων', async () => {
    const harness = await createHarness({
      shadowMode: true,
      zohoDeskDepartments: DEPARTMENTS,
    });

    const result = await harness.execute(
      context(),
      createTicketDecision({ department: 'sales', departmentConfidence: 0.9 }),
    );

    expect(result.executed).toBe(false);
    for (const mock of harness.allMocks) {
      expect(mock).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['NEEDS_REVIEW', { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' }],
    ['SKIP', { kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }],
  ] as const)(
    '%s δεν αγγίζει το Desk ακόμη και με ρυθμισμένα τμήματα',
    async (_kind, decision) => {
      const harness = await createHarness({
        zohoDeskDepartments: DEPARTMENTS,
      });

      const result = await harness.execute(context(), decision);

      expect(harness.desk.createTicket).not.toHaveBeenCalled();
      expect(result).toEqual<ActResult>({
        executed: true,
        deskWritesEnabled: true,
      });
    },
  );
});

/**
 * D31 — το `act` stage δεν κρίνει ποτέ προτεραιότητα: μεταφράζει το `key` που
 * επέλεξε το μοντέλο (T77) στην τιμή του picklist `priority` του Desk. Με κενή
 * λίστα η συμπεριφορά είναι **ακριβώς** αυτή του D13: η τιμή περνά αυτούσια.
 */
describe('ActStage — CREATE_TICKET, μετάφραση προτεραιότητας (D31)', () => {
  const PRIORITIES = [
    {
      key: 'routine',
      label: 'Συνήθης',
      description: 'Αίτημα χωρίς επίπτωση στη λειτουργία',
      zohoPriority: 'Low',
    },
    {
      key: 'critical',
      label: 'Κρίσιμο',
      description: 'Πλήρης διακοπή ή ζήτημα ασφαλείας',
      zohoPriority: 'Urgent',
    },
  ];

  it('κενή λίστα → το payload φέρει την τιμή του μοντέλου αυτούσια, όπως στο D13', async () => {
    const harness = await createHarness({ zohoDeskPriorities: [] });

    await harness.execute(
      context(),
      createTicketDecision({ priority: 'High' }),
    );

    expect(ticketPayload(harness.desk).priority).toBe('High');
  });

  it('απούσα λίστα → καμία μετάφραση, ίδια συμπεριφορά με την κενή', async () => {
    const harness = await createHarness({ zohoDeskPriorities: undefined });

    await harness.execute(
      context(),
      createTicketDecision({ priority: 'Medium' }),
    );

    expect(ticketPayload(harness.desk).priority).toBe('Medium');
  });

  it('λίστα δύο σκαλιών → το payload φέρει το zohoPriority του critical, όχι το key', async () => {
    const harness = await createHarness({ zohoDeskPriorities: PRIORITIES });

    await harness.execute(
      context(),
      createTicketDecision({ priority: 'critical' }),
    );

    expect(ticketPayload(harness.desk).priority).toBe('Urgent');
    expect(ticketPayload(harness.desk).priority).not.toBe('critical');
  });

  /** Δεύτερο σκαλί ρητά, ώστε να μην περνά από τύχη λόγω σειράς της λίστας. */
  it('λίστα δύο σκαλιών → το payload φέρει το zohoPriority του routine', async () => {
    const harness = await createHarness({ zohoDeskPriorities: PRIORITIES });

    await harness.execute(
      context(),
      createTicketDecision({ priority: 'routine' }),
    );

    expect(ticketPayload(harness.desk).priority).toBe('Low');
  });

  it('key εκτός λίστας → σφάλμα που λέει ποιο key γύρισε το μοντέλο και ποια ήταν διαθέσιμα', async () => {
    const harness = await createHarness({ zohoDeskPriorities: PRIORITIES });

    await expect(
      harness.execute(context(), createTicketDecision({ priority: 'High' })),
    ).rejects.toThrow(PriorityMismatchError);

    await expect(
      harness.execute(context(), createTicketDecision({ priority: 'High' })),
    ).rejects.toThrow(/High/);

    await expect(
      harness.execute(context(), createTicketDecision({ priority: 'High' })),
    ).rejects.toThrow(/routine.*critical|critical.*routine/);
  });

  it('key εκτός λίστας → καμία κλήση createTicket ούτε createContact', async () => {
    const harness = await createHarness({ zohoDeskPriorities: PRIORITIES });

    await expect(
      harness.execute(context(), createTicketDecision({ priority: 'άγνωστο' })),
    ).rejects.toThrow(PriorityMismatchError);

    expect(harness.desk.findContactByEmail).not.toHaveBeenCalled();
    expect(harness.desk.createContact).not.toHaveBeenCalled();
    expect(harness.desk.createTicket).not.toHaveBeenCalled();
  });

  /**
   * Ποτέ σιωπηλή πτώση στην πρώτη τιμή ή σε προεπιλογή (D31): η ασυμφωνία
   * σημαίνει ότι το μοντέλο αγνόησε το structured output, και αυτό είναι λόγος
   * ανθρώπινου ελέγχου — όχι λόγος να μαντέψουμε.
   */
  it('key εκτός λίστας → κανένα fallback στο πρώτο σκαλί', async () => {
    const harness = await createHarness({ zohoDeskPriorities: PRIORITIES });

    await expect(
      harness.execute(context(), createTicketDecision({ priority: 'High' })),
    ).rejects.toThrow(PriorityMismatchError);

    expect(harness.desk.createTicket).not.toHaveBeenCalled();
  });

  it('shadow mode: καμία κλήση προς το Desk ανεξάρτητα από τη λίστα προτεραιοτήτων', async () => {
    const harness = await createHarness({
      shadowMode: true,
      zohoDeskPriorities: PRIORITIES,
    });

    const result = await harness.execute(
      context(),
      createTicketDecision({ priority: 'critical' }),
    );

    expect(result.executed).toBe(false);
    for (const mock of harness.allMocks) {
      expect(mock).not.toHaveBeenCalled();
    }
  });
});

describe('ActStage — CREATE_TICKET, επαφή', () => {
  it('δεν δημιουργεί επαφή όταν το email αντιστοιχεί σε υπάρχουσα', async () => {
    const harness = await createHarness();

    await harness.execute(context(), createTicketDecision());

    expect(harness.desk.findContactByEmail).toHaveBeenCalledWith(
      'pelatis@example.com',
    );
    expect(harness.desk.createContact).not.toHaveBeenCalled();
    expect(ticketPayload(harness.desk).contactId).toBe(CONTACT.id);
  });

  it('δημιουργεί επαφή με το όνομα του αποστολέα όταν δεν βρεθεί καμία', async () => {
    const harness = await createHarness();
    harness.desk.findContactByEmail.mockResolvedValue(null);
    harness.desk.createContact.mockResolvedValue({
      id: 'contact-new',
      email: 'pelatis@example.com',
    });

    const result = await harness.execute(context(), createTicketDecision());

    expect(harness.desk.createContact).toHaveBeenCalledWith({
      email: 'pelatis@example.com',
      firstName: 'Μαρία',
      lastName: 'Παπαδοπούλου',
    });
    expect(ticketPayload(harness.desk).contactId).toBe('contact-new');
    expect(result.contactId).toBe('contact-new');
  });

  it('χρησιμοποιεί το local part του email ως επώνυμο όταν λείπει όνομα αποστολέα', async () => {
    const harness = await createHarness();
    harness.desk.findContactByEmail.mockResolvedValue(null);
    const ctx = context();
    const summary: MailMessageSummary = {
      messageId: ctx.summary.messageId,
      folderId: ctx.summary.folderId,
      fromAddress: ctx.summary.fromAddress,
      subject: ctx.summary.subject,
      receivedTime: ctx.summary.receivedTime,
    };

    await harness.execute({ ...ctx, summary }, createTicketDecision());

    expect(harness.desk.createContact).toHaveBeenCalledWith({
      email: 'pelatis@example.com',
      lastName: 'pelatis',
    });
  });

  it('περνά το όνομα του αποστολέα από τον sanitizer πριν φτάσει στο Desk', async () => {
    const harness = await createHarness();
    harness.desk.findContactByEmail.mockResolvedValue(null);
    const ctx = context();

    await harness.execute(
      {
        ...ctx,
        summary: { ...ctx.summary, fromName: '<script>x</script>Κώστας' },
      },
      createTicketDecision(),
    );

    const input = harness.desk.createContact.mock.calls[0][0] as {
      firstName?: string;
      lastName?: string;
    };
    expect(`${input.firstName ?? ''}${input.lastName ?? ''}`).not.toContain(
      '<',
    );
    expect(`${input.firstName ?? ''}${input.lastName ?? ''}`).not.toContain(
      'script',
    );
  });
});

describe('ActStage — CREATE_TICKET, payload', () => {
  it('στέλνει το department από το config', async () => {
    const harness = await createHarness();

    await harness.execute(context(), createTicketDecision());

    expect(ticketPayload(harness.desk).departmentId).toBe(DEPARTMENT_ID);
  });

  it('περνά το προτεινόμενο subject από τον sanitizer', async () => {
    const harness = await createHarness();
    const dirty = '<img src=x onerror=alert(1)>Δεν ανοίγει το site';

    await harness.execute(
      context(),
      createTicketDecision({ suggestedSubject: dirty }),
    );

    const subject = ticketPayload(harness.desk).subject;
    expect(subject).toBe(sanitizeSubject(dirty));
    expect(subject).not.toContain('onerror');
    expect(subject).not.toContain('<');
  });

  it('κόβει το subject στο όριο του sanitizer', async () => {
    const harness = await createHarness();
    const long = 'α'.repeat(400);

    await harness.execute(
      context(),
      createTicketDecision({ suggestedSubject: long }),
    );

    expect(String(ticketPayload(harness.desk).subject)).toHaveLength(
      SUBJECT_MAX_LENGTH,
    );
  });

  it('στέλνει στο Desk το πλήρες κείμενο, όχι το redacted', async () => {
    const harness = await createHarness();

    await harness.execute(context(), createTicketDecision());

    expect(ticketPayload(harness.desk).description).toBe(RAW_BODY);
    expect(ticketPayload(harness.desk).description).not.toBe(REDACTED_BODY);
  });

  it('πέφτει στην περίληψη ως description όταν λείπει το πλήρες κείμενο', async () => {
    const harness = await createHarness();

    await harness.execute(contextWithoutBody(), createTicketDecision());

    expect(ticketPayload(harness.desk).description).toBe(
      sanitizeSummary(CLASSIFICATION.summary),
    );
  });

  it('στέλνει σταθερό κείμενο-δείκτη όταν δεν υπάρχει ούτε κείμενο ούτε περίληψη', async () => {
    const harness = await createHarness();

    await harness.execute(
      contextWithoutBody(),
      createTicketDecision({ summary: '   ' }),
    );

    expect(ticketPayload(harness.desk).description).toBe(DESCRIPTION_FALLBACK);
  });

  it('μετατρέπει τις αλλαγές γραμμής του bodyText σε <br /> ώστε το Desk (που αποδίδει HTML) να μην τις χάνει', async () => {
    const harness = await createHarness();
    const multilineBody = 'πρώτη γραμμή\nδεύτερη γραμμή\n\nτρίτη μετά κενή';

    await harness.execute(
      { ...context(), bodyText: multilineBody },
      createTicketDecision(),
    );

    expect(ticketPayload(harness.desk).description).toBe(
      'πρώτη γραμμή<br />δεύτερη γραμμή<br /><br />τρίτη μετά κενή',
    );
  });

  it('μετατρέπει CRLF (\\r\\n) σε ένα <br />', async () => {
    const harness = await createHarness();

    await harness.execute(
      { ...context(), bodyText: 'γραμμή1\r\nγραμμή2' },
      createTicketDecision(),
    );

    expect(ticketPayload(harness.desk).description).toBe(
      'γραμμή1<br />γραμμή2',
    );
  });

  it('κάνει escape τα HTML metacharacters του bodyText ώστε ωμό markup του πελάτη να μην ερμηνευτεί από το Desk', async () => {
    const harness = await createHarness();
    const withMetachars =
      'Tom & Jerry <script>alert(1)</script> "quote" \'apo\'';

    await harness.execute(
      { ...context(), bodyText: withMetachars },
      createTicketDecision(),
    );

    const description = String(ticketPayload(harness.desk).description);
    expect(description).toBe(
      'Tom &amp; Jerry &lt;script&gt;alert(1)&lt;/script&gt; &quot;quote&quot; &#39;apo&#39;',
    );
    expect(description).not.toContain('<script>');
  });

  /** Χωρίς ρυθμισμένες προτεραιότητες ισχύει το D13: καμία μετάφραση. */
  it('περνά το priority αυτούσιο όταν δεν υπάρχει λίστα προτεραιοτήτων', async () => {
    const harness = await createHarness();

    await harness.execute(
      context(),
      createTicketDecision({ priority: 'High' }),
    );

    expect(ticketPayload(harness.desk).priority).toBe('High');
  });

  it('το payload του createTicket ΔΕΝ περιέχει ούτε category ούτε tags — το Desk απαντά 422 στο tags (επιβεβαιωμένο ζωντανά)', async () => {
    const harness = await createHarness();

    await harness.execute(
      context(),
      createTicketDecision({ category: 'billing' }),
    );

    const payload = ticketPayload(harness.desk);
    expect(payload).not.toHaveProperty('category');
    expect(payload).not.toHaveProperty('tags');
    expect(Object.keys(payload)).not.toContain('category');
    expect(Object.keys(payload)).not.toContain('tags');
  });

  it('δεν μετακινεί το email όταν δημιουργείται ticket', async () => {
    const harness = await createHarness();

    await harness.execute(context(), createTicketDecision());

    expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
  });
});

describe('ActStage — CREATE_TICKET, associateTags', () => {
  it('αναθέτει τα tags με δεύτερη κλήση, μετά τη δημιουργία του ticket', async () => {
    const harness = await createHarness();
    const order: string[] = [];
    harness.desk.createTicket.mockImplementation(() => {
      order.push('createTicket');
      return Promise.resolve(TICKET);
    });
    harness.desk.associateTags.mockImplementation(() => {
      order.push('associateTags');
      return Promise.resolve();
    });

    await harness.execute(
      context(),
      createTicketDecision({ category: 'billing' }),
    );

    expect(order).toEqual(['createTicket', 'associateTags']);
    expect(harness.desk.associateTags).toHaveBeenCalledWith(TICKET.id, [
      'billing',
    ]);
  });

  it('προσθέτει tag contains-credentials χωρίς να αλλάξει το priority', async () => {
    const harness = await createHarness();

    await harness.execute(
      context(),
      createTicketDecision({ containsCredentials: true, priority: 'Normal' }),
    );

    expect(harness.desk.associateTags).toHaveBeenCalledWith(TICKET.id, [
      'hosting',
      'contains-credentials',
    ]);
    expect(ticketPayload(harness.desk).priority).toBe('Normal');
  });

  it('σημειώνει με tag ότι το πρωτότυπο email είχε συνημμένα', async () => {
    const harness = await createHarness();
    const ctx = context();

    await harness.execute(
      { ...ctx, summary: { ...ctx.summary, hasAttachment: true } },
      createTicketDecision(),
    );

    expect(harness.desk.associateTags).toHaveBeenCalledWith(TICKET.id, [
      'hosting',
      'has-attachment',
    ]);
  });

  /**
   * Η ανάθεση tags γίνεται **μετά** τη δημιουργία του ticket και δεν
   * επιτρέπεται να την ακυρώσει: το ticket υπάρχει ήδη. Χαμένο tag είναι
   * ανεκτό — χαμένο ticket όχι. Ίδιο pattern με το `thread_ticket_map`.
   */
  it('επιστρέφει επιτυχία με warning TAG_ASSOCIATE_FAILED όταν αποτύχει η ανάθεση tags', async () => {
    const harness = await createHarness();
    harness.desk.associateTags.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.execute(context(), createTicketDecision());

    expect(result.executed).toBe(true);
    expect(result.deskTicketId).toBe(TICKET.id);
    expect(result.warnings).toEqual(['TAG_ASSOCIATE_FAILED']);
  });

  it('συνδυάζει τα warnings όταν αποτυγχάνουν και η ανάθεση tags και η εγγραφή του thread map', async () => {
    const harness = await createHarness();
    harness.desk.associateTags.mockRejectedValue(new Error('zoho κάτω'));
    harness.threadTicketMap.upsert.mockRejectedValue(new Error('mongo κάτω'));

    const result = await harness.execute(context(), createTicketDecision());

    expect(result.executed).toBe(true);
    expect(result.warnings).toEqual([
      'TAG_ASSOCIATE_FAILED',
      'THREAD_MAP_WRITE_FAILED',
    ]);
  });
});

describe('ActStage — CREATE_TICKET, thread_ticket_map', () => {
  it('γράφει το map μετά την επιτυχή δημιουργία του ticket', async () => {
    const harness = await createHarness();
    const order: string[] = [];
    harness.desk.createTicket.mockImplementation(() => {
      order.push('createTicket');
      return Promise.resolve(TICKET);
    });
    harness.threadTicketMap.upsert.mockImplementation(() => {
      order.push('upsert');
      return Promise.resolve(undefined);
    });

    const result = await harness.execute(context(), createTicketDecision());

    expect(order).toEqual(['createTicket', 'upsert']);
    expect(harness.threadTicketMap.upsert).toHaveBeenCalledWith({
      zohoThreadId: 'thr-1',
      deskTicketId: TICKET.id,
      contactId: CONTACT.id,
    });
    expect(result.deskTicketId).toBe(TICKET.id);
  });

  /**
   * Κενό κλειδί στο `thread_ticket_map` θα ταίριαζε με κάθε επόμενο μήνυμα
   * που επίσης δεν έχει νήμα — δηλαδή θα κολλούσε άσχετες συζητήσεις στο ίδιο
   * ticket. Το messageId είναι μοναδικό, οπότε το χειρότερο γίνεται «κανένα
   * ταίριασμα ποτέ».
   */
  it('πέφτει στο messageId όταν το threadId λείπει, ποτέ κενό κλειδί', async () => {
    const harness = await createHarness();
    const ctx = context();
    delete ctx.threadId;

    await harness.execute(ctx, createTicketDecision());

    expect(harness.threadTicketMap.upsert).toHaveBeenCalledWith({
      zohoThreadId: 'msg-1',
      deskTicketId: TICKET.id,
      contactId: CONTACT.id,
    });
  });

  it('επιστρέφει επιτυχία με το ticketId όταν αποτύχει η εγγραφή του map', async () => {
    const harness = await createHarness();
    harness.threadTicketMap.upsert.mockRejectedValue(new Error('mongo κάτω'));

    const result = await harness.execute(context(), createTicketDecision());

    expect(result.executed).toBe(true);
    expect(result.deskTicketId).toBe(TICKET.id);
  });
});

describe('ActStage — APPEND_TO_TICKET', () => {
  const decision: Decision = {
    kind: 'APPEND_TO_TICKET',
    deskTicketId: 'ticket-42',
  };

  it('προσθέτει το πλήρες κείμενο ως σχόλιο στο υπάρχον ticket', async () => {
    const harness = await createHarness();

    const result = await harness.execute(context(), decision);

    expect(harness.desk.addComment).toHaveBeenCalledWith('ticket-42', RAW_BODY);
    expect(result).toEqual<ActResult>({
      executed: true,
      deskWritesEnabled: true,
      deskTicketId: 'ticket-42',
    });
  });

  it('δεν δημιουργεί ticket ούτε επαφή ούτε μετακινεί το email', async () => {
    const harness = await createHarness();

    await harness.execute(context(), decision);

    expect(harness.desk.createTicket).not.toHaveBeenCalled();
    expect(harness.desk.createContact).not.toHaveBeenCalled();
    expect(harness.desk.findContactByEmail).not.toHaveBeenCalled();
    expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
    expect(harness.threadTicketMap.upsert).not.toHaveBeenCalled();
  });

  it('στέλνει κείμενο-δείκτη αντί για κενό σχόλιο όταν λείπει το κείμενο', async () => {
    const harness = await createHarness();

    await harness.execute(contextWithoutBody(), decision);

    expect(harness.desk.addComment).toHaveBeenCalledWith(
      'ticket-42',
      DESCRIPTION_FALLBACK,
    );
  });

  it('μετατρέπει τις αλλαγές γραμμής σε <br /> και κάνει escape στο σχόλιο όπως και στο description του ticket', async () => {
    const harness = await createHarness();
    const multilineBody = 'γραμμή1\nγραμμή2 & <b>bold</b>';

    await harness.execute({ ...context(), bodyText: multilineBody }, decision);

    expect(harness.desk.addComment).toHaveBeenCalledWith(
      'ticket-42',
      'γραμμή1<br />γραμμή2 &amp; &lt;b&gt;bold&lt;/b&gt;',
    );
  });
});

describe('ActStage — NEEDS_REVIEW / SKIP', () => {
  it.each([
    ['NEEDS_REVIEW', { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' }],
    ['SKIP', { kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }],
  ] as const)(
    'δεν αγγίζει το Desk και δεν μετακινεί τίποτα στο execute για %s',
    async (_kind, decision) => {
      const harness = await createHarness();

      const result = await harness.execute(context(), decision);

      // Η μετακίνηση ανήκει πλέον στο finalize (T22): πρώτα γράφεται το Mongo.
      expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
      expect(harness.desk.findContactByEmail).not.toHaveBeenCalled();
      expect(harness.desk.createContact).not.toHaveBeenCalled();
      expect(harness.desk.createTicket).not.toHaveBeenCalled();
      expect(harness.desk.addComment).not.toHaveBeenCalled();
      expect(result).toEqual<ActResult>({
        executed: true,
        deskWritesEnabled: true,
      });
    },
  );
});

/**
 * D29 — δοκιμαστική λειτουργία: το Desk μένει άθικτο, το Zoho Mail όχι. Δεν
 * είναι δεύτερο shadow mode και δεν επιτρέπεται να γίνει: το μήνυμα όντως
 * τακτοποιείται, απλώς δεν αποκτά ticket.
 */
describe('ActStage — deskWritesEnabled: false (D29)', () => {
  const appendDecision: Decision = {
    kind: 'APPEND_TO_TICKET',
    deskTicketId: 'ticket-42',
  };

  const DEPARTMENTS = [
    {
      key: 'sales',
      label: 'Πωλήσεις',
      description: 'Ερωτήσεις πριν την αγορά',
      zohoDepartmentId: 'zoho-dept-sales',
    },
  ];

  it('CREATE_TICKET: καμία εγγραφή στο Desk και καμία ανάκτηση πρωτοτύπου', async () => {
    const harness = await createHarness({ deskWritesEnabled: false });

    await harness.execute(context(), createTicketDecision());

    expect(harness.desk.findContactByEmail).not.toHaveBeenCalled();
    expect(harness.desk.createContact).not.toHaveBeenCalled();
    expect(harness.desk.createTicket).not.toHaveBeenCalled();
    expect(harness.desk.associateTags).not.toHaveBeenCalled();
    expect(harness.desk.uploadAttachment).not.toHaveBeenCalled();
    expect(harness.threadTicketMap.upsert).not.toHaveBeenCalled();
    // Η δεύτερη κλήση για τα συνημμένα υπάρχει **μόνο** για το ticket· χωρίς
    // ticket είναι σκέτο κόστος σε bytes και σε rate limit του Zoho.
    expect(harness.mail.getOriginalMessage).not.toHaveBeenCalled();
  });

  it('CREATE_TICKET: executed=true χωρίς deskTicketId, με DESK_WRITES_DISABLED', async () => {
    const harness = await createHarness({ deskWritesEnabled: false });

    const result = await harness.execute(context(), createTicketDecision());

    // `executed: true` επειδή δεν είμαστε σε shadow mode — το finalize γράφει
    // `shadowMode: !executed` και το μήνυμα όντως θα τακτοποιηθεί.
    expect(result.executed).toBe(true);
    expect(result.deskTicketId).toBeUndefined();
    expect(result.warnings).toEqual(['DESK_WRITES_DISABLED']);
  });

  it('APPEND_TO_TICKET: κανένα σχόλιο στο υπάρχον ticket, ίδιο σχήμα αποτελέσματος', async () => {
    const harness = await createHarness({ deskWritesEnabled: false });

    const result = await harness.execute(context(), appendDecision);

    expect(harness.desk.addComment).not.toHaveBeenCalled();
    expect(harness.desk.uploadAttachment).not.toHaveBeenCalled();
    expect(harness.mail.getOriginalMessage).not.toHaveBeenCalled();
    expect(result.executed).toBe(true);
    expect(result.deskTicketId).toBeUndefined();
    expect(result.warnings).toEqual(['DESK_WRITES_DISABLED']);
  });

  /**
   * Κλειδώνει τη σειρά: ο guard μπαίνει **μετά** το `resolveDepartmentId`.
   * Ολόκληρο το νόημα της δοκιμαστικής λειτουργίας είναι να βγει η αστοχία
   * αντιστοίχισης τμημάτων εδώ, όχι την πρώτη μέρα σε production.
   */
  it('CREATE_TICKET: τμήμα εκτός λίστας σκάει κανονικά, όπως στην πλήρη λειτουργία', async () => {
    const harness = await createHarness({
      deskWritesEnabled: false,
      zohoDeskDepartments: DEPARTMENTS,
    });

    await expect(
      harness.execute(
        context(),
        createTicketDecision({
          department: 'billing',
          departmentConfidence: 0.9,
        }),
      ),
    ).rejects.toThrow(/αποκλίνουν/);

    expect(harness.desk.createTicket).not.toHaveBeenCalled();
  });

  /**
   * Ίδια απαίτηση, ένα σκαλί πιο κάτω (D31 πάνω στο D29): και η μετάφραση
   * προτεραιότητας είναι καθαρή αναζήτηση χωρίς δίκτυο, οπότε η λάθος
   * αντιστοίχιση οφείλει να φανεί **στη δοκιμή**, όχι την πρώτη μέρα σε
   * production.
   */
  it('CREATE_TICKET: προτεραιότητα εκτός λίστας σκάει κανονικά, όπως στην πλήρη λειτουργία', async () => {
    const harness = await createHarness({
      deskWritesEnabled: false,
      zohoDeskPriorities: [
        {
          key: 'critical',
          label: 'Κρίσιμο',
          description: 'Πλήρης διακοπή',
          zohoPriority: 'Urgent',
        },
      ],
    });

    await expect(
      harness.execute(context(), createTicketDecision({ priority: 'High' })),
    ).rejects.toThrow(PriorityMismatchError);

    expect(harness.desk.createTicket).not.toHaveBeenCalled();
  });

  it('NEEDS_REVIEW και SKIP δεν αλλάζουν καθόλου — δεν άγγιζαν ποτέ το Desk', async () => {
    const harness = await createHarness({ deskWritesEnabled: false });

    const review = await harness.execute(context(), {
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });
    const skip = await harness.execute(context(), {
      kind: 'SKIP',
      reason: 'BLOCKED_DOMAIN',
    });

    expect(review.warnings).toBeUndefined();
    expect(skip.warnings).toBeUndefined();
    expect(review.executed).toBe(true);
    expect(skip.executed).toBe(true);
  });

  /**
   * Το ίχνος στη Mongo (D29). Τα warnings μένουν στα logs, οπότε χωρίς δικό
   * του πεδίο ένα `TICKETED` με `deskTicketId: null` θα ήταν για πάντα
   * αδιάκριτο από αποτυχία του Desk. Το πεδίο τίθεται σε **κάθε** μονοπάτι:
   * το finalize δεν επιτρέπεται να μαντεύει.
   */
  it.each([
    ['CREATE_TICKET', createTicketDecision()],
    ['APPEND_TO_TICKET', appendDecision],
    ['NEEDS_REVIEW', { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' }],
    ['SKIP', { kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }],
  ] as const)(
    'το αποτέλεσμα του %s κουβαλά deskWritesEnabled: false',
    async (_kind, decision) => {
      const harness = await createHarness({ deskWritesEnabled: false });

      const result = await harness.execute(context(), decision);

      expect(result).toMatchObject({ deskWritesEnabled: false });
    },
  );

  it.each([
    ['CREATE_TICKET', createTicketDecision()],
    ['APPEND_TO_TICKET', appendDecision],
    ['NEEDS_REVIEW', { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' }],
    ['SKIP', { kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }],
  ] as const)(
    'το αποτέλεσμα του %s κουβαλά deskWritesEnabled: true στην πλήρη λειτουργία',
    async (_kind, decision) => {
      const harness = await createHarness({ deskWritesEnabled: true });

      const result = await harness.execute(context(), decision);

      expect(result).toMatchObject({ deskWritesEnabled: true });
    },
  );

  /**
   * Και σε shadow mode: η ρύθμιση ίσχυε, απλώς δεν έφτασε να μετρήσει. Το
   * πεδίο λέει τι **ήταν ρυθμισμένο**, όχι τι εκτελέστηκε — αυτό το λέει το
   * `executed`.
   */
  it('γράφει τη ρύθμιση αυτούσια ακόμη και σε shadow mode', async () => {
    const off = await createHarness({
      shadowMode: true,
      deskWritesEnabled: false,
    });
    const on = await createHarness({ shadowMode: true });

    await expect(
      off.execute(context(), createTicketDecision()),
    ).resolves.toMatchObject({ executed: false, deskWritesEnabled: false });
    await expect(
      on.execute(context(), createTicketDecision()),
    ).resolves.toMatchObject({ executed: false, deskWritesEnabled: true });
  });

  // ── Η έκβαση στο Mail τρέχει ακέραιη: αυτό είναι το όλο νόημα ──

  it('disposeOf: ετικέτα και μετακίνηση κανονικά για ticketed', async () => {
    const harness = await createHarness({
      deskWritesEnabled: false,
      zohoMailTicketedDisposition: 'both',
    });

    const result = await harness.disposeOf(context(), createTicketDecision());

    expect(harness.mailCalls).toEqual([
      'applyLabel',
      'moveToFolder',
      'markAsRead',
    ]);
    expect(result).toEqual({
      applied: ['label', 'move'],
      folderId: TICKETED_FOLDER_ID,
      labelId: TICKETED_LABEL_ID,
    });
  });

  it('disposeOf: ο κανόνας τακτοποίησης του SKIP εκτελείται ακέραιος', async () => {
    const harness = await createHarness({
      deskWritesEnabled: false,
      zohoMailSkippedRules: [rule({ disposition: 'both', markAsRead: true })],
    });

    const result = await harness.disposeOf(context(), {
      kind: 'SKIP',
      reason: 'NOT_SUPPORT_REQUEST',
      skippedRuleKey: 'ads',
    });

    expect(harness.mailCalls).toEqual([
      'applyLabel',
      'moveToFolder',
      'markAsRead',
    ]);
    expect(result).toEqual({
      applied: ['label', 'move'],
      folderId: RULE_FOLDER_ID,
      labelId: RULE_LABEL_ID,
    });
  });

  // ── Ο shadow guard είναι από πάνω και κερδίζει ──

  it('shadow mode μαζί με κλειστές εγγραφές: κερδίζει το shadow, καμία κλήση πουθενά', async () => {
    const harness = await createHarness({
      shadowMode: true,
      deskWritesEnabled: false,
    });
    const decision = createTicketDecision();

    const result = await harness.execute(context(), decision);
    const disposition = await harness.disposeOf(context(), decision);

    expect(result.executed).toBe(false);
    expect(result.wouldBe).toEqual(decision);
    expect(disposition).toEqual({ applied: [] });
    for (const mock of harness.allMocks) {
      expect(mock).not.toHaveBeenCalled();
    }
  });

  // ── Regression guard: με ενεργές εγγραφές τίποτα δεν αλλάζει ──

  it('deskWritesEnabled: true → το CREATE_TICKET γράφει κανονικά στο Desk', async () => {
    const harness = await createHarness({ deskWritesEnabled: true });

    const result = await harness.execute(context(), createTicketDecision());

    expect(harness.desk.createTicket).toHaveBeenCalledTimes(1);
    expect(harness.threadTicketMap.upsert).toHaveBeenCalledTimes(1);
    expect(result.deskTicketId).toBe(TICKET.id);
    expect(result.warnings).toBeUndefined();
  });

  it('deskWritesEnabled: true → το APPEND_TO_TICKET γράφει κανονικά σχόλιο', async () => {
    const harness = await createHarness({ deskWritesEnabled: true });

    const result = await harness.execute(context(), appendDecision);

    expect(harness.desk.addComment).toHaveBeenCalledTimes(1);
    expect(result.deskTicketId).toBe('ticket-42');
    expect(result.warnings).toBeUndefined();
  });

  /**
   * Ρύθμιση που δεν διαβάζεται σημαίνει **κανονική λειτουργία** — αντίστροφα
   * από το `shadowMode`. Το επικίνδυνο σενάριο το φράζει ήδη ο shadow guard
   * από πάνω, ενώ ένα σιωπηλά κλειστό Desk θα άφηνε αιτήματα πελατών χωρίς
   * ticket χωρίς να το ζητήσει κανείς.
   */
  it('ρύθμιση που δεν διαβάζεται → οι εγγραφές μένουν ενεργές', async () => {
    const harness = await createHarness({
      get deskWritesEnabled(): boolean {
        throw new Error('το env δεν φορτώθηκε');
      },
    });

    const result = await harness.execute(context(), createTicketDecision());

    expect(harness.desk.createTicket).toHaveBeenCalledTimes(1);
    expect(result.deskTicketId).toBe(TICKET.id);
  });

  it('απούσα ρύθμιση → οι εγγραφές μένουν ενεργές', async () => {
    const harness = await createHarness({ deskWritesEnabled: undefined });

    const result = await harness.execute(context(), createTicketDecision());

    expect(harness.desk.createTicket).toHaveBeenCalledTimes(1);
    expect(result.deskTicketId).toBe(TICKET.id);
  });
});

describe('ActStage — disposeOf', () => {
  const needsReview: Decision = {
    kind: 'NEEDS_REVIEW',
    reason: 'LOW_CONFIDENCE',
  };
  const skip: Decision = { kind: 'SKIP', reason: 'BLOCKED_DOMAIN' };

  it('μετακινεί στον φάκελο review όσα χρειάζονται ανθρώπινη κρίση', async () => {
    const harness = await createHarness();

    const result = await harness.disposeOf(context(), needsReview);

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      REVIEW_FOLDER_ID,
    );
    expect(result).toEqual({ applied: ['move'], folderId: REVIEW_FOLDER_ID });
  });

  it('μετακινεί στον φάκελο skipped όσα απορρίφθηκαν', async () => {
    const harness = await createHarness();

    const result = await harness.disposeOf(context(), skip);

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      SKIPPED_FOLDER_ID,
    );
    expect(result).toEqual({ applied: ['move'], folderId: SKIPPED_FOLDER_ID });
  });

  /**
   * Πριν, ό,τι έγινε ticket δεν μετακινούνταν πουθενά — υπήρχε ήδη αντίγραφο
   * στο Desk. Ο χρήστης το άλλαξε: κάθε μήνυμα πρέπει να καταλήγει σε
   * φάκελο, ώστε το inbox να αδειάζει.
   */
  it.each([
    [
      'CREATE_TICKET',
      { kind: 'CREATE_TICKET', classification: CLASSIFICATION },
    ],
    [
      'APPEND_TO_TICKET',
      { kind: 'APPEND_TO_TICKET', deskTicketId: 'ticket-42' },
    ],
  ] as const)(
    'μετακινεί στον φάκελο ticketed όταν το αίτημα έγινε ticket (%s)',
    async (_kind, decision) => {
      const harness = await createHarness();

      const result = await harness.disposeOf(context(), decision);

      expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
        'msg-1',
        TICKETED_FOLDER_ID,
      );
      expect(result).toEqual({
        applied: ['move'],
        folderId: TICKETED_FOLDER_ID,
      });
    },
  );

  it('αφήνει το μήνυμα στη θέση του όταν δεν έχει ρυθμιστεί φάκελος review', async () => {
    const harness = await createHarness({ zohoMailReviewFolderId: '   ' });

    const result = await harness.disposeOf(context(), needsReview);

    expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
    expect(result).toEqual({
      applied: [],
      warnings: ['FOLDER_NOT_CONFIGURED'],
    });
  });

  it('αφήνει το μήνυμα στη θέση του όταν δεν έχει ρυθμιστεί φάκελος ticketed', async () => {
    const harness = await createHarness({ zohoMailTicketedFolderId: '' });

    const result = await harness.disposeOf(context(), createTicketDecision());

    expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
    expect(result).toEqual({
      applied: [],
      warnings: ['FOLDER_NOT_CONFIGURED'],
    });
  });

  it('αφήνει το μήνυμα στη θέση του όταν δεν έχει ρυθμιστεί φάκελος skipped', async () => {
    const harness = await createHarness({ zohoMailSkippedFolderId: '' });

    const result = await harness.disposeOf(context(), skip);

    expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
    expect(result).toEqual({
      applied: [],
      warnings: ['FOLDER_NOT_CONFIGURED'],
    });
  });

  it('δεν πετά ποτέ όταν αποτύχει η κλήση — επιστρέφει warning', async () => {
    const harness = await createHarness();
    harness.mail.moveToFolder.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.disposeOf(context(), needsReview);

    expect(result).toEqual({ applied: [], warnings: ['MOVE_FAILED'] });
  });

  it.each(ALL_DECISIONS.map((decision) => [decision.kind, decision] as const))(
    'δεν μετακινεί τίποτα σε shadow mode για απόφαση %s',
    async (_kind, decision) => {
      const harness = await createHarness({ shadowMode: true });

      const result = await harness.disposeOf(context(), decision);

      expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
      expect(result).toEqual({ applied: [] });
    },
  );

  it('θεωρεί shadow mode το config που δεν διαβάζεται και δεν μετακινεί', async () => {
    const harness = await createHarness({
      get shadowMode(): boolean {
        throw new Error('το env δεν φορτώθηκε');
      },
    });

    const result = await harness.disposeOf(context(), needsReview);

    expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
    expect(result).toEqual({ applied: [] });
  });
});

describe('ActStage — disposeOf, mark as read μετά τη μετακίνηση', () => {
  const needsReview: Decision = {
    kind: 'NEEDS_REVIEW',
    reason: 'LOW_CONFIDENCE',
  };

  it('σημαίνει το μήνυμα ως διαβασμένο μετά από επιτυχή μετακίνηση', async () => {
    const harness = await createHarness();

    await harness.disposeOf(context(), needsReview);

    expect(harness.mail.markAsRead).toHaveBeenCalledWith('msg-1');
  });

  it('δεν σημαίνει τίποτα ως διαβασμένο όταν αποτύχει η μετακίνηση', async () => {
    const harness = await createHarness();
    harness.mail.moveToFolder.mockRejectedValue(new Error('zoho κάτω'));

    await harness.disposeOf(context(), needsReview);

    expect(harness.mail.markAsRead).not.toHaveBeenCalled();
  });

  it('δεν σημαίνει τίποτα ως διαβασμένο όταν λείπει ο φάκελος', async () => {
    const harness = await createHarness({ zohoMailReviewFolderId: '' });

    await harness.disposeOf(context(), needsReview);

    expect(harness.mail.markAsRead).not.toHaveBeenCalled();
  });

  it('η μετακίνηση παραμένει επιτυχής με warning MARK_READ_FAILED όταν αποτύχει το markAsRead', async () => {
    const harness = await createHarness();
    harness.mail.markAsRead.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.disposeOf(context(), needsReview);

    expect(result).toEqual({
      applied: ['move'],
      folderId: REVIEW_FOLDER_ID,
      warnings: ['MARK_READ_FAILED'],
    });
  });
});

/**
 * D24 (T51) — η έκβαση παύει να σημαίνει αποκλειστικά «μετακίνησε». Κάθε μία
 * από τις τρεις εκβάσεις έχει δικό της disposition, και το stage οφείλει να
 * καλέσει **ακριβώς** ό,τι ζητά αυτό — τίποτα λιγότερο, τίποτα παραπάνω.
 */
describe('ActStage — disposeOf, ετικέτα αντί για (ή μαζί με) μετακίνηση (D24)', () => {
  /** Έκβαση → η απόφαση που την παράγει, η ρύθμισή της και οι προορισμοί της. */
  const OUTCOMES = [
    [
      'review',
      { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' },
      'zohoMailReviewDisposition',
      REVIEW_FOLDER_ID,
      REVIEW_LABEL_ID,
      'zohoMailReviewLabelId',
    ],
    [
      'ticketed',
      { kind: 'CREATE_TICKET', classification: CLASSIFICATION },
      'zohoMailTicketedDisposition',
      TICKETED_FOLDER_ID,
      TICKETED_LABEL_ID,
      'zohoMailTicketedLabelId',
    ],
    [
      'skipped',
      { kind: 'SKIP', reason: 'BLOCKED_DOMAIN' },
      'zohoMailSkippedDisposition',
      SKIPPED_FOLDER_ID,
      SKIPPED_LABEL_ID,
      'zohoMailSkippedLabelId',
    ],
  ] as const satisfies readonly (readonly [
    string,
    Decision,
    string,
    string,
    string,
    string,
  ])[];

  /** Και οι εννέα συνδυασμοί έκβασης × disposition. */
  const COMBINATIONS = OUTCOMES.flatMap(
    ([outcome, decision, key, folder, label]) =>
      (['move', 'label', 'both'] as const).map(
        (disposition) =>
          [outcome, disposition, decision, key, folder, label] as const,
      ),
  );

  it.each(COMBINATIONS)(
    'η έκβαση %s με disposition %s καλεί ακριβώς τις μεθόδους που της αναλογούν',
    async (_outcome, disposition, decision, key, folder, label) => {
      const harness = await createHarness({ [key]: disposition });

      const result = await harness.disposeOf(context(), decision);

      if (disposition === 'move') {
        expect(harness.mail.moveToFolder).toHaveBeenCalledWith('msg-1', folder);
        expect(harness.mail.applyLabel).not.toHaveBeenCalled();
        expect(result).toEqual({ applied: ['move'], folderId: folder });
        return;
      }

      if (disposition === 'label') {
        expect(harness.mail.applyLabel).toHaveBeenCalledWith('msg-1', label);
        // Το μήνυμα **μένει στη θέση του** — αυτός είναι όλος ο λόγος του D24.
        expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
        expect(result).toEqual({ applied: ['label'], labelId: label });
        return;
      }

      expect(harness.mail.applyLabel).toHaveBeenCalledWith('msg-1', label);
      expect(harness.mail.moveToFolder).toHaveBeenCalledWith('msg-1', folder);
      expect(result).toEqual({
        applied: ['label', 'move'],
        folderId: folder,
        labelId: label,
      });
    },
  );

  /**
   * Ρητή απαίτηση του D24, όχι λεπτομέρεια: το `markAsRead` υπήρχε ώστε ένα
   * μήνυμα που **έφυγε** να μη μοιάζει αδιάβαστο στον επόμενο φάκελο. Ένα
   * μήνυμα που μένει στο inbox και σημαίνεται διαβασμένο χάνει ακριβώς την
   * ορατότητα για την οποία δεν μετακινήθηκε.
   */
  it('δεν σημαίνει το μήνυμα ως διαβασμένο σε disposition label', async () => {
    const harness = await createHarness({ zohoMailReviewDisposition: 'label' });

    await harness.disposeOf(context(), {
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });

    expect(harness.mail.markAsRead).not.toHaveBeenCalled();
  });

  it('σημαίνει το μήνυμα ως διαβασμένο σε disposition both, όπου όντως μετακινήθηκε', async () => {
    const harness = await createHarness({ zohoMailReviewDisposition: 'both' });

    await harness.disposeOf(context(), {
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });

    expect(harness.mail.markAsRead).toHaveBeenCalledWith('msg-1');
  });

  /**
   * Η σειρά δεν είναι αισθητική: αν μετακινηθεί πρώτα και μετά αποτύχει η
   * ετικέτα, το μήνυμα έχει ήδη φύγει από τα μάτια του ανθρώπου με ελλιπή
   * σήμανση. Η αντίστροφη σειρά αφήνει, στη χειρότερη, ένα σημασμένο μήνυμα
   * στη θέση του — ορατό.
   */
  it('βάζει την ετικέτα πριν τη μετακίνηση σε disposition both', async () => {
    const harness = await createHarness({ zohoMailSkippedDisposition: 'both' });

    await harness.disposeOf(context(), {
      kind: 'SKIP',
      reason: 'BLOCKED_DOMAIN',
    });

    expect(harness.mailCalls).toEqual([
      'applyLabel',
      'moveToFolder',
      'markAsRead',
    ]);
  });

  it('μετακινεί κανονικά όταν αποτύχει η ετικέτα σε both', async () => {
    const harness = await createHarness({ zohoMailReviewDisposition: 'both' });
    harness.mail.applyLabel.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.disposeOf(context(), {
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      REVIEW_FOLDER_ID,
    );
    expect(result).toEqual({
      applied: ['move'],
      folderId: REVIEW_FOLDER_ID,
      warnings: ['LABEL_FAILED'],
    });
  });

  it('κρατά την ετικέτα όταν αποτύχει η μετακίνηση σε both', async () => {
    const harness = await createHarness({ zohoMailReviewDisposition: 'both' });
    harness.mail.moveToFolder.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.disposeOf(context(), {
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });

    expect(harness.mail.applyLabel).toHaveBeenCalledWith(
      'msg-1',
      REVIEW_LABEL_ID,
    );
    expect(harness.mail.markAsRead).not.toHaveBeenCalled();
    expect(result).toEqual({
      applied: ['label'],
      labelId: REVIEW_LABEL_ID,
      warnings: ['MOVE_FAILED'],
    });
  });

  /** Ένα warning θα έκρυβε το άλλο — γι' αυτό ο πληθυντικός. */
  it('επιστρέφει και τα δύο warnings όταν αποτύχουν και τα δύο σκέλη', async () => {
    const harness = await createHarness({ zohoMailReviewDisposition: 'both' });
    harness.mail.applyLabel.mockRejectedValue(new Error('zoho κάτω'));
    harness.mail.moveToFolder.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.disposeOf(context(), {
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });

    expect(result).toEqual({
      applied: [],
      warnings: ['LABEL_FAILED', 'MOVE_FAILED'],
    });
  });

  it.each([
    ['κενή', ''],
    ['μόνο κενά', '   '],
    ['απούσα', undefined],
  ])(
    'δεν καλεί ποτέ το Zoho με %s ετικέτα — LABEL_NOT_CONFIGURED',
    async (_case, labelId) => {
      const harness = await createHarness({
        zohoMailSkippedDisposition: 'label',
        zohoMailSkippedLabelId: labelId,
      });

      const result = await harness.disposeOf(context(), {
        kind: 'SKIP',
        reason: 'BLOCKED_DOMAIN',
      });

      expect(harness.mail.applyLabel).not.toHaveBeenCalled();
      expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
      expect(result).toEqual({
        applied: [],
        warnings: ['LABEL_NOT_CONFIGURED'],
      });
    },
  );

  it('μετακινεί κανονικά σε both ακόμη κι όταν λείπει η ετικέτα', async () => {
    const harness = await createHarness({
      zohoMailTicketedDisposition: 'both',
      zohoMailTicketedLabelId: '',
    });

    const result = await harness.disposeOf(context(), createTicketDecision());

    expect(harness.mail.applyLabel).not.toHaveBeenCalled();
    expect(result).toEqual({
      applied: ['move'],
      folderId: TICKETED_FOLDER_ID,
      warnings: ['LABEL_NOT_CONFIGURED'],
    });
  });

  /** Η ετικέτα είναι εγγραφή προς τα έξω όσο και η μετακίνηση. */
  it('δεν βάζει ετικέτα σε shadow mode', async () => {
    const harness = await createHarness({
      shadowMode: true,
      zohoMailReviewDisposition: 'label',
    });

    const result = await harness.disposeOf(context(), {
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });

    expect(harness.mail.applyLabel).not.toHaveBeenCalled();
    expect(result).toEqual({ applied: [] });
  });

  /**
   * Άγνωστη τιμή (παλιό snapshot, χειροκίνητη εγγραφή στη βάση) σημαίνει τη
   * συμπεριφορά του D16, όχι «καμία ενέργεια»: ένα μήνυμα χωρίς σήμανση είναι
   * μήνυμα που χάθηκε.
   */
  it.each([
    ['άγνωστη τιμή', 'ετικετα'],
    ['απούσα ρύθμιση', undefined],
  ])('πέφτει πίσω στη μετακίνηση με %s disposition', async (_case, value) => {
    const harness = await createHarness({ zohoMailReviewDisposition: value });

    const result = await harness.disposeOf(context(), {
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      REVIEW_FOLDER_ID,
    );
    expect(harness.mail.applyLabel).not.toHaveBeenCalled();
    expect(result).toEqual({ applied: ['move'], folderId: REVIEW_FOLDER_ID });
  });

  it('θεωρεί μετακίνηση το disposition που δεν διαβάζεται', async () => {
    const harness = await createHarness({
      get zohoMailSkippedDisposition(): string {
        throw new Error('το snapshot δεν φορτώθηκε');
      },
    });

    const result = await harness.disposeOf(context(), {
      kind: 'SKIP',
      reason: 'BLOCKED_DOMAIN',
    });

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      SKIPPED_FOLDER_ID,
    );
    expect(result).toEqual({ applied: ['move'], folderId: SKIPPED_FOLDER_ID });
  });
});

/**
 * D28 (T65) — ένα SKIP που κουβαλά `skippedRuleKey` παίρνει την έκβαση **του
 * κανόνα του**, όχι την προεπιλεγμένη των skipped. Χωρίς κλειδί, ή με κλειδί
 * που δεν αντιστοιχεί σε κανόνα του snapshot, τίποτα δεν αλλάζει.
 */
describe('ActStage — disposeOf, η έκβαση του κανόνα τακτοποίησης (D28)', () => {
  const skipWithRule = (key = 'ads'): Decision => ({
    kind: 'SKIP',
    reason: 'NOT_SUPPORT_REQUEST',
    skippedRuleKey: key,
  });

  it('μετακινεί στον φάκελο του κανόνα, όχι στον προεπιλεγμένο των skipped', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [rule({ disposition: 'move' })],
    });

    const result = await harness.disposeOf(context(), skipWithRule());

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      RULE_FOLDER_ID,
    );
    expect(result).toEqual({ applied: ['move'], folderId: RULE_FOLDER_ID });
  });

  it('βάζει την ετικέτα του κανόνα χωρίς να μετακινήσει τίποτα σε disposition label', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [rule({ disposition: 'label' })],
    });

    const result = await harness.disposeOf(context(), skipWithRule());

    expect(harness.mail.applyLabel).toHaveBeenCalledWith(
      'msg-1',
      RULE_LABEL_ID,
    );
    expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
    expect(result).toEqual({ applied: ['label'], labelId: RULE_LABEL_ID });
  });

  it('εκτελεί και τα δύο σκέλη του κανόνα, την ετικέτα πρώτα', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [rule({ disposition: 'both' })],
    });

    const result = await harness.disposeOf(context(), skipWithRule());

    expect(harness.mailCalls).toEqual(['applyLabel', 'moveToFolder']);
    expect(result).toEqual({
      applied: ['label', 'move'],
      folderId: RULE_FOLDER_ID,
      labelId: RULE_LABEL_ID,
    });
  });

  /**
   * Η ρητή απόκλιση του D28 από το D24: ο κανόνας δηλώνει «αυτό είναι
   * θόρυβος», οπότε η απώλεια ορατότητας είναι το ζητούμενο — ακόμη και σε
   * μήνυμα που έμεινε στη θέση του με σκέτη ετικέτα.
   */
  it('σημαίνει διαβασμένο τον κανόνα label με markAsRead, παρότι το μήνυμα δεν μετακινήθηκε', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [rule({ disposition: 'label', markAsRead: true })],
    });

    await harness.disposeOf(context(), skipWithRule());

    expect(harness.mail.markAsRead).toHaveBeenCalledWith('msg-1');
  });

  it('δεν σημαίνει τίποτα ως διαβασμένο όταν ο κανόνας λέει markAsRead false, παρότι η μετακίνηση πέτυχε', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [rule({ disposition: 'move', markAsRead: false })],
    });

    const result = await harness.disposeOf(context(), skipWithRule());

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      RULE_FOLDER_ID,
    );
    expect(harness.mail.markAsRead).not.toHaveBeenCalled();
    expect(result).toEqual({ applied: ['move'], folderId: RULE_FOLDER_ID });
  });

  it('δεν σημαίνει διαβασμένο όταν η μετακίνηση του κανόνα απέτυχε — το μήνυμα μένει ορατό', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [rule({ disposition: 'move', markAsRead: true })],
    });
    harness.mail.moveToFolder.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.disposeOf(context(), skipWithRule());

    expect(harness.mail.markAsRead).not.toHaveBeenCalled();
    expect(result).toEqual({ applied: [], warnings: ['MOVE_FAILED'] });
  });

  it('δεν σημαίνει διαβασμένο σε κανόνα both όταν έγινε μόνο το ένα σκέλος', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [rule({ disposition: 'both', markAsRead: true })],
    });
    harness.mail.applyLabel.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.disposeOf(context(), skipWithRule());

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      RULE_FOLDER_ID,
    );
    expect(harness.mail.markAsRead).not.toHaveBeenCalled();
    expect(result).toEqual({
      applied: ['move'],
      folderId: RULE_FOLDER_ID,
      warnings: ['LABEL_FAILED'],
    });
  });

  it('κρατά την έκβαση του κανόνα με warning MARK_READ_FAILED όταν αποτύχει η σήμανση', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [rule({ disposition: 'label', markAsRead: true })],
    });
    harness.mail.markAsRead.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.disposeOf(context(), skipWithRule());

    expect(result).toEqual({
      applied: ['label'],
      labelId: RULE_LABEL_ID,
      warnings: ['MARK_READ_FAILED'],
    });
  });

  /** Άκυρος στόχος κανόνα: warning, ποτέ κλήση με κενό id (D28). */
  it('δεν καλεί το Zoho με κενό φάκελο κανόνα και δεν σημαίνει διαβασμένο', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [
        rule({ disposition: 'move', folderId: '  ', markAsRead: true }),
      ],
    });

    const result = await harness.disposeOf(context(), skipWithRule());

    expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
    expect(harness.mail.markAsRead).not.toHaveBeenCalled();
    expect(result).toEqual({
      applied: [],
      warnings: ['FOLDER_NOT_CONFIGURED'],
    });
  });

  /**
   * Λάθος τακτοποίηση ενός email που **σωστά** δεν έγινε ticket είναι πλήρως
   * ανακτήσιμη — γι' αυτό fallback και warning, όχι εξαίρεση ούτε NEEDS_REVIEW
   * (D28, σε αντίθεση με το `DepartmentMismatchError` του D20).
   */
  it('πέφτει στην προεπιλεγμένη έκβαση με SKIPPED_RULE_NOT_FOUND όταν το κλειδί δεν υπάρχει στο snapshot', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [rule({ key: 'ads' })],
    });

    const result = await harness.disposeOf(context(), skipWithRule('άγνωστο'));

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      SKIPPED_FOLDER_ID,
    );
    expect(result).toEqual({
      applied: ['move'],
      folderId: SKIPPED_FOLDER_ID,
      warnings: ['SKIPPED_RULE_NOT_FOUND'],
    });
  });

  it('πέφτει στην προεπιλεγμένη έκβαση με SKIPPED_RULE_NOT_FOUND όταν η λίστα κανόνων δεν διαβάζεται', async () => {
    const harness = await createHarness({
      get zohoMailSkippedRules(): unknown {
        throw new Error('το snapshot δεν φορτώθηκε');
      },
    });

    const result = await harness.disposeOf(context(), skipWithRule());

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      SKIPPED_FOLDER_ID,
    );
    expect(result).toEqual({
      applied: ['move'],
      folderId: SKIPPED_FOLDER_ID,
      warnings: ['SKIPPED_RULE_NOT_FOUND'],
    });
  });

  /** Regression guard: χωρίς κλειδί, τίποτα δεν άλλαξε. */
  it('κρατά την προεπιλεγμένη έκβαση των skipped όταν το SKIP δεν κουβαλά κλειδί', async () => {
    const harness = await createHarness({
      zohoMailSkippedRules: [rule({ disposition: 'label' })],
    });

    const result = await harness.disposeOf(context(), {
      kind: 'SKIP',
      reason: 'BLOCKED_DOMAIN',
    });

    expect(harness.mail.moveToFolder).toHaveBeenCalledWith(
      'msg-1',
      SKIPPED_FOLDER_ID,
    );
    expect(harness.mail.applyLabel).not.toHaveBeenCalled();
    expect(harness.mail.markAsRead).toHaveBeenCalledWith('msg-1');
    expect(result).toEqual({ applied: ['move'], folderId: SKIPPED_FOLDER_ID });
  });

  /** Οι κανόνες αφορούν **μόνο** ό,τι αποφασίστηκε να μη γίνει ticket (D28). */
  it.each([
    [
      'NEEDS_REVIEW',
      { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' },
      REVIEW_FOLDER_ID,
    ],
    [
      'CREATE_TICKET',
      { kind: 'CREATE_TICKET', classification: CLASSIFICATION },
      TICKETED_FOLDER_ID,
    ],
  ] as const)(
    'δεν εφαρμόζει κανέναν κανόνα στην απόφαση %s',
    async (_kind, decision, folder) => {
      const harness = await createHarness({
        zohoMailSkippedRules: [rule({ disposition: 'label' })],
      });

      const result = await harness.disposeOf(context(), decision);

      expect(harness.mail.moveToFolder).toHaveBeenCalledWith('msg-1', folder);
      expect(harness.mail.applyLabel).not.toHaveBeenCalled();
      expect(result).toEqual({ applied: ['move'], folderId: folder });
    },
  );

  /** Ο guard του shadow mode μένει ένας, στην κορυφή του `disposeOf`. */
  it('δεν αγγίζει το Zoho σε shadow mode ούτε με κανόνα που ταίριαξε', async () => {
    const harness = await createHarness({
      shadowMode: true,
      zohoMailSkippedRules: [rule({ disposition: 'both', markAsRead: true })],
    });

    const result = await harness.disposeOf(context(), skipWithRule());

    expect(harness.mail.applyLabel).not.toHaveBeenCalled();
    expect(harness.mail.moveToFolder).not.toHaveBeenCalled();
    expect(harness.mail.markAsRead).not.toHaveBeenCalled();
    expect(result).toEqual({ applied: [] });
  });
});

/**
 * Τα συνημμένα κατεβαίνουν με **δεύτερη** κλήση `getOriginalMessage`, μέσα στο
 * act stage και μόνο στα μονοπάτια που καταλήγουν σε ticket. Ό,τι δεν ανέβει
 * γράφεται στο ίδιο το ticket: ο κανόνας «ποτέ σιωπηλή απόρριψη» δεν κάνει
 * εξαίρεση για αρχεία.
 */
describe('ActStage — συνημμένα, τι ανεβαίνει', () => {
  const LOGO: FileFixture = {
    filename: 'logo.png',
    contentType: 'image/png',
    disposition: 'inline',
    bytes: Buffer.from([1, 2, 3, 4]),
  };
  const INVOICE: FileFixture = {
    filename: 'τιμολόγιο.pdf',
    contentType: 'application/pdf',
    bytes: Buffer.from([9, 9, 9]),
  };

  it('ανεβάζει και την inline εικόνα και το κανονικό συνημμένο στο νέο ticket', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(
      rfc822With([LOGO, INVOICE]),
    );

    await harness.execute(context(), createTicketDecision());

    expect(harness.mail.getOriginalMessage).toHaveBeenCalledWith('msg-1');
    expect(harness.desk.uploadAttachment).toHaveBeenCalledTimes(2);
    expect(harness.desk.uploadAttachment.mock.calls[0]).toEqual([
      TICKET.id,
      {
        filename: 'logo.png',
        contentType: 'image/png',
        bytes: new Uint8Array([1, 2, 3, 4]),
      },
    ]);
    expect(harness.desk.uploadAttachment.mock.calls[1][1].filename).toBe(
      'τιμολόγιο.pdf',
    );
  });

  it('ανεβάζει μόνο αφού υπάρχει το ticket', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(rfc822With([INVOICE]));
    const order: string[] = [];
    harness.desk.createTicket.mockImplementation(() => {
      order.push('createTicket');
      return Promise.resolve(TICKET);
    });
    harness.desk.uploadAttachment.mockImplementation(() => {
      order.push('uploadAttachment');
      return Promise.resolve(UPLOADED);
    });

    await harness.execute(context(), createTicketDecision());

    expect(order).toEqual(['createTicket', 'uploadAttachment']);
  });

  it('ανεβάζει τα αρχεία και στο υπάρχον ticket του νήματος', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(rfc822With([INVOICE]));

    await harness.execute(context(), {
      kind: 'APPEND_TO_TICKET',
      deskTicketId: 'ticket-42',
    });

    expect(harness.desk.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(harness.desk.uploadAttachment.mock.calls[0][0]).toBe('ticket-42');
  });

  /**
   * Τα μηνύματα που καταλήγουν `SKIP`/`NEEDS_REVIEW` δεν πληρώνουν την
   * επιπλέον κλήση — αυτός ήταν όλος ο λόγος που η ανάκτηση μπήκε εδώ και όχι
   * στο `fetch-content`.
   */
  it.each([
    ['NEEDS_REVIEW', { kind: 'NEEDS_REVIEW', reason: 'LOW_CONFIDENCE' }],
    ['SKIP', { kind: 'SKIP', reason: 'BLOCKED_DOMAIN' }],
  ] as const)(
    'δεν ξανακατεβάζει το πρωτότυπο μήνυμα για %s',
    async (_kind, decision) => {
      const harness = await createHarness();

      await harness.execute(context(), decision);

      expect(harness.mail.getOriginalMessage).not.toHaveBeenCalled();
      expect(harness.desk.uploadAttachment).not.toHaveBeenCalled();
    },
  );

  /**
   * Το Zoho **δεν** αναφέρει τις inline εικόνες ως συνημμένα (επιβεβαιωμένο
   * ζωντανά: το `attachmentinfo` επέστρεψε 2 από 3 parts). Το tag πρέπει να
   * λέει την αλήθεια για ό,τι πραγματικά βρέθηκε στο μήνυμα.
   */
  it('σημειώνει has-attachment όταν το Zoho δεν το ανέφερε αλλά υπάρχει inline εικόνα', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(rfc822With([LOGO]));

    await harness.execute(context(), createTicketDecision());

    expect(harness.desk.associateTags).toHaveBeenCalledWith(TICKET.id, [
      'hosting',
      'has-attachment',
    ]);
  });

  /**
   * Το Desk αποδίδει κάθε `<br />` με αισθητό κενό, οπότε ένα σκέτο διπλό
   * newline δεν ξεχωρίζει από τα κενά ανάμεσα στις γραμμές του πελάτη: η
   * ενότητα διαβάζεται σαν να τη σύνταξε ο ίδιος. Χρειάζεται μεγαλύτερο
   * κενό για να φανεί ότι το κείμενο από εκεί και κάτω είναι δικό μας.
   */
  it('ξεχωρίζει οπτικά την ενότητα των συνημμένων από το κείμενο του πελάτη', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(rfc822With([LOGO]));

    await harness.execute(context(), createTicketDecision());

    const description = ticketPayload(harness.desk).description;

    expect(description).toContain(
      '<br /><br /><br />Συνημμένα: 1 αρχείο επισυνάπτεται',
    );
  });

  it('δεν αγγίζει ούτε το description ούτε το upload όταν το μήνυμα δεν έχει κανένα αρχείο', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(rfc822With([]));

    const result = await harness.execute(context(), createTicketDecision());

    expect(harness.desk.uploadAttachment).not.toHaveBeenCalled();
    expect(ticketPayload(harness.desk).description).toBe(RAW_BODY);
    expect(ticketPayload(harness.desk).description).not.toContain('Συνημμένα');
    expect(result.warnings).toBeUndefined();
  });
});

describe('ActStage — συνημμένα, ό,τι δεν μεταφέρεται γράφεται στο ticket', () => {
  it('δεν ανεβάζει αρχείο πάνω από το όριο, αλλά το ονομάζει στο description', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(
      rfc822With([
        {
          filename: 'μεγάλο.pdf',
          contentType: 'application/pdf',
          bytes: Buffer.allocUnsafe(ATTACHMENT_MAX_FILE_BYTES + 1),
        },
      ]),
    );

    await harness.execute(context(), createTicketDecision());

    expect(harness.desk.uploadAttachment).not.toHaveBeenCalled();
    const description = String(ticketPayload(harness.desk).description);
    expect(description).toContain(RAW_BODY);
    expect(description).toContain('Δεν μεταφέρθηκαν: μεγάλο.pdf');
    expect(description).toContain('πάνω από το όριο των 10 MB');
  });

  it('δεν ανεβάζει τύπο εκτός λίστας, αλλά τον ονομάζει στο description', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(
      rfc822With([
        { filename: 'contract.zip', contentType: 'application/zip' },
        { filename: 'ok.pdf', contentType: 'application/pdf' },
      ]),
    );

    await harness.execute(context(), createTicketDecision());

    expect(harness.desk.uploadAttachment).toHaveBeenCalledTimes(1);
    const description = String(ticketPayload(harness.desk).description);
    expect(description).toContain('1 αρχείο επισυνάπτεται στο ticket');
    expect(description).toContain(
      'Δεν μεταφέρθηκαν: contract.zip (τύπος αρχείου εκτός λίστας',
    );
  });

  it('κόβει στο όριο πλήθους και αναφέρει όσα δεν χώρεσαν', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(
      rfc822With(
        Array.from({ length: ATTACHMENT_MAX_COUNT + 1 }, (_, i) => ({
          filename: `αρχείο-${i}.pdf`,
          contentType: 'application/pdf',
        })),
      ),
    );

    await harness.execute(context(), createTicketDecision());

    expect(harness.desk.uploadAttachment).toHaveBeenCalledTimes(
      ATTACHMENT_MAX_COUNT,
    );
    expect(String(ticketPayload(harness.desk).description)).toContain(
      `Δεν μεταφέρθηκαν: αρχείο-${ATTACHMENT_MAX_COUNT}.pdf (πάνω από το όριο των ${ATTACHMENT_MAX_COUNT} αρχείων`,
    );
  });

  /**
   * Το όνομα αρχείου είναι untrusted όσο και το σώμα του email, και ταξιδεύει
   * σε πεδίο που το Desk αποδίδει ως HTML.
   *
   * Το δείγμα δεν έχει `/` επίτηδες: ο `sanitizeAttachmentFilename` κόβει στη
   * διαδρομή, οπότε ένα `</script>` θα είχε ήδη εξαφανιστεί ως path segment
   * και το test δεν θα απεδείκνυε τίποτα για το escaping. Την άλλη άκρη —
   * ότι όντως κόβεται η διαδρομή — την κλειδώνει το επόμενο test.
   */
  it('δεν αφήνει filename με HTML metacharacters να περάσει ως markup', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(
      rfc822With([
        {
          filename: '<img src=x onerror=alert(1)>.zip',
          contentType: 'application/zip',
        },
      ]),
    );

    await harness.execute(context(), createTicketDecision());

    const description = String(ticketPayload(harness.desk).description);
    expect(description).not.toContain('<img');
    expect(description).toContain('&lt;img src=x onerror=alert(1)&gt;.zip');
  });

  it('κρατά μόνο το τελευταίο τμήμα ενός filename με διαδρομή', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(
      rfc822With([
        { filename: '../../etc/passwd.zip', contentType: 'application/zip' },
      ]),
    );

    await harness.execute(context(), createTicketDecision());

    const description = String(ticketPayload(harness.desk).description);
    expect(description).toContain('Δεν μεταφέρθηκαν: passwd.zip');
    expect(description).not.toContain('etc');
  });

  it('γράφει την ίδια ενότητα και στο σχόλιο του APPEND_TO_TICKET', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(
      rfc822With([
        { filename: 'contract.zip', contentType: 'application/zip' },
      ]),
    );

    await harness.execute(context(), {
      kind: 'APPEND_TO_TICKET',
      deskTicketId: 'ticket-42',
    });

    const [, content] = harness.desk.addComment.mock.calls[0];
    expect(content).toContain(RAW_BODY);
    expect(content).toContain('Δεν μεταφέρθηκαν: contract.zip');
  });
});

describe('ActStage — συνημμένα, αστοχίες που δεν ακυρώνουν το ticket', () => {
  const TWO_FILES: readonly FileFixture[] = [
    { filename: 'πρώτο.pdf', contentType: 'application/pdf' },
    { filename: 'δεύτερο.pdf', contentType: 'application/pdf' },
  ];

  it('ανεβάζει τα υπόλοιπα όταν αποτύχει ένα αρχείο, με warning', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(rfc822With(TWO_FILES));
    harness.desk.uploadAttachment.mockRejectedValueOnce(new Error('zoho κάτω'));

    const result = await harness.execute(context(), createTicketDecision());

    expect(result.executed).toBe(true);
    expect(result.deskTicketId).toBe(TICKET.id);
    expect(harness.desk.uploadAttachment).toHaveBeenCalledTimes(2);
    expect(result.warnings).toEqual(['ATTACHMENT_UPLOAD_FAILED']);
  });

  /**
   * Το description γράφτηκε πριν τα uploads και λέει ότι το αρχείο
   * επισυνάπτεται. Αν τελικά δεν ανέβηκε, κάποιος πρέπει να το πει — αλλιώς
   * το ticket ισχυρίζεται κάτι ψευδές και το αρχείο χάνεται σιωπηλά.
   */
  it('γράφει σχόλιο στο ticket με τα αρχεία που τελικά δεν ανέβηκαν', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(rfc822With(TWO_FILES));
    harness.desk.uploadAttachment.mockRejectedValueOnce(new Error('zoho κάτω'));

    await harness.execute(context(), createTicketDecision());

    const [ticketId, content] =
      harness.desk.addComment.mock.calls[
        harness.desk.addComment.mock.calls.length - 1
      ];
    expect(ticketId).toBe(TICKET.id);
    expect(content).toContain('πρώτο.pdf');
    expect(content).toContain('δεν ανέβηκε');
  });

  it('κάνει escape και στα ονόματα του σχολίου αποτυχίας', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(
      rfc822With([
        { filename: '<img src=x>.pdf', contentType: 'application/pdf' },
      ]),
    );
    harness.desk.uploadAttachment.mockRejectedValue(new Error('zoho κάτω'));

    await harness.execute(context(), createTicketDecision());

    const [, content] = harness.desk.addComment.mock.calls[0];
    expect(content).not.toContain('<img');
    expect(content).toContain('&lt;img src=x&gt;.pdf');
  });

  it('δεν ρίχνει το ticket όταν αποτύχει και το σχόλιο της αποτυχίας', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockResolvedValue(rfc822With(TWO_FILES));
    harness.desk.uploadAttachment.mockRejectedValue(new Error('zoho κάτω'));
    harness.desk.addComment.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.execute(context(), createTicketDecision());

    expect(result.executed).toBe(true);
    expect(result.warnings).toEqual(['ATTACHMENT_UPLOAD_FAILED']);
  });

  /**
   * Χαμένο συνημμένο είναι ανεκτό· χαμένο ticket όχι. Η αποτυχία της δεύτερης
   * κλήσης δεν ακυρώνει τίποτα — αλλά ούτε σωπαίνει: το ticket λέει ρητά ότι
   * το πρωτότυπο δεν ανακτήθηκε.
   */
  it('δημιουργεί το ticket με warning όταν αποτύχει η ανάκτηση του πρωτοτύπου', async () => {
    const harness = await createHarness();
    harness.mail.getOriginalMessage.mockRejectedValue(new Error('zoho κάτω'));

    const result = await harness.execute(context(), createTicketDecision());

    expect(result.executed).toBe(true);
    expect(result.deskTicketId).toBe(TICKET.id);
    expect(result.warnings).toEqual(['ATTACHMENT_FETCH_FAILED']);
    expect(harness.desk.uploadAttachment).not.toHaveBeenCalled();
    expect(String(ticketPayload(harness.desk).description)).toContain(
      'δεν ανακτήθηκε',
    );
  });
});
