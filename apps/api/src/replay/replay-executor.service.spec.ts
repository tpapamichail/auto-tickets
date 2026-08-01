import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type {
  DepartmentMapping,
  PriorityMapping,
  ResolvedReplayCandidateConfig,
  SkippedRule,
} from '@auto-tickets/shared';

import {
  CLASSIFICATION_SCHEMA_NAME,
  buildClassificationJsonSchema,
} from '../classification/llm/classification.schema';
import { LlmClassifierService } from '../classification/llm/classifier.service';
import type { LlmClassifierSettings } from '../classification/llm/classifier.service';
import { OpenRouterClient } from '../classification/llm/openrouter.client';
import type { CompletionRequest } from '../classification/llm/openrouter.client';
import { buildSystemPrompt } from '../classification/llm/prompt';
import { MetricsService } from '../metrics/metrics.service';
import { ClassificationAuditRepository } from '../persistence/repositories/classification-audit.repository';
import type { ReplayCorpusEntry } from '../persistence/repositories/classification-audit.repository';
import { ReplayResultRepository } from '../persistence/repositories/replay-result.repository';
import type { PipelineContext } from '../processing/pipeline.types';
import {
  REPLAY_CIRCUIT_BREAKER_FAILURES,
  REPLAY_ERROR_CALL_FAILED,
  REPLAY_ERROR_CIRCUIT_OPEN,
  REPLAY_ERROR_SCHEMA_MISMATCH,
  ReplayExecutorService,
} from './replay-executor.service';

// ── Fixtures ────────────────────────────────────────────────────

const DEPARTMENTS: DepartmentMapping[] = [
  {
    key: 'hosting-team',
    label: 'Hosting',
    description: 'θέματα φιλοξενίας',
    zohoDepartmentId: '100',
  },
  {
    key: 'billing-team',
    label: 'Χρεώσεις',
    description: 'τιμολόγηση και πληρωμές',
    zohoDepartmentId: '200',
  },
];

const RULES: SkippedRule[] = [
  {
    key: 'newsletter',
    label: 'Newsletter',
    description: 'ενημερωτικά δελτία',
    disposition: 'move',
    folderId: '10',
    markAsRead: true,
  },
];

const PRIORITIES: PriorityMapping[] = [
  {
    key: 'low',
    label: 'Χαμηλή',
    description: 'δεν επείγει',
    zohoPriority: 'Low',
  },
  {
    key: 'urgent',
    label: 'Επείγον',
    description: 'πλήρης διακοπή',
    zohoPriority: 'High',
  },
];

const SENT_PROMPT =
  'Ταξινόμησε το παρακάτω εισερχόμενο email.\n' +
  '<email_content nonce="abc123">\nΑποστολέας: pelatis@example.com\n</email_content nonce="abc123">';

function candidate(
  overrides: Partial<ResolvedReplayCandidateConfig> = {},
): ResolvedReplayCandidateConfig {
  return {
    model: 'candidate/model-y',
    temperature: 0.2,
    llmSupportConfidenceThreshold: 0.7,
    llmNotSupportConfidenceThreshold: 0.8,
    llmDepartmentConfidenceThreshold: 0.6,
    llmSkippedRuleConfidenceThreshold: 0.6,
    zohoDeskDepartments: [],
    zohoMailSkippedRules: [],
    zohoDeskPriorities: [],
    ...overrides,
  };
}

function classificationJson(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    isSupportRequest: true,
    confidence: 0.9,
    reasoning: 'ο πελάτης αναφέρει πρόβλημα',
    category: 'hosting',
    priority: 'Normal',
    suggestedSubject: 'πρόβλημα φιλοξενίας',
    summary: 'δεν ανοίγει το site',
    containsCredentials: false,
    ...overrides,
  };
}

function entry(overrides: Partial<ReplayCorpusEntry> = {}): ReplayCorpusEntry {
  return {
    auditId: 'audit-1',
    zohoMessageId: 'msg-1',
    sentPrompt: SENT_PROMPT,
    classification: classificationJson(),
    inputTokens: 120,
    outputTokens: 30,
    status: 'TICKETED',
    decisionPath: 'LLM',
    ...overrides,
  };
}

