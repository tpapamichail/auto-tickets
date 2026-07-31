import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import type { LlmClassifierSettings } from './classifier.service';
import type { SettingsSnapshot } from '../../config/settings.types';
import { MetricsService } from '../../metrics/metrics.service';
import {
  AuditRecord,
  ClassificationAuditRepository,
} from '../../persistence/repositories/classification-audit.repository';
import {
  DECISION_KINDS,
  Decision,
  PipelineContext,
} from '../../processing/pipeline.types';
import type {
  DepartmentMapping,
  PriorityMapping,
  SkippedRule,
} from '../../config/settings.schema';
import { Classification } from './classification.schema';
import { LlmClassifierService } from './classifier.service';
import { CompletionResult, OpenRouterClient } from './openrouter.client';
import { PROMPT_VERSION, closeDelimiter, openDelimiter } from './prompt';

const SUPPORT_THRESHOLD = 0.75;
const NOT_SUPPORT_THRESHOLD = 0.85;
const DEPARTMENT_THRESHOLD = 0.7;
const SKIPPED_RULE_THRESHOLD = 0.7;
const BREAKER_FAILURES = 5;
const COOLDOWN_MS = 600_000;
const MODEL = 'vendor/model-x';

/** Η διαμόρφωση «καμία ρύθμιση τμημάτων» — ό,τι ίσχυε πριν το T38. */
const NO_DEPARTMENTS: DepartmentMapping[] = [];

/** Η διαμόρφωση «κανένας κανόνας τακτοποίησης» — ό,τι ίσχυε πριν το T64. */
const NO_SKIPPED_RULES: SkippedRule[] = [];

/** Η διαμόρφωση «καμία ρύθμιση προτεραιοτήτων» — το picklist του D13. */
const NO_PRIORITIES: PriorityMapping[] = [];

/** Κείμενο που **δεν** επιτρέπεται ποτέ να φύγει προς το LLM. */
const RAW_BODY = 'Ο κωδικός μου είναι hunter2 και η κάρτα 4111111111111111';
const REDACTED_BODY = 'Ο κωδικός μου είναι [SECRET_1] και η κάρτα [CARD_1]';

/**
 * Το θέμα είναι header και είναι **εξίσου** απαγορευμένο: το `summary.subject`
 * μένει αυτούσιο, στο prompt φεύγει μόνο το `redactedSubject` (T59).
 */
const RAW_SUBJECT = 'Re: κωδικός cPanel: hunter2';
const REDACTED_SUBJECT = 'Re: κωδικός cPanel: [SECRET_1]';

const VALID_CLASSIFICATION: Classification = {
  isSupportRequest: true,
  confidence: 0.9,
  reasoning: 'Ο πελάτης αναφέρει πρόβλημα πρόσβασης.',
  category: 'hosting',
  priority: 'Normal',
  suggestedSubject: 'Πρόβλημα πρόσβασης στο hosting',
  summary: 'Ο πελάτης δεν μπορεί να μπει στο cPanel.',
  containsCredentials: false,
};

function classificationJson(overrides: Partial<Classification> = {}): string {
  return JSON.stringify({ ...VALID_CLASSIFICATION, ...overrides });
}

function completion(raw: string): CompletionResult {
  return {
    raw,
    model: MODEL,
    usage: { promptTokens: 120, completionTokens: 30, totalTokens: 150 },
    latencyMs: 42,
  };
}

/** Το version που «βλέπει» ο classifier όταν το context δεν λέει αλλιώς. */
const SETTINGS_VERSION = 3;

function context(overrides: Partial<PipelineContext> = {}): PipelineContext {
  return {
    zohoMessageId: 'msg-1',
    summary: {
      messageId: 'msg-1',
      folderId: 'folder-1',
      fromAddress: 'pelatis@example.com',
      subject: RAW_SUBJECT,
      receivedTime: new Date('2026-01-01T10:00:00.000Z'),
    },
    threadId: 'thr-1',
    bodyText: RAW_BODY,
    redactedText: REDACTED_BODY,
    redactedSubject: REDACTED_SUBJECT,
    settings: { version: SETTINGS_VERSION } as unknown as SettingsSnapshot,
    ...overrides,
  };
}

type ConfigOverrides = Record<string, unknown>;

/**
 * Τα overrides περνούν ως **descriptors**: ένα σκέτο spread θα καλούσε τους
 * getters εδώ, οπότε το σενάριο «η ρύθμιση δεν διαβάζεται» θα έσκαγε στο
 * στήσιμο του test αντί μέσα στο service που δοκιμάζουμε.
 */
function settingsStub(overrides: ConfigOverrides = {}): LlmClassifierSettings {
  const base = {
    llmSupportConfidenceThreshold: SUPPORT_THRESHOLD,
    llmNotSupportConfidenceThreshold: NOT_SUPPORT_THRESHOLD,
    llmDepartmentConfidenceThreshold: DEPARTMENT_THRESHOLD,
    llmCircuitBreakerFailures: BREAKER_FAILURES,
    llmCircuitBreakerCooldownMs: COOLDOWN_MS,
    llmSkippedRuleConfidenceThreshold: SKIPPED_RULE_THRESHOLD,
    // Προεπιλογή στα tests: καμία ρύθμιση τμημάτων, δηλαδή η συμπεριφορά που
    // ίσχυε πριν το T38. Τα σενάρια τμημάτων την περνούν ρητά.
    zohoDeskDepartments: NO_DEPARTMENTS,
    // Το ίδιο για τους κανόνες τακτοποίησης (T64): προεπιλογή «όπως πριν».
    zohoMailSkippedRules: NO_SKIPPED_RULES,
    // Και για τα σκαλιά προτεραιότητας (T77): κενή λίστα σημαίνει το picklist
    // του D13, δηλαδή η συμπεριφορά που ίσχυε πριν.
    zohoDeskPriorities: NO_PRIORITIES,
  };

  Object.defineProperties(base, Object.getOwnPropertyDescriptors(overrides));

  return base;
}

