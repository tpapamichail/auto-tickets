import { Test } from '@nestjs/testing';
import type {
  DepartmentMapping,
  PriorityMapping,
  ReplayCandidateConfig,
  SkippedRule,
} from '@auto-tickets/shared';

import { PROMPT_VERSION } from '../classification/llm/prompt';
import { SettingsService } from '../config/settings.service';
import type { SettingsSnapshot } from '../config/settings.types';
import { ClassificationAuditRepository } from '../persistence/repositories/classification-audit.repository';
import type {
  ReplayCorpus,
  ReplayCorpusEntry,
} from '../persistence/repositories/classification-audit.repository';
import { ReplayRunRepository } from '../persistence/repositories/replay-run.repository';
import type { CreateReplayRunInput } from '../persistence/repositories/replay-run.repository';
import { REPLAY_QUEUE, REPLAY_QUEUE_NAME } from '../queue/queue.constants';
import {
  REPLAY_MAX_MESSAGES,
  ReplayEmptyCorpusError,
  ReplayRunActiveError,
  ReplayService,
} from './replay.service';

const DEPARTMENTS: DepartmentMapping[] = [
  {
    key: 'support',
    label: 'Υποστήριξη',
    description: 'αιτήματα πελατών',
    zohoDepartmentId: '1',
  },
];
const SKIPPED_RULES: SkippedRule[] = [
  {
    key: 'newsletter',
    label: 'Ενημερωτικά δελτία',
    description: 'ενημερωτικά δελτία',
    disposition: 'move',
    folderId: '9',
    labelId: '',
    markAsRead: true,
  },
];
const PRIORITIES: PriorityMapping[] = [
  {
    key: 'high',
    label: 'Υψηλή',
    description: 'επείγον για τον πελάτη',
    zohoPriority: 'High',
  },
];

/** Το τρέχον snapshot ρυθμίσεων (D17) — μόνο ό,τι διαβάζει το replay. */
function snapshot(overrides: Record<string, unknown> = {}): SettingsSnapshot {
  return {
    openRouterModel: 'production/model',
    openRouterTemperature: 0,
    llmSupportConfidenceThreshold: 0.75,
    llmNotSupportConfidenceThreshold: 0.85,
    llmDepartmentConfidenceThreshold: 0.6,
    llmSkippedRuleConfidenceThreshold: 0.7,
    zohoDeskDepartments: DEPARTMENTS,
    zohoMailSkippedRules: SKIPPED_RULES,
    zohoDeskPriorities: PRIORITIES,
    version: 11,
    ...overrides,
  } as unknown as SettingsSnapshot;
}

function entry(
  zohoMessageId: string,
  overrides: Partial<ReplayCorpusEntry> = {},
): ReplayCorpusEntry {
  return {
    auditId: `audit-${zohoMessageId}`,
    zohoMessageId,
    sentPrompt: 'το κείμενο που έφυγε',
    classification: { isSupportRequest: true },
    inputTokens: 100,
    outputTokens: 20,
    status: 'NEEDS_REVIEW',
    decisionPath: 'LLM',
    ...overrides,
  };
}

function corpus(overrides: Partial<ReplayCorpus> = {}): ReplayCorpus {
  const entries = overrides.entries ?? [entry('msg-1'), entry('msg-2')];
  return {
    matched: overrides.matched ?? entries.length,
    ineligible: overrides.ineligible ?? 0,
    entries,
  };
}

