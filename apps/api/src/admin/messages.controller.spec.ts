import {
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { AppConfigService } from '../config/app-config.service';
import { ClassificationAuditRepository } from '../persistence/repositories/classification-audit.repository';
import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';
import type { ClassificationAudit } from '../persistence/schemas/classification-audit.schema';
import type { ProcessedMessage } from '../persistence/schemas/processed-message.schema';
import { BearerGuard } from './bearer.guard';
import {
  MessagesController,
  parseMessageListQuery,
  parseStatsQuery,
} from './messages.controller';
import { StatsService } from './stats.service';

function buildMessage(
  overrides: Partial<ProcessedMessage> = {},
): ProcessedMessage {
  return {
    zohoMessageId: 'msg-1',
    zohoThreadId: 'thread-1',
    folderId: 'folder-1',
    fromAddress: 'pelatis@example.com',
    subject: 'Θέμα',
    receivedTime: new Date('2026-07-20T10:00:00.000Z'),
    status: 'TICKETED',
    decisionPath: 'LLM',
    decision: null,
    deskTicketId: 'TCK-1',
    attempts: 1,
    lastError: null,
    shadowMode: false,
    createdAt: new Date('2026-07-20T10:00:01.000Z'),
    updatedAt: new Date('2026-07-20T10:00:02.000Z'),
    ...overrides,
  };
}

/**
 * Το user message όπως φεύγει στο μοντέλο (T72): αποστολέας, λογοκριμένο θέμα,
 * λογοκριμένο σώμα, οριοθέτες με nonce.
 */
const SENT_PROMPT = [
  'Ταξινόμησε το παρακάτω εισερχόμενο email.',
  '',
  '<email_content nonce="a1b2c3d4">',
  'Αποστολέας: pelatis@example.com',
  'Θέμα: Πρόβλημα με το [SECRET_1]',
  '',
  'κείμενο χωρίς ευαίσθητα',
  '</email_content nonce="a1b2c3d4">',
].join('\n');

function buildAudit(
  overrides: Partial<ClassificationAudit> = {},
): ClassificationAudit {
  return {
    zohoMessageId: 'msg-1',
    redactedInput: 'κείμενο χωρίς ευαίσθητα',
    sentPrompt: SENT_PROMPT,
    rawResponse: '{}',
    parsedResult: { category: 'hosting' },
    model: 'vendor/model-x',
    inputTokens: 10,
    outputTokens: 5,
    latencyMs: 120,
    promptVersion: 'v2',
    settingsVersion: 3,
    createdAt: new Date('2026-07-20T10:00:03.000Z'),
    ...overrides,
  };
}

const FULL_DECISION = {
  isSupportRequest: true,
  confidence: 0.91,
  reasoning: 'μακροσκελής αιτιολόγηση του μοντέλου',
  category: 'hosting' as const,
  priority: 'Normal' as const,
  suggestedSubject: 'Πρόβλημα φιλοξενίας',
  summary: 'σύνοψη',
  containsCredentials: false,
  department: 'support',
  departmentConfidence: 0.8,
};

describe('parseMessageListQuery (T42)', () => {
  it('χωρίς παραμέτρους δίνει πρώτη σελίδα με 25 εγγραφές και κανένα φίλτρο', () => {
    expect(parseMessageListQuery({})).toEqual({ page: 1, pageSize: 25 });
  });

  it('δέχεται τα φίλτρα και τα μετατρέπει σε τιμές του domain', () => {
    expect(
      parseMessageListQuery({
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
        q: 'τιμολόγιο',
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T00:00:00.000Z',
        page: '3',
        pageSize: '50',
      }),
    ).toEqual({
      status: 'NEEDS_REVIEW',
      decisionPath: 'LLM',
      q: 'τιμολόγιο',
      from: new Date('2026-07-01T00:00:00.000Z'),
      to: new Date('2026-07-31T00:00:00.000Z'),
      page: 3,
      pageSize: 50,
    });
  });

  it('απορρίπτει με 422 άγνωστο status αντί να το αγνοήσει σιωπηλά', () => {
    expect(() => parseMessageListQuery({ status: 'ΑΓΝΩΣΤΟ' })).toThrow(
      UnprocessableEntityException,
    );
  });

  it('γράφει στο 422 ποια παράμετρος φταίει, στα ελληνικά', () => {
    try {
      parseMessageListQuery({ status: 'ΑΓΝΩΣΤΟ' });
      throw new Error('έπρεπε να είχε πεταχτεί 422');
    } catch (error) {
      const body = (error as UnprocessableEntityException).getResponse() as {
        statusCode: number;
        message: string;
        errors: { param: string; message: string }[];
      };
      expect(body.statusCode).toBe(422);
      expect(body.errors[0].param).toBe('status');
      expect(body.message).toMatch(/[α-ωΑ-Ω]/);
    }
  });

  it('απορρίπτει με 422 άγνωστο decisionPath', () => {
    expect(() => parseMessageListQuery({ decisionPath: 'MAGIC' })).toThrow(
      UnprocessableEntityException,
    );
  });

  it('απορρίπτει με 422 pageSize πάνω από το όριο των 100', () => {
    expect(() => parseMessageListQuery({ pageSize: '101' })).toThrow(
      UnprocessableEntityException,
    );
    expect(parseMessageListQuery({ pageSize: '100' }).pageSize).toBe(100);
  });

  it('απορρίπτει με 422 μη θετικούς ή μη ακέραιους page/pageSize', () => {
    expect(() => parseMessageListQuery({ page: '0' })).toThrow(
      UnprocessableEntityException,
    );
    expect(() => parseMessageListQuery({ page: 'δύο' })).toThrow(
      UnprocessableEntityException,
    );
    expect(() => parseMessageListQuery({ pageSize: '2.5' })).toThrow(
      UnprocessableEntityException,
    );
  });

  it('απορρίπτει με 422 ημερομηνία που δεν είναι έγκυρη ISO', () => {
    expect(() => parseMessageListQuery({ from: 'χθες' })).toThrow(
      UnprocessableEntityException,
    );
  });

  it('απορρίπτει με 422 εύρος όπου το from είναι μετά το to', () => {
    expect(() =>
      parseMessageListQuery({
        from: '2026-07-31T00:00:00.000Z',
        to: '2026-07-01T00:00:00.000Z',
      }),
    ).toThrow(UnprocessableEntityException);
  });

  it('αναφέρει μαζί όλα τα άκυρα φίλτρα, όχι μόνο το πρώτο', () => {
    try {
      parseMessageListQuery({ status: 'ΑΓΝΩΣΤΟ', decisionPath: 'MAGIC' });
      throw new Error('έπρεπε να είχε πεταχτεί 422');
    } catch (error) {
      const body = (error as UnprocessableEntityException).getResponse() as {
        errors: { param: string }[];
      };
      expect(body.errors.map((e) => e.param)).toEqual([
        'status',
        'decisionPath',
      ]);
    }
  });

  it('αγνοεί κενό q — δεν είναι φίλτρο, είναι απουσία φίλτρου', () => {
    expect(parseMessageListQuery({ q: '   ' })).toEqual({
      page: 1,
      pageSize: 25,
    });
  });

  /** D37/T99 — το φίλτρο δουλεύει και για SKIP και για NEEDS_REVIEW reasons. */
  it('δέχεται reason SKIP και το μετατρέπει σε φίλτρο', () => {
    expect(parseMessageListQuery({ reason: 'AUTO_SUBMITTED' })).toEqual({
      reason: 'AUTO_SUBMITTED',
      page: 1,
      pageSize: 25,
    });
  });

  it('δέχεται reason NEEDS_REVIEW το ίδιο — δεν είναι μόνο για SKIP', () => {
    expect(parseMessageListQuery({ reason: 'LOW_CONFIDENCE' })).toEqual({
      reason: 'LOW_CONFIDENCE',
      page: 1,
      pageSize: 25,
    });
  });

  it('απορρίπτει με 422 άγνωστο reason αντί να το αγνοήσει σιωπηλά', () => {
    expect(() => parseMessageListQuery({ reason: 'ΑΓΝΩΣΤΟ' })).toThrow(
      UnprocessableEntityException,
    );
  });
});

describe('parseStatsQuery (T42)', () => {
  it('χωρίς hours κοιτά το τελευταίο 24ωρο', () => {
    expect(parseStatsQuery({})).toEqual({ hours: 24 });
  });

  it('δέχεται hours ως αριθμό στο όριο των 720', () => {
    expect(parseStatsQuery({ hours: '720' })).toEqual({ hours: 720 });
  });

  it('απορρίπτει με 422 hours πάνω από το όριο', () => {
    expect(() => parseStatsQuery({ hours: '721' })).toThrow(
      UnprocessableEntityException,
    );
  });

  it('απορρίπτει με 422 hours που δεν είναι θετικός ακέραιος', () => {
    expect(() => parseStatsQuery({ hours: '0' })).toThrow(
      UnprocessableEntityException,
    );
    expect(() => parseStatsQuery({ hours: 'πολλές' })).toThrow(
      UnprocessableEntityException,
    );
  });
});

describe('MessagesController (T42)', () => {
  let controller: MessagesController;
  let list: jest.Mock;
  let findByMessageId: jest.Mock;
  let findByZohoMessageId: jest.Mock;
  let generate: jest.Mock;

  beforeEach(async () => {
    list = jest.fn().mockResolvedValue({ items: [], total: 0 });
    findByMessageId = jest.fn().mockResolvedValue(null);
    findByZohoMessageId = jest.fn().mockResolvedValue([]);
    generate = jest.fn().mockResolvedValue({
      total: 0,
      byStatus: {},
      byDecisionPath: {},
      shadow: 0,
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [MessagesController],
      providers: [
        BearerGuard,
        { provide: AppConfigService, useValue: { adminBearerToken: 'token' } },
        {
          provide: ProcessedMessageRepository,
          useValue: { list, findByMessageId },
        },
        {
          provide: ClassificationAuditRepository,
          useValue: { findByZohoMessageId },
        },
        { provide: StatsService, useValue: { generate } },
      ],
    }).compile();

    controller = moduleRef.get(MessagesController);
  });

  describe('GET /admin/messages', () => {
    it('περνά τα φίλτρα του query στο repository', async () => {
      await controller.list({ status: 'FAILED', page: '2', pageSize: '10' });

      expect(list).toHaveBeenCalledWith({
        status: 'FAILED',
        page: 2,
        pageSize: 10,
      });
    });

    it('περνά το reason στο repository (D37/T99)', async () => {
      await controller.list({ reason: 'AUTO_SUBMITTED' });

      expect(list).toHaveBeenCalledWith({
        reason: 'AUTO_SUBMITTED',
        page: 1,
        pageSize: 25,
      });
    });

    it('επιστρέφει items, total, page και pageSize', async () => {
      list.mockResolvedValue({ items: [buildMessage()], total: 42 });

      const view = await controller.list({ page: '2', pageSize: '10' });

      expect(view.total).toBe(42);
      expect(view.page).toBe(2);
      expect(view.pageSize).toBe(10);
      expect(view.items).toHaveLength(1);
    });

    it('δίνει τις ημερομηνίες ως ISO strings, όχι ως Date', async () => {
      list.mockResolvedValue({ items: [buildMessage()], total: 1 });

      const [item] = (await controller.list({})).items;

      expect(item.receivedTime).toBe('2026-07-20T10:00:00.000Z');
      expect(item.createdAt).toBe('2026-07-20T10:00:01.000Z');
      expect(item.updatedAt).toBe('2026-07-20T10:00:02.000Z');
    });

    /**
     * Η λίστα είναι ελαφριά (T42): 100 γραμμές δεν κουβαλούν 100
     * αιτιολογήσεις του μοντέλου — αυτές είναι δουλειά της λεπτομέρειας.
     */
    it('κρατά από την απόφαση μόνο category, department και confidence', async () => {
      list.mockResolvedValue({
        items: [buildMessage({ decision: FULL_DECISION })],
        total: 1,
      });

      const [item] = (await controller.list({})).items;

      expect(item.decision).toEqual({
        category: 'hosting',
        department: 'support',
        confidence: 0.91,
      });
    });

    it('δίνει decision null όταν το μήνυμα δεν έχει κριθεί ακόμη', async () => {
      list.mockResolvedValue({
        items: [buildMessage({ decision: null, decisionPath: null })],
        total: 1,
      });

      const [item] = (await controller.list({})).items;

      expect(item.decision).toBeNull();
      expect(item.decisionPath).toBeNull();
    });

    it('εκθέτει το skippedRuleKey του κανόνα τακτοποίησης, null όταν λείπει', async () => {
      list.mockResolvedValue({
        items: [
          buildMessage({ status: 'SKIPPED', skippedRuleKey: 'promotional' }),
          buildMessage({ zohoMessageId: 'msg-2' }),
        ],
        total: 2,
      });

      const { items } = await controller.list({});

      expect(items[0].skippedRuleKey).toBe('promotional');
      expect(items[1].skippedRuleKey).toBeNull();
    });

    /**
     * D37 — ο λόγος της απόφασης φεύγει και στο wire. Τα ιστορικά documents
     * (πριν το D37) δεν έχουν τα πεδία και **κανένα backfill** δεν πρόκειται
     * να τα γεμίσει: απαντούν `null` — «άγνωστος λόγος» — ποτέ `undefined`.
     */
    it('εκθέτει decisionReason και decisionDetail, null όταν λείπουν', async () => {
      list.mockResolvedValue({
        items: [
          buildMessage({
            status: 'SKIPPED',
            decisionReason: 'AUTO_SUBMITTED',
            decisionDetail: 'precedence',
          }),
          buildMessage({ zohoMessageId: 'msg-2' }),
        ],
        total: 2,
      });

      const { items } = await controller.list({});

      expect(items[0].decisionReason).toBe('AUTO_SUBMITTED');
      expect(items[0].decisionDetail).toBe('precedence');
      expect(items[1].decisionReason).toBeNull();
      expect(items[1].decisionDetail).toBeNull();
      expect(Object.keys(items[1])).toContain('decisionReason');
      expect(Object.keys(items[1])).toContain('decisionDetail');
    });

    /**
     * D29 — τα ιστορικά documents δεν έχουν το πεδίο και δεν πρόκειται να
     * αποκτήσουν (κανένα migration): όλα έτρεξαν με ενεργές εγγραφές, οπότε η
     * απουσία απαντιέται `true`. Ίδιο μοτίβο με το `skippedRuleKey ?? null`.
     */
    it('εκθέτει το deskWritesEnabled, true όταν το document δεν το έχει', async () => {
      list.mockResolvedValue({
        items: [
          buildMessage({ deskWritesEnabled: false, deskTicketId: null }),
          buildMessage({ zohoMessageId: 'msg-2' }),
        ],
        total: 2,
      });

      const { items } = await controller.list({});

      expect(items[0].deskWritesEnabled).toBe(false);
      expect(items[1].deskWritesEnabled).toBe(true);
    });

    it('δεν εκθέτει στη λίστα το lastError ούτε άγνωστα πεδία της βάσης', async () => {
      list.mockResolvedValue({
        items: [
          {
            ...buildMessage({ lastError: 'κάτι έσπασε' }),
            μυστικό: 'δεν πρέπει να φανεί',
          },
        ],
        total: 1,
      });

      const [item] = (await controller.list({})).items;

      expect(Object.keys(item)).not.toContain('lastError');
      expect(Object.keys(item)).not.toContain('μυστικό');
    });

    it('επιστρέφει κενή αλλά έγκυρη απάντηση όταν δεν ταιριάζει τίποτα', async () => {
      const view = await controller.list({});

      expect(view).toEqual({ items: [], total: 0, page: 1, pageSize: 25 });
    });
  });

  describe('GET /admin/messages/:zohoMessageId', () => {
    it('επιστρέφει το πλήρες decision μαζί με το lastError', async () => {
      findByMessageId.mockResolvedValue(
        buildMessage({
          decision: FULL_DECISION,
          lastError: 'προηγούμενο λάθος',
        }),
      );

      const detail = await controller.detail('msg-1');

      expect(detail.decision).toEqual(FULL_DECISION);
      expect(detail.lastError).toBe('προηγούμενο λάθος');
    });

    it('επιστρέφει τις εγγραφές audit του μηνύματος με ISO createdAt', async () => {
      findByMessageId.mockResolvedValue(buildMessage());
      findByZohoMessageId.mockResolvedValue([buildAudit()]);

      const detail = await controller.detail('msg-1');

      expect(findByZohoMessageId).toHaveBeenCalledWith('msg-1');
      expect(detail.audits).toHaveLength(1);
      expect(detail.audits[0].promptVersion).toBe('v2');
      expect(detail.audits[0].createdAt).toBe('2026-07-20T10:00:03.000Z');
    });

    it('μεταφέρει το sentPrompt αυτούσιο, χωρίς περικοπή ή καθάρισμα (T72)', async () => {
      findByMessageId.mockResolvedValue(buildMessage());
      findByZohoMessageId.mockResolvedValue([buildAudit()]);

      const detail = await controller.detail('msg-1');

      expect(detail.audits[0].sentPrompt).toBe(SENT_PROMPT);
    });

    /**
     * Οι εγγραφές πριν το T72 δεν έχουν καθόλου το πεδίο — καμία migration. Δεν
     * επιτρέπεται ούτε να ρίξουν το endpoint ούτε να βγάλουν `undefined` στο
     * wire.
     */
    it('δίνει κενό sentPrompt για εγγραφή που γράφτηκε πριν υπάρξει το πεδίο', async () => {
      findByMessageId.mockResolvedValue(buildMessage());
      const legacy = buildAudit();
      delete (legacy as { sentPrompt?: string }).sentPrompt;
      findByZohoMessageId.mockResolvedValue([legacy]);

      const detail = await controller.detail('msg-1');

      expect(detail.audits[0].sentPrompt).toBe('');
    });

    it('επιστρέφει κενή λίστα audits όταν δεν υπάρχει καμία εγγραφή', async () => {
      findByMessageId.mockResolvedValue(buildMessage());

      await expect(controller.detail('msg-1')).resolves.toMatchObject({
        audits: [],
      });
    });

    /**
     * D33 — το ίχνος ενεργειών χειριστή ζει **μόνο** στη λεπτομέρεια: η λίστα
     * δεν το χρειάζεται, και μια σελίδα 100 μηνυμάτων δεν έχει λόγο να κουβαλά
     * 100 ιστορικά. Οι ημερομηνίες φεύγουν ως ISO, όπως κάθε άλλη.
     */
    it('επιστρέφει το ίχνος ενεργειών χειριστή με ISO ημερομηνίες (D33)', async () => {
      findByMessageId.mockResolvedValue(
        buildMessage({
          operatorActions: [
            {
              action: 'APPROVE',
              at: new Date('2026-07-31T10:00:00.000Z'),
              params: { category: 'hosting' },
              outcome: 'OK',
            },
          ],
        }),
      );

      const detail = await controller.detail('msg-1');

      expect(detail.operatorActions).toEqual([
        {
          action: 'APPROVE',
          at: '2026-07-31T10:00:00.000Z',
          params: { category: 'hosting' },
          outcome: 'OK',
        },
      ]);
    });

    it('δίνει κενό ίχνος για μήνυμα που δεν δέχτηκε ποτέ ενέργεια', async () => {
      findByMessageId.mockResolvedValue(buildMessage());

      await expect(controller.detail('msg-1')).resolves.toMatchObject({
        operatorActions: [],
      });
    });

    it('η λίστα **δεν** κουβαλά το ίχνος', async () => {
      list.mockResolvedValue({
        items: [
          buildMessage({
            operatorActions: [
              {
                action: 'DISMISS',
                at: new Date('2026-07-31T10:00:00.000Z'),
                outcome: 'OK',
              },
            ],
          }),
        ],
        total: 1,
      });

      const [item] = (await controller.list({})).items;

      expect(Object.keys(item)).not.toContain('operatorActions');
    });

    it('πετά 404 όταν το μήνυμα δεν υπάρχει', async () => {
      await expect(controller.detail('δεν-υπάρχει')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('δεν ζητά audit για μήνυμα που δεν υπάρχει', async () => {
      await expect(controller.detail('δεν-υπάρχει')).rejects.toThrow();

      expect(findByZohoMessageId).not.toHaveBeenCalled();
    });
  });

  describe('GET /admin/stats', () => {
    it('περνά τις ώρες του query στον StatsService', async () => {
      await controller.stats({ hours: '72' });

      expect(generate).toHaveBeenCalledWith(72);
    });

    it('χωρίς hours ζητά το τελευταίο 24ωρο', async () => {
      await controller.stats({});

      expect(generate).toHaveBeenCalledWith(24);
    });
  });
});