/**
 * Ο classifier δέχεται πλέον τις ρυθμίσεις ως **παράμετρος** (D17 — ένα
 * snapshot ανά job). Το harness εκθέτει wrapper με την παλιά υπογραφή, ώστε
 * τα tests να μιλούν για ταξινόμηση και όχι για υπογραφές.
 */
interface ClassifierFacade {
  classify: (ctx: PipelineContext) => Promise<Decision>;
}

interface Harness {
  service: ClassifierFacade;
  complete: jest.Mock<Promise<CompletionResult>, [unknown]>;
  append: jest.Mock<Promise<void>, [AuditRecord]>;
  recordLlm: jest.Mock<void, [string, number, number, number]>;
}

/**
 * Νέο instance ανά test. Ο circuit breaker είναι stateful και ζει μέσα στο
 * service — χωρίς φρέσκο module η κατάστασή του θα διέρρεε από test σε test
 * και η σειρά εκτέλεσης θα καθόριζε το αποτέλεσμα.
 */
async function createHarness(config: ConfigOverrides = {}): Promise<Harness> {
  const complete = jest.fn<Promise<CompletionResult>, [unknown]>();
  const append = jest
    .fn<Promise<void>, [AuditRecord]>()
    .mockResolvedValue(undefined);

  const recordLlm = jest.fn<void, [string, number, number, number]>();

  const moduleRef = await Test.createTestingModule({
    providers: [
      LlmClassifierService,
      { provide: OpenRouterClient, useValue: { complete } },
      { provide: ClassificationAuditRepository, useValue: { append } },
      { provide: MetricsService, useValue: { recordLlm } },
    ],
  }).compile();

  const service = moduleRef.get(LlmClassifierService);
  const settings = settingsStub(config);

  return {
    service: { classify: (ctx) => service.classify(ctx, settings) },
    complete,
    append,
    recordLlm,
  };
}

/**
 * Το `user` που πήρε **πράγματι** το `client.complete`. Το audit οφείλει να
 * κρατά αυτό ακριβώς — ένα δεύτερο `buildClassificationPrompt` θα παρήγαγε
 * άλλον nonce και το ιστορικό θα έδειχνε κείμενο που δεν στάλθηκε ποτέ.
 */
function userMessageOf(complete: Harness['complete']): string {
  return (complete.mock.calls[0][0] as { user: string }).user;
}

/** Ο nonce του μπλοκ δεδομένων, όπως εμφανίζεται μέσα στο ίδιο το κείμενο. */
function nonceOf(text: string): string {
  const match = /nonce="([0-9a-f]+)"/.exec(text);
  return match === null ? '' : match[1];
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('LlmClassifierService — κατώφλια', () => {
  it('βγάζει CREATE_TICKET όταν είναι αίτημα υποστήριξης με confidence πάνω από το κατώφλι', async () => {
    const { service, complete } = await createHarness();
    complete.mockResolvedValue(
      completion(
        classificationJson({
          isSupportRequest: true,
          confidence: SUPPORT_THRESHOLD,
        }),
      ),
    );

    const decision = await service.classify(context());

    expect(decision).toEqual({
      kind: 'CREATE_TICKET',
      classification: {
        ...VALID_CLASSIFICATION,
        confidence: SUPPORT_THRESHOLD,
      },
    });
  });

  it('βγάζει NEEDS_REVIEW / LOW_CONFIDENCE όταν είναι αίτημα υποστήριξης με χαμηλό confidence', async () => {
    const { service, complete } = await createHarness();
    complete.mockResolvedValue(
      completion(
        classificationJson({ isSupportRequest: true, confidence: 0.74 }),
      ),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });
  });

  it('βγάζει SKIP / NOT_SUPPORT_REQUEST όταν δεν είναι αίτημα υποστήριξης με υψηλό confidence', async () => {
    const { service, complete } = await createHarness();
    complete.mockResolvedValue(
      completion(
        classificationJson({
          isSupportRequest: false,
          confidence: NOT_SUPPORT_THRESHOLD,
        }),
      ),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'SKIP',
      reason: 'NOT_SUPPORT_REQUEST',
    });
  });

  it('βγάζει NEEDS_REVIEW / LOW_CONFIDENCE όταν δεν είναι αίτημα υποστήριξης αλλά το confidence είναι χαμηλό', async () => {
    const { service, complete } = await createHarness();
    complete.mockResolvedValue(
      completion(
        classificationJson({ isSupportRequest: false, confidence: 0.84 }),
      ),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });
  });

  it('διαβάζει τα κατώφλια από το config και όχι από σταθερές', async () => {
    const { service, complete } = await createHarness({
      llmSupportConfidenceThreshold: 0.2,
    });
    complete.mockResolvedValue(
      completion(
        classificationJson({ isSupportRequest: true, confidence: 0.3 }),
      ),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({ kind: 'CREATE_TICKET' });
  });
});

