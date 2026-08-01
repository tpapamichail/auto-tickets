import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import type { SettingsSnapshot } from '../../config/settings.types';
import { ClassificationAuditRepository } from '../../persistence/repositories/classification-audit.repository';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import type { OperatorActionInput } from '../../persistence/repositories/processed-message.repository';
import { ThreadTicketMapRepository } from '../../persistence/repositories/thread-ticket-map.repository';
import type { ClassificationAudit } from '../../persistence/schemas/classification-audit.schema';
import type { ProcessedMessage } from '../../persistence/schemas/processed-message.schema';
import { ZohoDeskClient } from '../../zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../../zoho/mail/zoho-mail.client';
import {
  ApproveBlockedError,
  ApproveExecutor,
  ApproveUpstreamError,
} from './approve.executor';

const MESSAGE_ID = 'msg-1';
const INBOX_FOLDER_ID = 'folder-inbox';
const REVIEW_FOLDER_ID = 'folder-review';
const TICKETED_FOLDER_ID = 'folder-ticketed';
const DEPARTMENT_ID = 'dept-77';
const TICKET_ID = 'TCK-9';
const CONTACT_ID = 'contact-1';
const BODY_HTML = '<p>Το site μου δεν ανοίγει</p>';
const BODY_TEXT = 'Το site μου δεν ανοίγει';

const settings = (overrides: Record<string, unknown> = {}) =>
  ({
    maxContentChars: 4000,
    zohoDeskDefaultDepartmentId: 'dept-default',
    zohoDeskDepartments: [
      {
        key: 'hosting-team',
        label: 'Φιλοξενία',
        description: 'θέματα hosting',
        zohoDepartmentId: DEPARTMENT_ID,
      },
    ],
    zohoDeskPriorities: [
      {
        key: 'urgent',
        label: 'Επείγον',
        description: 'κάτι δεν δουλεύει',
        zohoPriority: 'High',
      },
    ],
    zohoMailReviewFolderId: REVIEW_FOLDER_ID,
    zohoMailTicketedDisposition: 'move',
    zohoMailTicketedFolderId: TICKETED_FOLDER_ID,
    ...overrides,
  }) as unknown as SettingsSnapshot;

/** Η κρίση του μοντέλου όπως κάθεται στο `classification_audit`. */
const parsedResult = (overrides: Record<string, unknown> = {}) => ({
  isSupportRequest: true,
  confidence: 0.62,
  reasoning: 'δεν είμαι σίγουρο',
  category: 'hosting',
  priority: 'urgent',
  suggestedSubject: 'Το site δεν ανοίγει',
  summary: 'Ο πελάτης αναφέρει downtime',
  containsCredentials: false,
  department: 'hosting-team',
  departmentConfidence: 0.9,
  ...overrides,
});

const audit = (overrides: Partial<ClassificationAudit> = {}) =>
  ({
    zohoMessageId: MESSAGE_ID,
    parsedResult: parsedResult(),
    createdAt: new Date('2026-07-30T09:00:00.000Z'),
    ...overrides,
  }) as unknown as ClassificationAudit;

const message = (overrides: Partial<ProcessedMessage> = {}) =>
  ({
    zohoMessageId: MESSAGE_ID,
    zohoThreadId: 'thread-9',
    folderId: INBOX_FOLDER_ID,
    fromAddress: 'pelatis@example.com',
    subject: 'Θέμα από header',
    status: 'NEEDS_REVIEW',
    decisionPath: 'LLM',
    ...overrides,
  }) as unknown as ProcessedMessage;

/** Το έγγραφο όπως το επιστρέφει η ατομική μετάβαση, με το ίχνος μέσα. */
function transitioned(input: OperatorActionInput): ProcessedMessage {
  return message({
    status: 'TICKETED',
    operatorActions: [
      {
        action: 'APPROVE',
        at: new Date('2026-07-31T10:00:00.000Z'),
        ...(input.params !== undefined ? { params: input.params } : {}),
        outcome: 'PENDING',
      },
    ],
  } as unknown as Partial<ProcessedMessage>);
}

/** Ένα MIME part όπως θα ερχόταν στο raw RFC822 του `getOriginalMessage`. */
const MIME_BOUNDARY = 'approve-boundary';