function completion(raw: unknown, model = 'candidate/model-y') {
  return {
    raw: typeof raw === 'string' ? raw : JSON.stringify(raw),
    model,
    usage: { promptTokens: 210, completionTokens: 40, totalTokens: 250 },
    latencyMs: 11,
  };
}

// ── Testing module ──────────────────────────────────────────────

interface Harness {
  executor: ReplayExecutorService;
  complete: jest.Mock;
  audits: { append: jest.Mock; findLatestClassification: jest.Mock };
  results: { insert: jest.Mock };
}

/**
 * Το `ClassificationAuditRepository` και το `ReplayResultRepository` δίνονται
 * **επίτηδες** στο module ενώ ο executor δεν τα ζητά: αν κάποια μέρα τα
 * ζητήσει, τα mocks είναι εδώ να το δείξουν (D34: το replay store της
 * παραγωγής μένει ανέγγιχτο, και ο γραφέας του `replay_results` είναι ο
 * processor).
 */
async function createHarness(): Promise<Harness> {
  const complete = jest.fn();
  const audits = {
    append: jest.fn(),
    findLatestClassification: jest.fn(),
  };
  const results = { insert: jest.fn() };

  const moduleRef = await Test.createTestingModule({
    providers: [
      ReplayExecutorService,
      { provide: OpenRouterClient, useValue: { complete } },
      { provide: ClassificationAuditRepository, useValue: audits },
      { provide: ReplayResultRepository, useValue: results },
    ],
  }).compile();

  return {
    executor: moduleRef.get(ReplayExecutorService),
    complete,
    audits,
    results,
  };
}

function request(
  overrides: {
    entry?: ReplayCorpusEntry;
    candidateConfig?: ResolvedReplayCandidateConfig;
  } = {},
) {
  return {
    runId: 'run-1',
    entry: overrides.entry ?? entry(),
    candidateConfig: overrides.candidateConfig ?? candidate(),
  };
}

function sentRequest(complete: jest.Mock, call = 0): CompletionRequest {
  const calls = complete.mock.calls as [CompletionRequest][];
  return calls[call][0];
}

// ── Το αίτημα προς το μοντέλο ───────────────────────────────────

describe('ReplayExecutorService — τι στέλνει στο μοντέλο', () => {
  it('χτίζει το system prompt από το candidate snapshot, όχι από τις ρυθμίσεις', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await executor.execute(
      request({
        candidateConfig: candidate({
          zohoDeskDepartments: DEPARTMENTS,
          zohoMailSkippedRules: RULES,
          zohoDeskPriorities: PRIORITIES,
        }),
        entry: entry({
          classification: classificationJson({
            department: 'hosting-team',
            departmentConfidence: 0.9,
            skippedRule: 'none',
            skippedRuleConfidence: 0.9,
            priority: 'low',
          }),
        }),
      }),
    );

    expect(sentRequest(complete).system).toBe(
      buildSystemPrompt(DEPARTMENTS, RULES, PRIORITIES),
    );
  });

  it('αλλαγή στη λίστα τμημάτων του πειράματος αλλάζει το prompt', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await executor.execute(request());
    await executor.execute(
      request({
        candidateConfig: candidate({ zohoDeskDepartments: DEPARTMENTS }),
      }),
    );

    expect(sentRequest(complete, 0).system).not.toBe(
      sentRequest(complete, 1).system,
    );
    expect(sentRequest(complete, 1).system).toContain('hosting-team');
  });

  it('στέλνει το αποθηκευμένο sentPrompt αυτούσιο ως user message', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await executor.execute(request());

    expect(sentRequest(complete).user).toBe(SENT_PROMPT);
  });

  it('στέλνει το μοντέλο και τη θερμοκρασία του candidate snapshot', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await executor.execute(
      request({
        candidateConfig: candidate({
          model: 'other/model-z',
          temperature: 0.7,
        }),
      }),
    );

    expect(sentRequest(complete).model).toBe('other/model-z');
    expect(sentRequest(complete).temperature).toBe(0.7);
  });

  it('στέλνει το schema του πειράματος, χτισμένο από τις candidate λίστες', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await executor.execute(
      request({
        candidateConfig: candidate({ zohoDeskPriorities: PRIORITIES }),
        entry: entry({
          classification: classificationJson({ priority: 'low' }),
        }),
      }),
    );

    expect(sentRequest(complete).schemaName).toBe(CLASSIFICATION_SCHEMA_NAME);
    expect(sentRequest(complete).jsonSchema).toEqual(
      buildClassificationJsonSchema([], [], PRIORITIES),
    );
  });
});