describe('LlmClassifierService — επιλογή τμήματος (D20)', () => {
  /** Δύο τμήματα, όπως θα τα όριζε ο διαχειριστής (T37). */
  const DEPARTMENTS: DepartmentMapping[] = [
    {
      key: 'sales',
      label: 'Πωλήσεις',
      description: 'νέες παραγγελίες και προσφορές',
      zohoDepartmentId: '1320663000001412044',
    },
    {
      key: 'technical',
      label: 'Τεχνικό',
      description: 'βλάβες και ρυθμίσεις server',
      zohoDepartmentId: '1320663000000006907',
    },
  ];

  /** Ταξινόμηση της διαμόρφωσης «με τμήματα» — το schema τα απαιτεί και τα δύο. */
  function routedJson(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      ...VALID_CLASSIFICATION,
      department: 'technical',
      departmentConfidence: 0.9,
      ...overrides,
    });
  }

  function routedHarness(config: ConfigOverrides = {}): Promise<Harness> {
    return createHarness({ zohoDeskDepartments: DEPARTMENTS, ...config });
  }

  it('βγάζει CREATE_TICKET όταν το departmentConfidence είναι πάνω από το κατώφλι', async () => {
    const { service, complete } = await routedHarness();
    complete.mockResolvedValue(
      completion(routedJson({ departmentConfidence: DEPARTMENT_THRESHOLD })),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({ kind: 'CREATE_TICKET' });
  });

  it('βγάζει NEEDS_REVIEW / LOW_DEPARTMENT_CONFIDENCE όταν το departmentConfidence είναι χαμηλό', async () => {
    const { service, complete } = await routedHarness();
    complete.mockResolvedValue(
      completion(routedJson({ departmentConfidence: 0.69 })),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_DEPARTMENT_CONFIDENCE',
    });
  });

  it('γράφει στο detail τη βεβαιότητα και το key, ποτέ περιεχόμενο email', async () => {
    const { service, complete } = await routedHarness();
    complete.mockResolvedValue(
      completion(
        routedJson({ departmentConfidence: 0.4, department: 'sales' }),
      ),
    );

    const decision = await service.classify(context());
    const detail = (decision as { detail?: string }).detail ?? '';

    expect(detail).toContain('0.4');
    expect(detail).toContain('sales');
    expect(detail).not.toContain('hunter2');
    expect(detail).not.toContain('cPanel');
  });

  it('διαβάζει το κατώφλι τμήματος από τις ρυθμίσεις και όχι από σταθερά', async () => {
    const { service, complete } = await routedHarness({
      llmDepartmentConfidenceThreshold: 0.2,
    });
    complete.mockResolvedValue(
      completion(routedJson({ departmentConfidence: 0.3 })),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({ kind: 'CREATE_TICKET' });
  });

  it('βγάζει NEEDS_REVIEW όταν το κατώφλι τμήματος λείπει — ποτέ σιωπηλή διέλευση', async () => {
    const { service, complete } = await routedHarness({
      llmDepartmentConfidenceThreshold: undefined,
    });
    complete.mockResolvedValue(
      completion(routedJson({ departmentConfidence: 1 })),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({ kind: 'NEEDS_REVIEW' });
  });

  it('βγάζει NEEDS_REVIEW όταν το κατώφλι τμήματος είναι άκυρο', async () => {
    const { service, complete } = await routedHarness({
      llmDepartmentConfidenceThreshold: Number.NaN,
    });
    complete.mockResolvedValue(
      completion(routedJson({ departmentConfidence: 1 })),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({ kind: 'NEEDS_REVIEW' });
  });

  it('δεν παρεμβαίνει σε μονοπάτι που δεν φτιάχνει ticket — μένει SKIP', async () => {
    const { service, complete } = await routedHarness();
    complete.mockResolvedValue(
      completion(
        routedJson({
          isSupportRequest: false,
          confidence: NOT_SUPPORT_THRESHOLD,
          departmentConfidence: 0.1,
        }),
      ),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'SKIP',
      reason: 'NOT_SUPPORT_REQUEST',
    });
  });

  it('χαμηλό confidence προηγείται του ελέγχου τμήματος', async () => {
    const { service, complete } = await routedHarness();
    complete.mockResolvedValue(
      completion(routedJson({ confidence: 0.1, departmentConfidence: 0.1 })),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });
  });

  it('με κενή λίστα τμημάτων ο έλεγχος δεν τρέχει καθόλου', async () => {
    const { service, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    const decision = await service.classify(context());

    expect(decision).toMatchObject({ kind: 'CREATE_TICKET' });
  });

  it('στέλνει στο μοντέλο τα key των τμημάτων και ποτέ τα Zoho IDs', async () => {
    const { service, complete } = await routedHarness();
    complete.mockResolvedValue(completion(routedJson()));

    await service.classify(context());

    const payload = JSON.stringify(complete.mock.calls[0][0]);
    for (const department of DEPARTMENTS) {
      expect(payload).toContain(department.key);
      expect(payload).not.toContain(department.zohoDepartmentId);
    }
  });

  it('department εκτός enum πιάνεται από το schema ως LLM_INVALID_OUTPUT', async () => {
    const { service, complete } = await routedHarness();
    complete.mockResolvedValue(
      completion(routedJson({ department: 'λογιστήριο' })),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_INVALID_OUTPUT',
    });
  });
});