function rfc822WithFile(filename: string, contentType: string): string {
  const section = [
    `Content-Type: ${contentType}`,
    `Content-Disposition: attachment; filename="${filename}"`,
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('περιεχόμενο').toString('base64'),
  ].join('\r\n');

  return [
    'From: pelatis@example.com',
    `Content-Type: multipart/mixed; boundary="${MIME_BOUNDARY}"`,
    '',
    `--${MIME_BOUNDARY}\r\n${section}`,
    `--${MIME_BOUNDARY}--`,
    '',
  ].join('\r\n');
}

async function harness(
  options: {
    audits?: ClassificationAudit[];
    current?: ProcessedMessage | null;
    transition?: ProcessedMessage | null;
    mail?: Record<string, unknown>;
    desk?: Record<string, unknown>;
    threadMap?: Record<string, unknown>;
  } = {},
) {
  const findByMessageId = jest
    .fn()
    .mockResolvedValue(
      options.current === undefined ? message() : options.current,
    );

  const applyOperatorAction = jest
    .fn<Promise<ProcessedMessage | null>, [OperatorActionInput]>()
    .mockImplementation((input) =>
      Promise.resolve(
        options.transition === undefined
          ? transitioned(input)
          : options.transition,
      ),
    );

  const completeOperatorAction = jest.fn().mockResolvedValue(undefined);
  const markStatus = jest.fn().mockResolvedValue(true);

  const findByZohoMessageId = jest
    .fn()
    .mockResolvedValue(
      options.audits === undefined ? [audit()] : options.audits,
    );

  const mail = {
    getContent: jest.fn().mockResolvedValue(BODY_HTML),
    getOriginalMessage: jest.fn().mockResolvedValue(''),
    applyLabel: jest.fn().mockResolvedValue(undefined),
    moveToFolder: jest.fn().mockResolvedValue(undefined),
    markAsRead: jest.fn().mockResolvedValue(undefined),
    ...options.mail,
  };

  const desk = {
    findContactByEmail: jest.fn().mockResolvedValue({ id: CONTACT_ID }),
    createContact: jest.fn().mockResolvedValue({ id: 'contact-new' }),
    createTicket: jest.fn().mockResolvedValue({ id: TICKET_ID }),
    associateTags: jest.fn().mockResolvedValue(undefined),
    uploadAttachment: jest.fn().mockResolvedValue({ id: 'att-1' }),
    addComment: jest.fn().mockResolvedValue(undefined),
    ...options.desk,
  };

  const threadMap = {
    upsert: jest.fn().mockResolvedValue(undefined),
    ...options.threadMap,
  };

  const moduleRef = await Test.createTestingModule({
    providers: [
      ApproveExecutor,
      {
        provide: ProcessedMessageRepository,
        useValue: {
          findByMessageId,
          applyOperatorAction,
          completeOperatorAction,
          markStatus,
        },
      },
      {
        provide: ClassificationAuditRepository,
        useValue: { findByZohoMessageId },
      },
      { provide: ZohoMailClient, useValue: mail },
      { provide: ZohoDeskClient, useValue: desk },
      { provide: ThreadTicketMapRepository, useValue: threadMap },
    ],
  }).compile();

  return {
    executor: moduleRef.get(ApproveExecutor),
    findByMessageId,
    applyOperatorAction,
    completeOperatorAction,
    markStatus,
    findByZohoMessageId,
    mail,
    desk,
    threadMap,
  };
}