// ── Απομόνωση από την παραγωγή (D34) ────────────────────────────

describe('ReplayExecutorService — απομόνωση από την παραγωγή (D34)', () => {
  it('δεν έχει στα dependencies του τίποτε πέρα από τον OpenRouter client', () => {
    const dependencies = Reflect.getMetadata(
      'design:paramtypes',
      ReplayExecutorService,
    ) as unknown[];

    expect(dependencies).toEqual([OpenRouterClient]);
  });

  it('δεν διαβάζει το replay store και δεν γράφει στο classification_audit', async () => {
    const { executor, complete, audits, results } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    await executor.execute(request());

    expect(audits.findLatestClassification).not.toHaveBeenCalled();
    expect(audits.append).not.toHaveBeenCalled();
    expect(results.insert).not.toHaveBeenCalled();
  });

  it('δεν λογγάρει ποτέ το sentPrompt ούτε κομμάτι του', async () => {
    const messages: string[] = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          messages.push(args.map((arg) => String(arg)).join(' '));
        });
    }

    const { executor, complete } = await createHarness();
    complete.mockRejectedValue(
      Object.assign(new Error('boom'), { status: 500 }),
    );

    await executor.execute(request());

    expect(messages.length).toBeGreaterThan(0);
    for (const message of messages) {
      expect(message).not.toContain('email_content');
      expect(message).not.toContain('pelatis@example.com');
    }

    jest.restoreAllMocks();
  });
});

// ── Το diff ─────────────────────────────────────────────────────