describe('LlmClassifierService — κανόνες τακτοποίησης SKIPPED (D28)', () => {
  /** Δύο κανόνες, όπως θα τους όριζε ο διαχειριστής (T63). */
  const SKIPPED_RULES: SkippedRule[] = [
    {
      key: 'ads',
      label: 'Διαφημιστικά',
      description: 'διαφημιστικά και newsletter χωρίς αίτημα',
      disposition: 'move',
      folderId: '1320663000000445001',
      markAsRead: true,
    },
    {
      key: 'scheduling',
      label: 'Προγραμματισμός',
      description: 'ενημερωτικά για ραντεβού και προγραμματισμό εργασιών',
      disposition: 'label',
      labelId: '1320663000000445002',
      markAsRead: false,
    },
  ];

  const RULE_ZOHO_IDS = ['1320663000000445001', '1320663000000445002'];

  /**
   * Ταξινόμηση της διαμόρφωσης «με κανόνες»: το schema απαιτεί και τα δύο νέα
   * πεδία. Η προεπιλογή του helper είναι «δεν είναι αίτημα υποστήριξης, με
   * βεβαιότητα πάνω από το κατώφλι» — το μονοπάτι όπου ζει το ταίριασμα.
   */
  function tidiedJson(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      ...VALID_CLASSIFICATION,
      isSupportRequest: false,
      confidence: NOT_SUPPORT_THRESHOLD,
      skippedRule: 'ads',
      skippedRuleConfidence: 0.9,
      ...overrides,
    });
  }

  function tidiedHarness(config: ConfigOverrides = {}): Promise<Harness> {
    return createHarness({ zohoMailSkippedRules: SKIPPED_RULES, ...config });
  }

  it('βγάζει SKIP με το κλειδί του κανόνα όταν το ταίριασμα είναι πάνω από το κατώφλι', async () => {
    const { service, complete } = await tidiedHarness();
    complete.mockResolvedValue(
      completion(tidiedJson({ skippedRuleConfidence: SKIPPED_RULE_THRESHOLD })),
    );

    const decision = await service.classify(context());

    expect(decision).toEqual({
      kind: 'SKIP',
      reason: 'NOT_SUPPORT_REQUEST',
      skippedRuleKey: 'ads',
    });
  });

  it('βγάζει SKIP χωρίς κλειδί όταν το μοντέλο απαντά none', async () => {
    const { service, complete } = await tidiedHarness();
    complete.mockResolvedValue(completion(tidiedJson({ skippedRule: 'none' })));

    const decision = await service.classify(context());

    expect(decision).toEqual({ kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' });
  });

  /**
   * Ο πυρήνας της D28: η αβεβαιότητα του **ταιριάσματος** δεν ανεβάζει το
   * μήνυμα σε άνθρωπο. Η απόφαση «δεν είναι ticket» έχει ήδη περάσει το δικό
   * της, αυστηρότερο κατώφλι — εδώ αμφισβητείται μόνο το συρτάρι.
   */
  it('βγάζει SKIP χωρίς κλειδί —ποτέ NEEDS_REVIEW— όταν το ταίριασμα είναι κάτω από το κατώφλι', async () => {
    const { service, complete } = await tidiedHarness();
    complete.mockResolvedValue(
      completion(tidiedJson({ skippedRuleConfidence: 0.69 })),
    );

    const decision = await service.classify(context());

    expect(decision).toEqual({ kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' });
  });

  it('διαβάζει το κατώφλι κανόνα από τις ρυθμίσεις και όχι από σταθερά', async () => {
    const { service, complete } = await tidiedHarness({
      llmSkippedRuleConfidenceThreshold: 0.2,
    });
    complete.mockResolvedValue(
      completion(tidiedJson({ skippedRuleConfidence: 0.3 })),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({ skippedRuleKey: 'ads' });
  });

  it('με κατώφλι που λείπει ή είναι άκυρο μένει SKIP χωρίς κλειδί, χωρίς να πετάξει', async () => {
    for (const llmSkippedRuleConfidenceThreshold of [undefined, Number.NaN]) {
      const { service, complete } = await tidiedHarness({
        llmSkippedRuleConfidenceThreshold,
      });
      complete.mockResolvedValue(
        completion(tidiedJson({ skippedRuleConfidence: 1 })),
      );

      const decision = await service.classify(context());

      expect(decision).toEqual({ kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' });
    }
  });

  it('δεν επηρεάζει τη ροή ticket — αίτημα υποστήριξης γίνεται CREATE_TICKET', async () => {
    const { service, complete } = await tidiedHarness();
    complete.mockResolvedValue(
      completion(
        tidiedJson({
          isSupportRequest: true,
          confidence: SUPPORT_THRESHOLD,
          skippedRule: 'ads',
          skippedRuleConfidence: 1,
        }),
      ),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({ kind: 'CREATE_TICKET' });
    expect(decision).not.toHaveProperty('skippedRuleKey');
  });

  it('χαμηλό confidence προηγείται του ταιριάσματος — NEEDS_REVIEW χωρίς κλειδί', async () => {
    const { service, complete } = await tidiedHarness();
    complete.mockResolvedValue(
      completion(tidiedJson({ confidence: 0.1, skippedRuleConfidence: 1 })),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });
    expect(decision).not.toHaveProperty('skippedRuleKey');
  });

  it('στέλνει στο μοντέλο τα key των κανόνων και ποτέ τα Zoho IDs', async () => {
    const { service, complete } = await tidiedHarness();
    complete.mockResolvedValue(completion(tidiedJson()));

    await service.classify(context());

    const payload = JSON.stringify(complete.mock.calls[0][0]);
    for (const rule of SKIPPED_RULES) {
      expect(payload).toContain(rule.key);
      expect(payload).toContain(rule.description);
    }
    for (const zohoId of RULE_ZOHO_IDS) {
      expect(payload).not.toContain(zohoId);
    }
  });

  it('skippedRule εκτός enum πιάνεται από το schema ως LLM_INVALID_OUTPUT', async () => {
    const { service, complete } = await tidiedHarness();
    complete.mockResolvedValue(
      completion(tidiedJson({ skippedRule: 'τιμολόγια' })),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_INVALID_OUTPUT',
    });
  });

  /**
   * Η εγγύηση της αβλαβούς μετάβασης: χωρίς κανόνες, ούτε το payload προς το
   * μοντέλο ούτε η απόφαση αλλάζουν σε τίποτα.
   */
  it('με κενή λίστα κανόνων το payload και η απόφαση είναι ταυτόσημα με πριν', async () => {
    const { service, complete } = await createHarness();
    complete.mockResolvedValue(
      completion(
        classificationJson({
          isSupportRequest: false,
          confidence: NOT_SUPPORT_THRESHOLD,
        }),
      ),
    );

    const decision = await service.classify(context());
    const payload = JSON.stringify(complete.mock.calls[0][0]);

    expect(decision).toEqual({ kind: 'SKIP', reason: 'NOT_SUPPORT_REQUEST' });
    expect(payload).not.toContain('skippedRule');
    expect(payload).not.toContain('τακτοποίησης');
  });

  it('αγνοεί κλειδί κανόνα όταν καμία ρύθμιση κανόνων δεν υπάρχει', async () => {
    const { service, complete } = await createHarness();
    // Ταξινόμηση που κουβαλά ταίριασμα ενώ το schema δεν το ζήτησε: το
    // strictObject την απορρίπτει — ποτέ σιωπηλή αποδοχή άγνωστου πεδίου.
    complete.mockResolvedValue(
      completion(
        classificationJson({
          isSupportRequest: false,
          confidence: NOT_SUPPORT_THRESHOLD,
          skippedRule: 'ads',
          skippedRuleConfidence: 1,
        }),
      ),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_INVALID_OUTPUT',
    });
  });
});

describe('LlmClassifierService — σκαλιά προτεραιότητας (D31)', () => {
  /** Τρία σκαλιά, όπως θα τα όριζε ο διαχειριστής (T75). */
  const PRIORITIES: PriorityMapping[] = [
    {
      key: 'routine',
      label: 'Συνήθης',
      description: 'συνήθη αιτήματα χωρίς χρονική πίεση',
      zohoPriority: 'Χαμηλή',
    },
    {
      key: 'critical',
      label: 'Κρίσιμη',
      description: 'πλήρης διακοπή υπηρεσίας ή ζήτημα ασφαλείας',
      zohoPriority: 'Επείγουσα',
    },
  ];

  /** Ταξινόμηση της διαμόρφωσης «με προτεραιότητες»: `key`, ποτέ τιμή Desk. */
  function gradedJson(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      ...VALID_CLASSIFICATION,
      priority: 'critical',
      ...overrides,
    });
  }

  function gradedHarness(config: ConfigOverrides = {}): Promise<Harness> {
    return createHarness({ zohoDeskPriorities: PRIORITIES, ...config });
  }

  it('δέχεται το key της ρύθμισης και βγάζει κανονικά CREATE_TICKET', async () => {
    const { service, complete } = await gradedHarness();
    complete.mockResolvedValue(completion(gradedJson()));

    const decision = await service.classify(context());

    expect(decision).toMatchObject({ kind: 'CREATE_TICKET' });
  });

  it('στέλνει στο μοντέλο τα key και τις περιγραφές, ποτέ τις τιμές του Desk', async () => {
    const { service, complete } = await gradedHarness();
    complete.mockResolvedValue(completion(gradedJson()));

    await service.classify(context());

    const payload = JSON.stringify(complete.mock.calls[0][0]);
    for (const priority of PRIORITIES) {
      expect(payload).toContain(priority.key);
      expect(payload).toContain(priority.description);
      expect(payload).not.toContain(priority.zohoPriority);
    }
  });

  it('priority εκτός enum πιάνεται από το schema ως LLM_INVALID_OUTPUT', async () => {
    const { service, complete } = await gradedHarness();
    complete.mockResolvedValue(completion(gradedJson({ priority: 'High' })));

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_INVALID_OUTPUT',
    });
  });

  /**
   * Η εγγύηση της αβλαβούς μετάβασης (D31): χωρίς ρύθμιση, το payload και η
   * απόφαση είναι ό,τι ήταν με το D13.
   */
  it('με κενή λίστα το μοντέλο βλέπει το picklist του D13 και το High περνά', async () => {
    const { service, complete } = await createHarness();
    complete.mockResolvedValue(
      completion(classificationJson({ priority: 'High' })),
    );

    const decision = await service.classify(context());
    const payload = JSON.stringify(complete.mock.calls[0][0]);

    expect(decision).toMatchObject({ kind: 'CREATE_TICKET' });
    expect(payload).toContain('Normal');
    expect(payload).toContain('Medium');
    expect(payload).toContain('High');
  });

  it('γράφει στο audit το key της ρύθμισης, αυτούσιο', async () => {
    const { service, complete, append } = await gradedHarness();
    complete.mockResolvedValue(completion(gradedJson()));

    await service.classify(context());

    expect(append.mock.calls[0][0].parsedResult).toMatchObject({
      priority: 'critical',
    });
  });
});