beforeAll(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

describe('ApproveExecutor — τα πεδία της κρίσης του LLM ως αφετηρία (D33)', () => {
  it('χωρίς σώμα αιτήματος παίρνει τα πάντα από την τελευταία κρίση του audit', async () => {
    const { executor, desk } = await harness();

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(desk.createTicket).toHaveBeenCalledWith(
      expect.objectContaining({
        departmentId: DEPARTMENT_ID,
        contactId: CONTACT_ID,
        subject: 'Το site δεν ανοίγει',
        priority: 'High',
      }),
    );
  });

  it('γράφει το ίδιο tag κατηγορίας με το act stage (D4)', async () => {
    const { executor, desk } = await harness();

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(desk.associateTags).toHaveBeenCalledWith(TICKET_ID, ['hosting']);
  });

  it('βάζει το contains-credentials όταν το είχε δει το μοντέλο (D6)', async () => {
    const { executor, desk } = await harness({
      audits: [
        audit({ parsedResult: parsedResult({ containsCredentials: true }) }),
      ],
    });

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(desk.associateTags).toHaveBeenCalledWith(TICKET_ID, [
      'hosting',
      'contains-credentials',
    ]);
  });

  it('περνά στο ticket το ζωντανά διαβασμένο σώμα, κανονικοποιημένο', async () => {
    const { executor, mail, desk } = await harness();

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(mail.getContent).toHaveBeenCalledWith(MESSAGE_ID, INBOX_FOLDER_ID);
    expect(desk.createTicket).toHaveBeenCalledWith(
      expect.objectContaining({
        description: expect.stringContaining(BODY_TEXT) as string,
      }),
    );
  });

  it('γράφει το thread_ticket_map με το αποθηκευμένο threadId', async () => {
    const { executor, threadMap } = await harness();

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(threadMap.upsert).toHaveBeenCalledWith({
      zohoThreadId: 'thread-9',
      deskTicketId: TICKET_ID,
      contactId: CONTACT_ID,
    });
  });

  it('τακτοποιεί το μήνυμα με την έκβαση των TICKETED, τελευταία', async () => {
    const { executor, mail } = await harness();

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(mail.moveToFolder).toHaveBeenCalledWith(
      MESSAGE_ID,
      TICKETED_FOLDER_ID,
    );
  });

  it('επιστρέφει TICKETED με decisionPath OPERATOR και το ίχνος σε μορφή wire', async () => {
    const { executor, markStatus } = await harness();

    const result = await executor.execute(MESSAGE_ID, settings(), {});

    expect(result).toMatchObject({
      zohoMessageId: MESSAGE_ID,
      status: 'TICKETED',
      decisionPath: 'OPERATOR',
    });
    expect(result?.action).toMatchObject({
      action: 'APPROVE',
      at: '2026-07-31T10:00:00.000Z',
      outcome: 'OK',
    });
    expect(markStatus).toHaveBeenCalledWith(
      MESSAGE_ID,
      expect.objectContaining({
        status: 'TICKETED',
        decisionPath: 'OPERATOR',
        deskTicketId: TICKET_ID,
      }),
    );
  });
});

describe('ApproveExecutor — οι διορθώσεις του χειριστή υπερισχύουν', () => {
  it('χρησιμοποιεί τα overrides αντί για την κρίση του μοντέλου', async () => {
    const { executor, desk } = await harness({
      audits: [
        audit({
          parsedResult: parsedResult({
            category: 'billing',
            department: 'hosting-team',
            priority: 'urgent',
          }),
        }),
      ],
    });

    await executor.execute(MESSAGE_ID, settings(), {
      category: 'hosting',
      departmentKey: 'hosting-team',
      priorityKey: 'urgent',
      subjectOverride: 'Το θέμα που έγραψε ο χειριστής',
    });

    expect(desk.createTicket).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'Το θέμα που έγραψε ο χειριστής' }),
    );
    expect(desk.associateTags).toHaveBeenCalledWith(TICKET_ID, ['hosting']);
  });

  it('γράφει στο ίχνος τα **τελικά** params, όχι μόνο ό,τι στάλθηκε', async () => {
    const { executor, applyOperatorAction } = await harness();

    await executor.execute(MESSAGE_ID, settings(), { category: 'billing' });

    const [input] = applyOperatorAction.mock.calls[0];
    expect(input).toMatchObject({
      zohoMessageId: MESSAGE_ID,
      from: 'NEEDS_REVIEW',
      to: 'TICKETED',
      action: 'APPROVE',
      params: {
        category: 'billing',
        departmentKey: 'hosting-team',
        priorityKey: 'urgent',
        subject: 'Το site δεν ανοίγει',
      },
    });
  });

  it('το ίχνος επιστρέφεται με τα params που όντως ίσχυσαν', async () => {
    const { executor } = await harness();

    const result = await executor.execute(MESSAGE_ID, settings(), {
      priorityKey: 'urgent',
    });

    expect(result?.action.params).toMatchObject({ priorityKey: 'urgent' });
  });

  it('το σώμα του email δεν γράφεται πουθενά — ούτε στο ίχνος (D23/D30)', async () => {
    const { executor, applyOperatorAction } = await harness();

    await executor.execute(MESSAGE_ID, settings(), {});

    const [input] = applyOperatorAction.mock.calls[0];
    expect(JSON.stringify(input.params)).not.toContain(BODY_TEXT);
  });
});