describe('ReplayExecutorService — το diff', () => {
  it('ίδια ταξινόμηση και ίδια έκβαση σημαίνει καμία αλλαγή', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    const execution = await executor.execute(request());

    expect(execution.changed).toBe(false);
    expect(execution.changedFields).toEqual([]);
    expect(execution.error).toBeUndefined();
    expect(execution.newDecision).toEqual({
      classification: classificationJson(),
      outcome: { kind: 'CREATE_TICKET' },
    });
    expect(execution.usage).toEqual({ inputTokens: 210, outputTokens: 40 });
  });

  it('δεν θεωρεί αλλαγή τη μεταβολή του confidence όταν η έκβαση μένει ίδια', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(
      completion(classificationJson({ confidence: 0.91 })),
    );

    const execution = await executor.execute(
      request({
        entry: entry({
          classification: classificationJson({ confidence: 0.93 }),
        }),
      }),
    );

    expect(execution.changed).toBe(false);
    expect(execution.changedFields).toEqual([]);
  });

  it('καταγράφει ποια πεδία της ταξινόμησης άλλαξαν', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(
      completion(
        classificationJson({
          category: 'billing',
          priority: 'urgent',
          department: 'billing-team',
          departmentConfidence: 0.9,
        }),
      ),
    );

    const execution = await executor.execute(
      request({
        candidateConfig: candidate({
          zohoDeskDepartments: DEPARTMENTS,
          zohoDeskPriorities: PRIORITIES,
        }),
        entry: entry({
          classification: classificationJson({
            category: 'hosting',
            priority: 'low',
            department: 'hosting-team',
            departmentConfidence: 0.9,
          }),
        }),
      }),
    );

    expect(execution.changed).toBe(true);
    expect(execution.changedFields).toEqual([
      'category',
      'department',
      'priority',
    ]);
  });

  it('αλλαγή μόνο κατωφλιού αλλάζει την έκβαση μέσω του pure decide', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(
      completion(classificationJson({ confidence: 0.9 })),
    );

    const execution = await executor.execute(
      request({
        // Το μοντέλο απαντά **ακριβώς** ό,τι και τότε· μόνο το κατώφλι ανέβηκε.
        candidateConfig: candidate({ llmSupportConfidenceThreshold: 0.95 }),
        entry: entry({
          classification: classificationJson({ confidence: 0.9 }),
          status: 'TICKETED',
        }),
      }),
    );

    expect(execution.changed).toBe(true);
    expect(execution.changedFields).toEqual(['decision.kind']);
    expect(execution.newDecision?.outcome).toEqual({
      kind: 'NEEDS_REVIEW',
      reason: 'LOW_CONFIDENCE',
    });
  });

  it('SKIP με κανόνα τακτοποίησης όταν το μοντέλο ταιριάζει κανόνα', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(
      completion(
        classificationJson({
          isSupportRequest: false,
          confidence: 0.95,
          skippedRule: 'newsletter',
          skippedRuleConfidence: 0.9,
        }),
      ),
    );

    const execution = await executor.execute(
      request({
        candidateConfig: candidate({ zohoMailSkippedRules: RULES }),
        entry: entry({
          status: 'SKIPPED',
          classification: classificationJson({
            isSupportRequest: false,
            confidence: 0.95,
            skippedRule: 'newsletter',
            skippedRuleConfidence: 0.9,
          }),
        }),
      }),
    );

    expect(execution.changed).toBe(false);
    expect(execution.newDecision?.outcome).toEqual({
      kind: 'SKIP',
      reason: 'NOT_SUPPORT_REQUEST',
    });
  });

  it('παλιά εγγραφή χωρίς ταξινόμηση μετράει ως αλλαγή, με ρητό πεδίο', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    const execution = await executor.execute(
      request({
        entry: entry({ classification: null, status: 'NEEDS_REVIEW' }),
      }),
    );

    expect(execution.changed).toBe(true);
    expect(execution.changedFields).toEqual([
      'classification',
      'decision.kind',
    ]);
  });

  it('δεν συγκρίνει έκβαση όταν το status του μηνύματος δεν είναι απόφαση', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(completion(classificationJson()));

    const execution = await executor.execute(
      request({ entry: entry({ status: 'FAILED' }) }),
    );

    expect(execution.changedFields).toEqual([]);
    expect(execution.changed).toBe(false);
  });
});

// ── Αποτυχίες = δεδομένα του πειράματος ─────────────────────────

describe('ReplayExecutorService — οι αποτυχίες είναι δεδομένα', () => {
  it('απάντηση που δεν περνά το zod γίνεται SCHEMA_MISMATCH, χωρίς exception', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(completion({ isSupportRequest: 'ναι' }));

    const execution = await executor.execute(request());

    expect(execution.error).toBe(REPLAY_ERROR_SCHEMA_MISMATCH);
    expect(execution.newDecision).toBeNull();
    expect(execution.changed).toBe(false);
    expect(execution.changedFields).toEqual([]);
    // Η κλήση **έγινε και χρεώθηκε** — το usage δεν εξαφανίζεται επειδή η
    // απάντηση ήταν άχρηστη.
    expect(execution.usage).toEqual({ inputTokens: 210, outputTokens: 40 });
  });

  it('απάντηση που δεν είναι καν JSON γίνεται SCHEMA_MISMATCH', async () => {
    const { executor, complete } = await createHarness();
    complete.mockResolvedValue(completion('όχι json'));

    const execution = await executor.execute(request());

    expect(execution.error).toBe(REPLAY_ERROR_SCHEMA_MISMATCH);
  });

  it('αποτυχία της κλήσης γίνεται CALL_FAILED χωρίς usage', async () => {
    const { executor, complete } = await createHarness();
    complete.mockRejectedValue(
      Object.assign(new Error('down'), { status: 502 }),
    );

    const execution = await executor.execute(request());

    expect(execution.error).toBe(REPLAY_ERROR_CALL_FAILED);
    expect(execution.newDecision).toBeNull();
    expect(execution.usage).toBeNull();
  });

  it('όταν ανοίξει ο breaker του replay, τα υπόλοιπα μηνύματα αποτυγχάνουν χωρίς κλήση', async () => {
    const { executor, complete } = await createHarness();
    complete.mockRejectedValue(new Error('down'));

    for (
      let attempt = 0;
      attempt < REPLAY_CIRCUIT_BREAKER_FAILURES;
      attempt++
    ) {
      await executor.execute(request());
    }

    const callsBefore = complete.mock.calls.length;
    const execution = await executor.execute(request());

    expect(execution.error).toBe(REPLAY_ERROR_CIRCUIT_OPEN);
    expect(execution.usage).toBeNull();
    expect(complete.mock.calls.length).toBe(callsBefore);
  });
});