describe('LlmClassifierService — ασφάλεια εισόδου', () => {
  it('στέλνει στο LLM μόνο το redacted κείμενο, ποτέ το πλήρες σώμα', async () => {
    const { service, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await service.classify(context());

    const payload = JSON.stringify(complete.mock.calls[0][0]);
    expect(payload).toContain(REDACTED_BODY);
    expect(payload).not.toContain(RAW_BODY);
    expect(payload).not.toContain('hunter2');
    expect(payload).not.toContain('4111111111111111');
  });

  it('δεν καλεί καθόλου το LLM όταν λείπει το redacted κείμενο', async () => {
    const { service, complete } = await createHarness();

    const decision = await service.classify(
      context({ redactedText: undefined }),
    );

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'CONTENT_UNAVAILABLE',
    });
    expect(complete).not.toHaveBeenCalled();
  });

  it('δεν καλεί το LLM όταν το redacted κείμενο είναι κενό μετά το normalize', async () => {
    const { service, complete } = await createHarness();

    const decision = await service.classify(
      context({ redactedText: '   \n  ' }),
    );

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'CONTENT_EMPTY',
    });
    expect(complete).not.toHaveBeenCalled();
  });
});

describe('LlmClassifierService — άκυρες απαντήσεις', () => {
  it('βγάζει NEEDS_REVIEW / LLM_INVALID_OUTPUT και γράφει audit με parsedResult null όταν η απάντηση δεν περνά το schema', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion('{"isSupportRequest":"ναι"}'));

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_INVALID_OUTPUT',
    });
    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0][0]).toMatchObject({
      zohoMessageId: 'msg-1',
      redactedInput: REDACTED_BODY,
      rawResponse: '{"isSupportRequest":"ναι"}',
      parsedResult: null,
      model: MODEL,
      inputTokens: 120,
      outputTokens: 30,
      latencyMs: 42,
      promptVersion: PROMPT_VERSION,
    });
  });

  it('βγάζει NEEDS_REVIEW / LLM_INVALID_OUTPUT όταν η απάντηση δεν είναι καν έγκυρο JSON', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion('συγγνώμη, δεν μπορώ'));

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_INVALID_OUTPUT',
    });
    expect(append.mock.calls[0][0]).toMatchObject({ parsedResult: null });
  });

  it('δεν κάνει ποτέ fallback σε προεπιλεγμένη ταξινόμηση όταν λείπουν πεδία', async () => {
    const { service, complete } = await createHarness();
    complete.mockResolvedValue(
      completion('{"isSupportRequest":true,"confidence":0.99}'),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_INVALID_OUTPUT',
    });
  });

  it('βγάζει NEEDS_REVIEW / LLM_ERROR όταν ο client πετάει σφάλμα δικτύου', async () => {
    const { service, complete } = await createHarness();
    complete.mockRejectedValue(
      Object.assign(new Error('boom'), { status: 500 }),
    );

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_ERROR',
    });
  });

  it('βγάζει NEEDS_REVIEW / LLM_UNAVAILABLE όταν η κλήση λήγει σε timeout', async () => {
    const { service, complete } = await createHarness();
    const timeout = new Error('Request timed out.');
    timeout.name = 'APIConnectionTimeoutError';
    complete.mockRejectedValue(timeout);

    const decision = await service.classify(context());

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_UNAVAILABLE',
    });
  });

  it('καταγράφει latency και tokens στις μετρικές μετά από επιτυχή κλήση', async () => {
    const { service, complete, recordLlm } = await createHarness();
    complete.mockResolvedValue(
      completion(
        classificationJson({ isSupportRequest: true, confidence: 0.9 }),
      ),
    );

    await service.classify(context());

    expect(recordLlm).toHaveBeenCalledTimes(1);
    const [model, latencyMs, inputTokens, outputTokens] =
      recordLlm.mock.calls[0];
    expect(typeof model).toBe('string');
    expect(model.length).toBeGreaterThan(0);
    expect(latencyMs).toBeGreaterThanOrEqual(0);
    expect(inputTokens).toBeGreaterThan(0);
    expect(outputTokens).toBeGreaterThan(0);
  });

  it('δεν καταγράφει μετρικές LLM όταν δεν έγινε καν κλήση (breaker ανοιχτός)', async () => {
    const { service, complete, recordLlm } = await createHarness({
      llmCircuitBreakerFailures: 1,
    });
    complete.mockRejectedValue(new Error('boom'));

    await service.classify(context()); // ανοίγει τον breaker
    recordLlm.mockClear();
    await service.classify(context()); // δεν φτάνει στο HTTP layer

    expect(recordLlm).not.toHaveBeenCalled();
  });

  it('γράφει audit με κενή απάντηση και μηδενικά tokens όταν η κλήση απέτυχε', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockRejectedValue(new Error('boom'));

    await service.classify(context());

    expect(append.mock.calls[0][0]).toMatchObject({
      zohoMessageId: 'msg-1',
      redactedInput: REDACTED_BODY,
      rawResponse: '',
      parsedResult: null,
      model: '',
      inputTokens: 0,
      outputTokens: 0,
      promptVersion: PROMPT_VERSION,
    });
  });
});