describe('ApproveExecutor — χωρίς κρίση LLM (D20/D31: ποτέ μαντεψιά)', () => {
  it('422 με τα πεδία που λείπουν όταν δεν υπάρχει καμία κρίση', async () => {
    const { executor, desk, applyOperatorAction } = await harness({
      audits: [],
    });

    await expect(
      executor.execute(MESSAGE_ID, settings(), {}),
    ).rejects.toMatchObject({
      reason: 'CLASSIFICATION_REQUIRED',
      missing: ['category', 'departmentKey', 'priorityKey'],
    });

    expect(desk.createTicket).not.toHaveBeenCalled();
    expect(applyOperatorAction).not.toHaveBeenCalled();
  });

  it('εγγραφή audit χωρίς parsedResult δεν μετράει ως κρίση', async () => {
    const { executor } = await harness({
      audits: [audit({ parsedResult: null })],
    });

    await expect(
      executor.execute(MESSAGE_ID, settings(), {}),
    ).rejects.toBeInstanceOf(ApproveBlockedError);
  });

  it('προχωρά όταν ο χειριστής συμπληρώνει ο ίδιος τα υποχρεωτικά', async () => {
    const { executor, desk } = await harness({ audits: [] });

    await executor.execute(MESSAGE_ID, settings(), {
      category: 'hosting',
      departmentKey: 'hosting-team',
      priorityKey: 'urgent',
    });

    expect(desk.createTicket).toHaveBeenCalledWith(
      expect.objectContaining({
        departmentId: DEPARTMENT_ID,
        priority: 'High',
        subject: 'Θέμα από header',
      }),
    );
  });

  it('χωρίς λίστα τμημάτων ισχύει το προεπιλεγμένο τμήμα (D3) και δεν ζητείται key', async () => {
    const { executor, desk } = await harness({ audits: [] });

    await executor.execute(MESSAGE_ID, settings({ zohoDeskDepartments: [] }), {
      category: 'hosting',
      priorityKey: 'urgent',
    });

    expect(desk.createTicket).toHaveBeenCalledWith(
      expect.objectContaining({ departmentId: 'dept-default' }),
    );
  });

  it('προτιμά την **τελευταία** κρίση όταν υπάρχουν πολλές', async () => {
    const { executor, desk } = await harness({
      audits: [
        audit({ parsedResult: parsedResult({ suggestedSubject: 'νεότερη' }) }),
        audit({
          parsedResult: parsedResult({ suggestedSubject: 'παλιότερη' }),
        }),
      ],
    });

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(desk.createTicket).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'νεότερη' }),
    );
  });
});

describe('ApproveExecutor — key εκτός λίστας απορρίπτεται τώρα (D20/D31)', () => {
  it('άγνωστο departmentKey → 422, καμία κλήση Desk', async () => {
    const { executor, desk, applyOperatorAction } = await harness();

    await expect(
      executor.execute(MESSAGE_ID, settings(), { departmentKey: 'άγνωστο' }),
    ).rejects.toMatchObject({ reason: 'UNKNOWN_DEPARTMENT' });

    expect(desk.createTicket).not.toHaveBeenCalled();
    expect(applyOperatorAction).not.toHaveBeenCalled();
  });

  it('άγνωστο priorityKey → 422, καμία κλήση Desk', async () => {
    const { executor, desk } = await harness();

    await expect(
      executor.execute(MESSAGE_ID, settings(), { priorityKey: 'άγνωστο' }),
    ).rejects.toMatchObject({ reason: 'UNKNOWN_PRIORITY' });

    expect(desk.createTicket).not.toHaveBeenCalled();
  });

  it('κρίση του μοντέλου με key που έπαψε να υπάρχει → 422, ποτέ fallback', async () => {
    const { executor, desk } = await harness({
      audits: [audit({ parsedResult: parsedResult({ department: 'παλιό' }) })],
    });

    await expect(
      executor.execute(MESSAGE_ID, settings(), {}),
    ).rejects.toMatchObject({ reason: 'UNKNOWN_DEPARTMENT' });

    expect(desk.createTicket).not.toHaveBeenCalled();
  });
});