describe('ReplayService (D34, T87)', () => {
  let service: ReplayService;
  let selectReplayCorpus: jest.Mock<Promise<ReplayCorpus>, [unknown]>;
  let create: jest.Mock<Promise<{ _id: string }>, [CreateReplayRunInput]>;
  let incrementCounters: jest.Mock;
  let findActive: jest.Mock;
  let findById: jest.Mock;
  let add: jest.Mock;

  const build = async (
    settings: SettingsSnapshot = snapshot(),
  ): Promise<void> => {
    selectReplayCorpus = jest.fn<Promise<ReplayCorpus>, [unknown]>(() =>
      Promise.resolve(corpus()),
    );
    create = jest.fn<Promise<{ _id: string }>, [CreateReplayRunInput]>(() =>
      Promise.resolve({ _id: 'run-1' }),
    );
    incrementCounters = jest.fn(() => Promise.resolve());
    findActive = jest.fn(() => Promise.resolve(null));
    findById = jest.fn(() => Promise.resolve({ status: 'PENDING' }));
    add = jest.fn(() => Promise.resolve({ id: 'replay-run-1' }));

    const moduleRef = await Test.createTestingModule({
      providers: [
        ReplayService,
        {
          provide: ClassificationAuditRepository,
          useValue: { selectReplayCorpus },
        },
        {
          provide: ReplayRunRepository,
          useValue: { create, incrementCounters, findActive, findById },
        },
        {
          provide: SettingsService,
          useValue: { snapshot: () => Promise.resolve(settings) },
        },
        {
          provide: REPLAY_QUEUE,
          useValue: { add },
        },
      ],
    }).compile();

    service = moduleRef.get(ReplayService);
  };

  beforeEach(async () => {
    await build();
  });

  describe('preview — το κόστος πριν την εκκίνηση', () => {
    it('επιστρέφει matched, eligible και ineligible', async () => {
      selectReplayCorpus.mockResolvedValue(
        corpus({ matched: 5, ineligible: 3, entries: [entry('msg-1')] }),
      );

      await expect(service.preview({}, {})).resolves.toMatchObject({
        matched: 5,
        eligible: 1,
        ineligible: 3,
      });
    });

    it('εκτιμά tokens από το αποθηκευμένο usage των επιλέξιμων', async () => {
      selectReplayCorpus.mockResolvedValue(
        corpus({
          entries: [
            entry('msg-1', { inputTokens: 1000, outputTokens: 100 }),
            entry('msg-2', { inputTokens: 500, outputTokens: 50 }),
          ],
        }),
      );

      const preview = await service.preview({}, {});

      expect(preview.tokenEstimate).toEqual({
        inputTokens: 1500,
        outputTokens: 150,
      });
    });

    it('δεν γράφει τίποτα και δεν βάζει job στην ουρά', async () => {
      await service.preview({}, {});

      expect(create).not.toHaveBeenCalled();
      expect(incrementCounters).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
    });

    it('χωρίς limit ρωτά με το REPLAY_MAX_MESSAGES', async () => {
      await service.preview({}, {});

      expect(selectReplayCorpus).toHaveBeenCalledWith(
        expect.objectContaining({ limit: REPLAY_MAX_MESSAGES }),
      );
    });

    it('περνά τα φίλτρα αυτούσια στο corpus query', async () => {
      const from = new Date('2026-01-01T00:00:00Z');
      const to = new Date('2026-01-31T00:00:00Z');

      await service.preview(
        { from, to, status: 'NEEDS_REVIEW', decisionPath: 'LLM', limit: 10 },
        {},
      );

      expect(selectReplayCorpus).toHaveBeenCalledWith({
        from,
        to,
        status: 'NEEDS_REVIEW',
        decisionPath: 'LLM',
        limit: 10,
      });
    });
  });

  describe('το ψαλίδι του REPLAY_MAX_MESSAGES', () => {
    it('ψαλιδίζει limit πάνω από τη σταθερά — όχι σφάλμα', async () => {
      await service.preview({ limit: REPLAY_MAX_MESSAGES + 1_000 }, {});

      expect(selectReplayCorpus).toHaveBeenCalledWith(
        expect.objectContaining({ limit: REPLAY_MAX_MESSAGES }),
      );
    });

    it('γράφει στο run το ψαλιδισμένο limit, ώστε να φαίνεται τι έτρεξε', async () => {
      await service.create({ limit: 5_000 }, {});

      expect(create.mock.calls[0][0].filters.limit).toBe(REPLAY_MAX_MESSAGES);
    });

    it('αφήνει ανέγγιχτο ένα limit κάτω από τη σταθερά', async () => {
      await service.create({ limit: 12 }, {});

      expect(create.mock.calls[0][0].filters.limit).toBe(12);
    });
  });

  describe('το candidate snapshot (D17 + overrides, per-key)', () => {
    it('χωρίς overrides γράφει ολόκληρο το τρέχον snapshot', async () => {
      await service.create({}, {});

      expect(create.mock.calls[0][0].candidateConfig).toEqual({
        model: 'production/model',
        temperature: 0,
        llmSupportConfidenceThreshold: 0.75,
        llmNotSupportConfidenceThreshold: 0.85,
        llmDepartmentConfidenceThreshold: 0.6,
        llmSkippedRuleConfidenceThreshold: 0.7,
        zohoDeskDepartments: DEPARTMENTS,
        zohoMailSkippedRules: SKIPPED_RULES,
        zohoDeskPriorities: PRIORITIES,
      });
    });

    it('ό,τι στάλθηκε υπερισχύει, ό,τι λείπει κρατά την τρέχουσα τιμή', async () => {
      const overrides: ReplayCandidateConfig = {
        model: 'candidate/model',
        llmSupportConfidenceThreshold: 0.5,
      };

      await service.create({}, overrides);

      const config = create.mock.calls[0][0].candidateConfig;
      expect(config.model).toBe('candidate/model');
      expect(config.llmSupportConfidenceThreshold).toBe(0.5);
      expect(config.temperature).toBe(0);
      expect(config.llmNotSupportConfidenceThreshold).toBe(0.85);
    });

    it('override μίας λίστας δεν σβήνει τις άλλες δύο', async () => {
      const candidateDepartments: DepartmentMapping[] = [
        {
          key: 'sales',
          label: 'Πωλήσεις',
          description: 'προπωλητικά',
          zohoDepartmentId: '2',
        },
      ];

      await service.create({}, { zohoDeskDepartments: candidateDepartments });

      const config = create.mock.calls[0][0].candidateConfig;
      expect(config.zohoDeskDepartments).toEqual(candidateDepartments);
      expect(config.zohoMailSkippedRules).toEqual(SKIPPED_RULES);
      expect(config.zohoDeskPriorities).toEqual(PRIORITIES);
    });

    it('κενή λίστα στα overrides σημαίνει «καμία», όχι «όπως τώρα»', async () => {
      await service.create({}, { zohoDeskDepartments: [] });

      expect(
        create.mock.calls[0][0].candidateConfig.zohoDeskDepartments,
      ).toEqual([]);
    });

    it('temperature 0 στα overrides δεν διαβάζεται ως απουσία (D27)', async () => {
      await build(snapshot({ openRouterTemperature: 0.7 }));

      await service.create({}, { temperature: 0 });

      expect(create.mock.calls[0][0].candidateConfig.temperature).toBe(0);
    });

    it('γράφει το prompt/settings version της παραγωγής τη στιγμή του run', async () => {
      await service.create({}, {});

      expect(create.mock.calls[0][0].promptVersion).toBe(PROMPT_VERSION);
      expect(create.mock.calls[0][0].settingsVersion).toBe(11);
    });

    it('το snapshot αντιγράφεται: αλλαγή του candidate config δεν αγγίζει τις ρυθμίσεις', async () => {
      await service.create({}, {});

      const config = create.mock.calls[0][0].candidateConfig;
      config.zohoDeskDepartments.push({
        key: 'x',
        label: 'x',
        description: 'x',
        zohoDepartmentId: 'x',
      });

      expect(DEPARTMENTS).toHaveLength(1);
    });
  });

  describe('create — το run και η ουρά', () => {
    it('γράφει τους μετρητές του preview πάνω στο νέο run', async () => {
      selectReplayCorpus.mockResolvedValue(
        corpus({
          matched: 9,
          ineligible: 4,
          entries: [entry('a'), entry('b')],
        }),
      );

      await service.create({}, {});

      expect(incrementCounters).toHaveBeenCalledWith('run-1', {
        matched: 9,
        eligible: 2,
        ineligible: 4,
      });
    });

    it('βάζει το job στην ουρά replay, με jobId ανά run', async () => {
      await service.create({}, {});

      expect(add).toHaveBeenCalledWith(
        REPLAY_QUEUE_NAME,
        { runId: 'run-1' },
        { jobId: 'replay-run-1' },
      );
    });

    it('δεν αγγίζει ποτέ την ουρά του triage', async () => {
      await service.create({}, {});

      const [queueOrJobName] = add.mock.calls[0] as string[];
      expect(queueOrJobName).not.toBe('triage');
    });

    it('επιστρέφει το id και το αποθηκευμένο run', async () => {
      findById.mockResolvedValue({ status: 'PENDING', settingsVersion: 11 });

      await expect(service.create({}, {})).resolves.toEqual({
        id: 'run-1',
        run: { status: 'PENDING', settingsVersion: 11 },
      });
    });

    it('βάζει το job **αφού** γραφτούν οι μετρητές — ο worker δεν προλαβαίνει άδειο run', async () => {
      const order: string[] = [];
      incrementCounters.mockImplementation(() => {
        order.push('counters');
        return Promise.resolve();
      });
      add.mockImplementation(() => {
        order.push('queue');
        return Promise.resolve({ id: 'replay-run-1' });
      });

      await service.create({}, {});

      expect(order).toEqual(['counters', 'queue']);
    });
  });

  describe('πότε δεν ξεκινά run', () => {
    it('χωρίς κανένα επιλέξιμο μήνυμα δεν δημιουργείται run', async () => {
      selectReplayCorpus.mockResolvedValue(
        corpus({ matched: 4, ineligible: 4, entries: [] }),
      );

      await expect(service.create({}, {})).rejects.toBeInstanceOf(
        ReplayEmptyCorpusError,
      );
      expect(create).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
    });

    it('με ενεργό run απορρίπτεται, με το id του ενεργού', async () => {
      findActive.mockResolvedValue({
        _id: 'run-ήδη-τρέχει',
        status: 'RUNNING',
      });

      await expect(service.create({}, {})).rejects.toMatchObject({
        name: 'ReplayRunActiveError',
        activeRunId: 'run-ήδη-τρέχει',
      });
      expect(create).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
    });

    it('ο έλεγχος ενεργού run γίνεται και όταν τα φίλτρα δίνουν corpus', async () => {
      findActive.mockResolvedValue({ _id: 'run-2', status: 'PENDING' });

      await expect(service.create({}, {})).rejects.toBeInstanceOf(
        ReplayRunActiveError,
      );
    });

    it('το preview δεν εμποδίζεται από ενεργό run — είναι ανάγνωση', async () => {
      findActive.mockResolvedValue({ _id: 'run-2', status: 'RUNNING' });

      await expect(service.preview({}, {})).resolves.toMatchObject({
        eligible: 2,
      });
    });
  });
});