describe('LlmClassifierService — circuit breaker', () => {
  async function failTimes(harness: Harness, times: number): Promise<void> {
    harness.complete.mockRejectedValue(new Error('boom'));
    for (let i = 0; i < times; i += 1) {
      await harness.service.classify(context());
    }
  }

  it('μετά από 5 συνεχόμενες αποτυχίες η 6η κλήση δεν αγγίζει καθόλου το HTTP layer', async () => {
    const harness = await createHarness();
    await failTimes(harness, BREAKER_FAILURES);
    expect(harness.complete).toHaveBeenCalledTimes(BREAKER_FAILURES);

    const decision = await harness.service.classify(context());

    expect(harness.complete).toHaveBeenCalledTimes(BREAKER_FAILURES);
    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'LLM_UNAVAILABLE',
    });
  });

  it('γράφει audit ακόμη και όταν δεν έγινε κλήση επειδή το breaker είναι ανοιχτό', async () => {
    const harness = await createHarness();
    await failTimes(harness, BREAKER_FAILURES);
    harness.append.mockClear();

    await harness.service.classify(context());

    expect(harness.append).toHaveBeenCalledTimes(1);
    expect(harness.append.mock.calls[0][0]).toEqual({
      zohoMessageId: 'msg-1',
      redactedInput: REDACTED_BODY,
      // Τίποτα δεν χτίστηκε και τίποτα δεν έφυγε (T72).
      sentPrompt: '',
      rawResponse: '',
      parsedResult: null,
      model: '',
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: 0,
      promptVersion: PROMPT_VERSION,
      settingsVersion: SETTINGS_VERSION,
    });
  });

  it('ξαναδοκιμάζει την κλήση μόλις περάσει το cooldown', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));

    const harness = await createHarness();
    await failTimes(harness, BREAKER_FAILURES);
    await harness.service.classify(context());
    expect(harness.complete).toHaveBeenCalledTimes(BREAKER_FAILURES);

    jest.setSystemTime(
      new Date('2026-01-01T00:00:00.000Z').getTime() + COOLDOWN_MS,
    );
    harness.complete.mockResolvedValue(completion(classificationJson()));

    const decision = await harness.service.classify(context());

    expect(harness.complete).toHaveBeenCalledTimes(BREAKER_FAILURES + 1);
    expect(decision).toMatchObject({ kind: 'CREATE_TICKET' });
  });

  it('μία επιτυχία στη μέση μηδενίζει τον μετρητή αποτυχιών', async () => {
    const harness = await createHarness();
    await failTimes(harness, BREAKER_FAILURES - 1);

    harness.complete.mockResolvedValue(completion(classificationJson()));
    await harness.service.classify(context());

    await failTimes(harness, BREAKER_FAILURES - 1);
    harness.complete.mockResolvedValue(completion(classificationJson()));

    const decision = await harness.service.classify(context());

    expect(decision).toMatchObject({ kind: 'CREATE_TICKET' });
    expect(harness.complete).toHaveBeenCalledTimes(2 * BREAKER_FAILURES);
  });

  it('έγκυρη απάντηση με χαμηλό confidence δεν αυξάνει τον μετρητή του breaker', async () => {
    const harness = await createHarness();
    harness.complete.mockResolvedValue(
      completion(classificationJson({ confidence: 0.1 })),
    );

    for (let i = 0; i < BREAKER_FAILURES + 3; i += 1) {
      const decision = await harness.service.classify(context());
      expect(decision).toMatchObject({
        kind: 'NEEDS_REVIEW',
        reason: 'LOW_CONFIDENCE',
      });
    }

    expect(harness.complete).toHaveBeenCalledTimes(BREAKER_FAILURES + 3);
  });

  it('απάντηση εκτός schema μετράει ως αποτυχία για το breaker', async () => {
    const harness = await createHarness();
    harness.complete.mockResolvedValue(completion('{"οτιδήποτε":1}'));

    for (let i = 0; i < BREAKER_FAILURES + 1; i += 1) {
      await harness.service.classify(context());
    }

    expect(harness.complete).toHaveBeenCalledTimes(BREAKER_FAILURES);
  });
});