describe('ApproveExecutor — η μετάβαση είναι το κλείδωμα (idempotency)', () => {
  it('επιστρέφει null και δεν αγγίζει το Desk όταν η μετάβαση δεν έγινε δεκτή', async () => {
    const { executor, desk, mail } = await harness({ transition: null });

    await expect(
      executor.execute(MESSAGE_ID, settings(), {}),
    ).resolves.toBeNull();

    expect(desk.createTicket).not.toHaveBeenCalled();
    expect(mail.getContent).not.toHaveBeenCalled();
  });

  it('μήνυμα που δεν υπάρχει δεν παράγει 422 για πεδία — απαντά «καμία μετάβαση»', async () => {
    const { executor, desk } = await harness({ current: null, audits: [] });

    await expect(
      executor.execute(MESSAGE_ID, settings(), {}),
    ).resolves.toBeNull();

    expect(desk.createTicket).not.toHaveBeenCalled();
  });

  it('μήνυμα που δεν είναι πια NEEDS_REVIEW δεν ξαναγράφει ticket', async () => {
    const { executor, desk } = await harness({
      current: message({ status: 'TICKETED', deskTicketId: TICKET_ID }),
    });

    await expect(
      executor.execute(MESSAGE_ID, settings(), {}),
    ).resolves.toBeNull();

    expect(desk.createTicket).not.toHaveBeenCalled();
  });
});

describe('ApproveExecutor — η ζωντανή ανάγνωση του Mail (D23, δεύτερη εξαίρεση)', () => {
  it('μήνυμα που δεν διαβάζεται πια → 502 και το status ξαναγίνεται NEEDS_REVIEW', async () => {
    const { executor, markStatus, completeOperatorAction, desk } =
      await harness({
        mail: { getContent: jest.fn().mockRejectedValue(new Error('404')) },
      });

    await expect(
      executor.execute(MESSAGE_ID, settings(), {}),
    ).rejects.toBeInstanceOf(ApproveUpstreamError);

    expect(desk.createTicket).not.toHaveBeenCalled();
    expect(markStatus).toHaveBeenCalledWith(
      MESSAGE_ID,
      expect.objectContaining({ status: 'NEEDS_REVIEW' }),
    );
    expect(completeOperatorAction).toHaveBeenCalledWith(
      MESSAGE_ID,
      0,
      'FAILED',
      'MAIL_UNAVAILABLE',
    );
  });

  it('ψάχνει το μήνυμα και στον φάκελο review όταν έχει ήδη τακτοποιηθεί εκεί', async () => {
    const getContent = jest
      .fn()
      .mockRejectedValueOnce(new Error('404'))
      .mockResolvedValue(BODY_HTML);
    const { executor, desk } = await harness({ mail: { getContent } });

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(getContent).toHaveBeenNthCalledWith(1, MESSAGE_ID, INBOX_FOLDER_ID);
    expect(getContent).toHaveBeenNthCalledWith(2, MESSAGE_ID, REVIEW_FOLDER_ID);
    expect(desk.createTicket).toHaveBeenCalled();
  });

  it('αποτυχία του Desk πριν το ticket αφήνει το μήνυμα NEEDS_REVIEW (D33)', async () => {
    const { executor, markStatus, completeOperatorAction } = await harness({
      desk: { createTicket: jest.fn().mockRejectedValue(new Error('500')) },
    });

    await expect(
      executor.execute(MESSAGE_ID, settings(), {}),
    ).rejects.toMatchObject({ reason: 'DESK_UNAVAILABLE' });

    expect(markStatus).toHaveBeenCalledWith(
      MESSAGE_ID,
      expect.objectContaining({ status: 'NEEDS_REVIEW' }),
    );
    expect(completeOperatorAction).toHaveBeenCalledWith(
      MESSAGE_ID,
      0,
      'FAILED',
      'DESK_UNAVAILABLE',
    );
  });
});