// ── Ο breaker είναι δικός του (D34) ─────────────────────────────

describe('ReplayExecutorService — ο circuit breaker είναι ανεξάρτητο instance', () => {
  const classifierSettings = {
    llmSupportConfidenceThreshold: 0.7,
    llmNotSupportConfidenceThreshold: 0.8,
    llmDepartmentConfidenceThreshold: 0.6,
    llmSkippedRuleConfidenceThreshold: 0.6,
    llmCircuitBreakerFailures: 2,
    llmCircuitBreakerCooldownMs: 60_000,
    zohoDeskDepartments: [],
    zohoMailSkippedRules: [],
    zohoDeskPriorities: [],
  } as unknown as LlmClassifierSettings;

  function context(): PipelineContext {
    return {
      zohoMessageId: 'msg-live',
      summary: { fromAddress: 'pelatis@example.com', subject: 'θέμα' },
      settings: { version: 7 },
      redactedText: 'κείμενο λογοκριμένο',
      redactedSubject: 'θέμα λογοκριμένο',
    } as unknown as PipelineContext;
  }

  async function createBoth(): Promise<{
    executor: ReplayExecutorService;
    classifier: LlmClassifierService;
    complete: jest.Mock;
  }> {
    const complete = jest.fn();

    const moduleRef = await Test.createTestingModule({
      providers: [
        ReplayExecutorService,
        LlmClassifierService,
        { provide: OpenRouterClient, useValue: { complete } },
        {
          provide: ClassificationAuditRepository,
          useValue: { append: jest.fn(), findLatestClassification: jest.fn() },
        },
        {
          provide: MetricsService,
          useValue: { recordLlm: jest.fn(), setCircuitBreakerOpen: jest.fn() },
        },
      ],
    }).compile();

    return {
      executor: moduleRef.get(ReplayExecutorService),
      classifier: moduleRef.get(LlmClassifierService),
      complete,
    };
  }

  it('ανοιχτός breaker του replay δεν σταματά τον classifier της παραγωγής', async () => {
    const { executor, classifier, complete } = await createBoth();
    complete.mockRejectedValue(new Error('down'));

    for (
      let attempt = 0;
      attempt < REPLAY_CIRCUIT_BREAKER_FAILURES;
      attempt++
    ) {
      await executor.execute(request());
    }
    expect((await executor.execute(request())).error).toBe(
      REPLAY_ERROR_CIRCUIT_OPEN,
    );

    complete.mockReset();
    complete.mockResolvedValue(completion(classificationJson()));

    const decision = await classifier.classify(context(), classifierSettings);

    expect(complete).toHaveBeenCalledTimes(1);
    expect(decision.kind).toBe('CREATE_TICKET');
  });

  it('ανοιχτός breaker της παραγωγής δεν μπλοκάρει το πείραμα', async () => {
    const { executor, classifier, complete } = await createBoth();
    complete.mockRejectedValue(new Error('down'));

    // Δύο αποτυχίες = το κατώφλι του classifier στα settings πιο πάνω.
    await classifier.classify(context(), classifierSettings);
    await classifier.classify(context(), classifierSettings);

    complete.mockReset();
    complete.mockResolvedValue(completion(classificationJson()));

    const blocked = await classifier.classify(context(), classifierSettings);
    expect(blocked.kind).toBe('NEEDS_REVIEW');
    expect(complete).not.toHaveBeenCalled();

    const execution = await executor.execute(request());

    expect(complete).toHaveBeenCalledTimes(1);
    expect(execution.error).toBeUndefined();
    expect(execution.newDecision?.outcome.kind).toBe('CREATE_TICKET');
  });
});