describe('LlmClassifierService — audit', () => {
  it('γράφει audit με το parsed αποτέλεσμα σε επιτυχή ταξινόμηση', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await service.classify(context());

    expect(append.mock.calls[0][0]).toEqual({
      zohoMessageId: 'msg-1',
      redactedInput: REDACTED_BODY,
      sentPrompt: userMessageOf(complete),
      rawResponse: classificationJson(),
      parsedResult: VALID_CLASSIFICATION,
      model: MODEL,
      inputTokens: 120,
      outputTokens: 30,
      latencyMs: 42,
      promptVersion: PROMPT_VERSION,
      settingsVersion: SETTINGS_VERSION,
    });
  });

  /**
   * Η D20 άλλαξε τον τρόπο παραγωγής του prompt, οπότε το audit πρέπει να
   * ξεχωρίζει τα «πριν» από τα «μετά» — αλλιώς η επαναχρησιμοποίηση του
   * `llm` stage θα δεχόταν ταξινόμηση που βγήκε με άλλο συμβόλαιο. Η D31 τον
   * άλλαξε ξανά, στη γραμμή του `priority` (`v3` → `v4`), και η D32 στη γραμμή
   * του `confidence` (`v4` → `v5`).
   */
  it('γράφει promptVersion v5 στο audit', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await service.classify(context());

    expect(append.mock.calls[0][0]).toMatchObject({ promptVersion: 'v5' });
  });

  it('γράφει το settingsVersion του snapshot που ταξίδεψε με το context (D17, T30)', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await service.classify(
      context({ settings: { version: 42 } as unknown as SettingsSnapshot }),
    );

    expect(append.mock.calls[0][0]).toMatchObject({ settingsVersion: 42 });
  });

  it('γράφει settingsVersion 0 όταν το context δεν έχει ρυθμίσεις', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await service.classify(context({ settings: undefined }));

    expect(append.mock.calls[0][0]).toMatchObject({ settingsVersion: 0 });
  });

  it('αποτυχία εγγραφής audit δεν αλλάζει την απόφαση', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));
    append.mockRejectedValue(new Error('mongo down'));

    const decision = await service.classify(context());

    expect(decision).toMatchObject({ kind: 'CREATE_TICKET' });
  });

  it('δεν γράφει ποτέ το μη redacted σώμα στο audit', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await service.classify(context());

    expect(JSON.stringify(append.mock.calls[0][0])).not.toContain('hunter2');
  });
});

/**
 * T72 — Το `redactedInput` κρατά μόνο το λογοκριμένο **σώμα**, ενώ στο μοντέλο
 * φεύγει ολόκληρο το user message. Χωρίς το `sentPrompt`, ό,τι περνούσε μέσα
 * από το θέμα ήταν αόρατο σε όποιον ήθελε να επαληθεύσει τη λογοκρισία.
 */
describe('LlmClassifierService — audit: το user message αυτούσιο (T72)', () => {
  it('γράφει sentPrompt με τον αποστολέα, το λογοκριμένο θέμα, το λογοκριμένο σώμα και τους δύο οριοθέτες με τον ίδιο nonce', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await service.classify(context());

    const { sentPrompt } = append.mock.calls[0][0];
    const nonce = nonceOf(sentPrompt);

    expect(nonce).not.toBe('');
    expect(sentPrompt).toContain('pelatis@example.com');
    expect(sentPrompt).toContain(REDACTED_SUBJECT);
    expect(sentPrompt).toContain(REDACTED_BODY);
    expect(sentPrompt).toContain(openDelimiter(nonce));
    expect(sentPrompt).toContain(closeDelimiter(nonce));
  });

  it('γράφει ως sentPrompt ακριβώς το user που πήρε το client.complete, με τον ίδιο nonce', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await service.classify(context());

    const { sentPrompt } = append.mock.calls[0][0];
    expect(sentPrompt).toBe(userMessageOf(complete));
    expect(nonceOf(sentPrompt)).toBe(nonceOf(userMessageOf(complete)));
  });

  it('δεν βάζει στο sentPrompt καμία αυτούσια τιμή, ούτε από το θέμα ούτε από το σώμα', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await service.classify(context());

    const { sentPrompt } = append.mock.calls[0][0];
    expect(sentPrompt).not.toContain(RAW_SUBJECT);
    expect(sentPrompt).not.toContain(RAW_BODY);
    expect(sentPrompt).not.toContain('hunter2');
    expect(sentPrompt).not.toContain('4111111111111111');
  });

  it('γράφει sentPrompt και όταν η απάντηση δεν πέρασε το schema', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockResolvedValue(completion('{"isSupportRequest":"ναι"}'));

    await service.classify(context());

    expect(append.mock.calls[0][0].sentPrompt).toBe(userMessageOf(complete));
  });

  /**
   * Το κείμενο **έφυγε** στον τρίτο πάροχο ακόμη κι αν δεν ήρθε ποτέ απάντηση —
   * αυτό ακριβώς θέλει να ελέγξει ο χειριστής.
   */
  it('γράφει γεμάτο sentPrompt όταν η κλήση απέτυχε, γιατί το κείμενο είχε ήδη φύγει', async () => {
    const { service, complete, append } = await createHarness();
    complete.mockRejectedValue(new Error('boom'));

    await service.classify(context());

    const { sentPrompt } = append.mock.calls[0][0];
    expect(sentPrompt).toBe(userMessageOf(complete));
    expect(sentPrompt).toContain(REDACTED_SUBJECT);
    expect(sentPrompt).toContain(REDACTED_BODY);
  });

  it('γράφει κενό sentPrompt με τον breaker ανοιχτό — τίποτα δεν χτίστηκε και τίποτα δεν έφυγε', async () => {
    const harness = await createHarness({ llmCircuitBreakerFailures: 1 });
    harness.complete.mockRejectedValue(new Error('boom'));
    await harness.service.classify(context()); // ανοίγει τον breaker
    harness.append.mockClear();

    await harness.service.classify(context());

    expect(harness.complete).toHaveBeenCalledTimes(1);
    expect(harness.append.mock.calls[0][0].sentPrompt).toBe('');
  });
});