describe('ApproveExecutor — μετά το ticket τίποτα δεν το αναιρεί', () => {
  it('αποτυχία της έκβασης αφήνει το status TICKETED και γράφεται στο ίχνος', async () => {
    const { executor, completeOperatorAction, markStatus } = await harness({
      mail: { moveToFolder: jest.fn().mockRejectedValue(new Error('boom')) },
    });

    const result = await executor.execute(MESSAGE_ID, settings(), {});

    expect(result?.status).toBe('TICKETED');
    expect(markStatus).toHaveBeenCalledWith(
      MESSAGE_ID,
      expect.objectContaining({ status: 'TICKETED' }),
    );
    expect(completeOperatorAction).toHaveBeenCalledWith(
      MESSAGE_ID,
      0,
      'PARTIAL',
      'MOVE_FAILED',
    );
  });

  it('αποτυχία του thread_ticket_map δεν ακυρώνει το ticket', async () => {
    const { executor, completeOperatorAction } = await harness({
      threadMap: { upsert: jest.fn().mockRejectedValue(new Error('mongo')) },
    });

    const result = await executor.execute(MESSAGE_ID, settings(), {});

    expect(result?.status).toBe('TICKETED');
    expect(completeOperatorAction).toHaveBeenCalledWith(
      MESSAGE_ID,
      0,
      'PARTIAL',
      'THREAD_MAP_WRITE_FAILED',
    );
  });

  it('αποτυχία των tags δεν ακυρώνει το ticket', async () => {
    const { executor, completeOperatorAction } = await harness({
      desk: { associateTags: jest.fn().mockRejectedValue(new Error('422')) },
    });

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(completeOperatorAction).toHaveBeenCalledWith(
      MESSAGE_ID,
      0,
      'PARTIAL',
      'TAG_ASSOCIATE_FAILED',
    );
  });
});

describe('ApproveExecutor — συνημμένα με την πολιτική της pipeline', () => {
  it('ανεβάζει τα αρχεία του πρωτοτύπου και βάζει το has-attachment', async () => {
    const { executor, desk } = await harness({
      mail: {
        getOriginalMessage: jest
          .fn()
          .mockResolvedValue(
            rfc822WithFile('τιμολόγιο.pdf', 'application/pdf'),
          ),
      },
    });

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(desk.uploadAttachment).toHaveBeenCalledWith(
      TICKET_ID,
      expect.objectContaining({ contentType: 'application/pdf' }),
    );
    expect(desk.associateTags).toHaveBeenCalledWith(TICKET_ID, [
      'hosting',
      'has-attachment',
    ]);
  });

  it('αρχείο εκτός λευκής λίστας δεν ανεβαίνει και αναφέρεται στο ticket', async () => {
    const { executor, desk } = await harness({
      mail: {
        getOriginalMessage: jest
          .fn()
          .mockResolvedValue(rfc822WithFile('κακό.zip', 'application/zip')),
      },
    });

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(desk.uploadAttachment).not.toHaveBeenCalled();
    expect(desk.createTicket).toHaveBeenCalledWith(
      expect.objectContaining({
        description: expect.stringContaining(
          'Δεν μεταφέρθηκαν: κακό.zip',
        ) as string,
      }),
    );
  });

  it('αποτυχία ανάκτησης συνημμένων δεν ακυρώνει το ticket', async () => {
    const { executor, desk } = await harness({
      mail: {
        getOriginalMessage: jest.fn().mockRejectedValue(new Error('boom')),
      },
    });

    const result = await executor.execute(MESSAGE_ID, settings(), {});

    expect(desk.createTicket).toHaveBeenCalled();
    expect(result?.status).toBe('TICKETED');
  });
});

describe('ApproveExecutor — η επαφή', () => {
  it('δημιουργεί επαφή όταν δεν υπάρχει, με το local part ως επώνυμο', async () => {
    const { executor, desk } = await harness({
      desk: { findContactByEmail: jest.fn().mockResolvedValue(null) },
    });

    await executor.execute(MESSAGE_ID, settings(), {});

    expect(desk.createContact).toHaveBeenCalledWith({
      email: 'pelatis@example.com',
      lastName: 'pelatis',
    });
    expect(desk.createTicket).toHaveBeenCalledWith(
      expect.objectContaining({ contactId: 'contact-new' }),
    );
  });
});