describe('LlmClassifierService — δεν πετάει ποτέ', () => {
  const scenarios: Array<{
    name: string;
    build: () => Promise<{ harness: Harness; ctx: PipelineContext }>;
  }> = [
    {
      name: 'ο client πετάει Error',
      build: async () => {
        const harness = await createHarness();
        harness.complete.mockRejectedValue(new Error('boom'));
        return { harness, ctx: context() };
      },
    },
    {
      name: 'ο client πετάει κάτι που δεν είναι Error',
      build: async () => {
        const harness = await createHarness();
        harness.complete.mockRejectedValue('σκέτο string');
        return { harness, ctx: context() };
      },
    },
    {
      name: 'ο client επιστρέφει σκουπίδια αντί για CompletionResult',
      build: async () => {
        const harness = await createHarness();
        harness.complete.mockResolvedValue(
          undefined as unknown as CompletionResult,
        );
        return { harness, ctx: context() };
      },
    },
    {
      name: 'ο client επιστρέφει raw που δεν είναι string',
      build: async () => {
        const harness = await createHarness();
        harness.complete.mockResolvedValue({
          raw: 42,
          model: null,
          usage: undefined,
          latencyMs: 'πολύ',
        } as unknown as CompletionResult);
        return { harness, ctx: context() };
      },
    },
    {
      name: 'το audit repository πετάει',
      build: async () => {
        const harness = await createHarness();
        harness.complete.mockResolvedValue(completion(classificationJson()));
        harness.append.mockRejectedValue(new Error('mongo down'));
        return { harness, ctx: context() };
      },
    },
    {
      name: 'το config επιστρέφει undefined παντού',
      build: async () => {
        const harness = await createHarness({
          llmSupportConfidenceThreshold: undefined,
          llmNotSupportConfidenceThreshold: undefined,
          llmCircuitBreakerFailures: undefined,
          llmCircuitBreakerCooldownMs: undefined,
        });
        harness.complete.mockResolvedValue(completion(classificationJson()));
        return { harness, ctx: context() };
      },
    },
    {
      name: 'το config πετάει σε κάθε ανάγνωση',
      build: async () => {
        const throwing = {} as Record<string, unknown>;
        for (const key of [
          'llmSupportConfidenceThreshold',
          'llmNotSupportConfidenceThreshold',
          'llmCircuitBreakerFailures',
          'llmCircuitBreakerCooldownMs',
        ]) {
          Object.defineProperty(throwing, key, {
            get() {
              throw new Error(`λείπει το ${key}`);
            },
            enumerable: true,
          });
        }
        const harness = await createHarness(throwing);
        harness.complete.mockResolvedValue(completion(classificationJson()));
        return { harness, ctx: context() };
      },
    },
    {
      name: 'το context δεν έχει redacted κείμενο',
      build: async () => {
        const harness = await createHarness();
        return { harness, ctx: context({ redactedText: undefined }) };
      },
    },
    {
      name: 'το context είναι ακρωτηριασμένο και σπάει το χτίσιμο του prompt',
      build: async () => {
        const harness = await createHarness();
        harness.complete.mockResolvedValue(completion(classificationJson()));
        return {
          harness,
          ctx: {
            zohoMessageId: 'msg-σπασμένο',
            redactedText: REDACTED_BODY,
          } as unknown as PipelineContext,
        };
      },
    },
    {
      name: 'το context είναι εντελώς άδειο αντικείμενο',
      build: async () => {
        const harness = await createHarness();
        return { harness, ctx: {} as unknown as PipelineContext };
      },
    },
  ];

  it.each(scenarios)('επιστρέφει Decision όταν $name', async ({ build }) => {
    const { harness, ctx } = await build();

    const decision = await harness.service.classify(ctx);

    expect(decision).toBeDefined();
    expect(DECISION_KINDS).toContain(decision.kind);
  });

  it('επιστρέφει Decision και όταν το ίδιο το context είναι null', async () => {
    const { service } = await createHarness();

    const decision = await service.classify(null as unknown as PipelineContext);

    expect(DECISION_KINDS).toContain(decision.kind);
  });
});

describe('LlmClassifierService — fail-closed λογοκρισία (T59)', () => {
  it('δεν καλεί το LLM όταν ο redactor μπλόκαρε το μήνυμα', async () => {
    const { service, complete, append } = await createHarness();

    const decision = await service.classify(
      context({
        redactionBlock: 'PRIVATE_KEY',
        redactedText: undefined,
        redactedSubject: undefined,
      }),
    );

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'CONTENT_BLOCKED_SENSITIVE',
      detail: 'PRIVATE_KEY',
    });
    expect(complete).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it('ελέγχει το redactionBlock πριν από κάθε άλλο έλεγχο εισόδου', async () => {
    const { service, complete } = await createHarness();

    // Και redacted κείμενο **και** block: το block κερδίζει, καμία κλήση.
    const decision = await service.classify(
      context({ redactionBlock: 'MOSTLY_SENSITIVE' }),
    );

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'CONTENT_BLOCKED_SENSITIVE',
      detail: 'MOSTLY_SENSITIVE',
    });
    expect(complete).not.toHaveBeenCalled();
  });

  it('στέλνει στο prompt το redacted θέμα και ποτέ το summary.subject', async () => {
    const { service, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await service.classify(context());

    const payload = JSON.stringify(complete.mock.calls[0][0]);
    expect(payload).toContain('Re: κωδικός cPanel: [SECRET_1]');
    expect(payload).not.toContain(RAW_SUBJECT);
    expect(payload).not.toContain('hunter2');
  });

  it('γυρίζει CONTENT_UNAVAILABLE όταν λείπει το redacted θέμα ενώ υπάρχει σώμα', async () => {
    const { service, complete } = await createHarness();

    const decision = await service.classify(
      context({ redactedSubject: undefined }),
    );

    expect(decision).toMatchObject({
      kind: 'NEEDS_REVIEW',
      reason: 'CONTENT_UNAVAILABLE',
    });
    expect(complete).not.toHaveBeenCalled();
  });
});
