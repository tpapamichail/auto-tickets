import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { ReplayPreviewResponse } from '@auto-tickets/shared';

import { OpenRouterClient } from '../classification/llm/openrouter.client';
import { AppConfigService } from '../config/app-config.service';
import { SETTINGS_DEFINITION } from '../config/settings.schema';
import { ReplayResultRepository } from '../persistence/repositories/replay-result.repository';
import type { ReplayResultWithMessage } from '../persistence/repositories/replay-result.repository';
import { ReplayRunRepository } from '../persistence/repositories/replay-run.repository';
import type { ReplayRunWithId } from '../persistence/repositories/replay-run.repository';
import {
  ReplayEmptyCorpusError,
  ReplayRunActiveError,
  ReplayService,
} from '../replay/replay.service';
import { BearerGuard } from './bearer.guard';
import { ReplayController } from './replay.controller';

const RUN_ID = '507f1f77bcf86cd799439011';
const RESULT_ID = '507f191e810c19729de860ea';

const preview: ReplayPreviewResponse = {
  matched: 12,
  eligible: 10,
  ineligible: 2,
  tokenEstimate: { inputTokens: 9_000, outputTokens: 800 },
};

function run(overrides: Record<string, unknown> = {}): ReplayRunWithId {
  return {
    _id: new Types.ObjectId(RUN_ID),
    filters: {
      from: new Date('2026-01-01T00:00:00.000Z'),
      to: new Date('2026-02-01T00:00:00.000Z'),
      status: 'TICKETED',
      limit: 500,
    },
    candidateConfig: {
      model: 'candidate/model',
      temperature: 0,
      llmSupportConfidenceThreshold: 0.75,
      llmNotSupportConfidenceThreshold: 0.85,
      llmDepartmentConfidenceThreshold: 0.7,
      llmSkippedRuleConfidenceThreshold: 0.7,
      zohoDeskDepartments: [],
      zohoMailSkippedRules: [],
      zohoDeskPriorities: [],
    },
    counters: {
      matched: 12,
      eligible: 10,
      ineligible: 2,
      processed: 4,
      changed: 1,
      failed: 0,
    },
    status: 'RUNNING',
    promptVersion: 'v3',
    settingsVersion: 11,
    createdAt: new Date('2026-03-01T10:00:00.000Z'),
    updatedAt: new Date('2026-03-01T10:05:00.000Z'),
    ...overrides,
  } as unknown as ReplayRunWithId;
}

function result(
  overrides: Record<string, unknown> = {},
): ReplayResultWithMessage {
  return {
    _id: new Types.ObjectId(RESULT_ID),
    runId: RUN_ID,
    auditId: 'audit-1',
    zohoMessageId: 'msg-1',
    oldDecision: {
      classification: { isSupportRequest: true, confidence: 0.6 },
      status: 'NEEDS_REVIEW',
      decisionPath: 'LLM',
    },
    newDecision: {
      classification: { isSupportRequest: true, confidence: 0.95 },
      outcome: { kind: 'CREATE_TICKET' },
    },
    changed: true,
    changedFields: ['confidence', 'decision.kind'],
    usage: { inputTokens: 900, outputTokens: 70 },
    createdAt: new Date('2026-03-01T10:01:00.000Z'),
    message: {
      subject: 'Δεν ανοίγει το site μου',
      fromAddress: 'pelatis@example.com',
      receivedTime: new Date('2026-01-15T08:00:00.000Z'),
    },
    ...overrides,
  } as unknown as ReplayResultWithMessage;
}

describe('ReplayController', () => {
  let controller: ReplayController;
  let replay: {
    preview: jest.Mock;
    create: jest.Mock;
  };
  let runs: { findById: jest.Mock; list: jest.Mock };
  let results: { list: jest.Mock };
  let openRouter: { verifyModelSupportsStructuredOutputs: jest.Mock };

  beforeEach(async () => {
    replay = {
      preview: jest.fn().mockResolvedValue(preview),
      create: jest.fn().mockResolvedValue({ id: RUN_ID, run: run() }),
    };
    runs = {
      findById: jest.fn().mockResolvedValue(run()),
      list: jest.fn().mockResolvedValue({ items: [run()], total: 1 }),
    };
    results = {
      list: jest.fn().mockResolvedValue({ items: [result()], total: 1 }),
    };
    openRouter = {
      verifyModelSupportsStructuredOutputs: jest
        .fn()
        .mockResolvedValue({ supported: true }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [ReplayController],
      providers: [
        BearerGuard,
        { provide: ReplayService, useValue: replay },
        { provide: ReplayRunRepository, useValue: runs },
        { provide: ReplayResultRepository, useValue: results },
        { provide: OpenRouterClient, useValue: openRouter },
        {
          provide: AppConfigService,
          useValue: { adminBearerToken: 'token-0123456789' },
        },
      ],
    }).compile();

    controller = moduleRef.get(ReplayController);
  });

  describe('POST /admin/replay/preview', () => {
    it('επιστρέφει τους μετρητές και την εκτίμηση tokens του service', async () => {
      await expect(
        controller.preview({ filters: {}, overrides: {} }),
      ).resolves.toEqual(preview);
    });

    it('μεταφράζει τις ISO ημερομηνίες των φίλτρων σε Date', async () => {
      await controller.preview({
        filters: {
          from: '2026-01-01T00:00:00.000Z',
          to: '2026-02-01T00:00:00.000Z',
          status: 'TICKETED',
          decisionPath: 'LLM',
          limit: 50,
        },
        overrides: { temperature: 0.4 },
      });

      expect(replay.preview).toHaveBeenCalledWith(
        {
          from: new Date('2026-01-01T00:00:00.000Z'),
          to: new Date('2026-02-01T00:00:00.000Z'),
          status: 'TICKETED',
          decisionPath: 'LLM',
          limit: 50,
        },
        { temperature: 0.4 },
      );
    });

    it('απορρίπτει άγνωστο φίλτρο με 422', async () => {
      await expect(
        controller.preview({ filters: { onoma: 'x' }, overrides: {} }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    /** Το preview αφορά **αυτό** το πείραμα — ίδιοι κανόνες με το create. */
    it('απορρίπτει άγνωστο override με 422', async () => {
      await expect(
        controller.preview({ filters: {}, overrides: { agnosto: 1 } }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(replay.preview).not.toHaveBeenCalled();
    });
  });

  describe('POST /admin/replay — validation του candidate config', () => {
    const errorsOf = async (
      body: unknown,
    ): Promise<{ param: string; message: string }[]> => {
      try {
        await controller.create(body);
      } catch (error) {
        const response = (error as UnprocessableEntityException).getResponse();
        return (response as { errors: { param: string; message: string }[] })
          .errors;
      }
      throw new Error('περίμενα σφάλμα validation');
    };

    it('απορρίπτει άγνωστο κλειδί override με 422', async () => {
      const errors = await errorsOf({
        filters: {},
        overrides: { promptVersion: 'v9' },
      });

      expect(errors).toHaveLength(1);
      expect(errors[0].param).toBe('overrides.promptVersion');
      expect(errors[0].message).toContain('δεν είναι γνωστή ρύθμιση');
      expect(replay.create).not.toHaveBeenCalled();
    });

    /**
     * Acceptance του T89: ίδιοι κανόνες, **ίδιο μήνυμα** με το PUT settings —
     * ο έλεγχος δεν ξαναγράφεται, καλείται.
     */
    it('απορρίπτει θερμοκρασία εκτός εύρους με το μήνυμα του PUT settings', async () => {
      const expected =
        SETTINGS_DEFINITION.openRouterTemperature.schema.safeParse(5);
      expect(expected.success).toBe(false);

      const errors = await errorsOf({
        filters: {},
        overrides: { temperature: 5 },
      });

      expect(errors).toEqual([
        {
          param: 'overrides.temperature',
          message: expected.success ? '' : expected.error.issues[0].message,
        },
      ]);
    });

    it('απορρίπτει κατώφλι εκτός εύρους με το μήνυμα του PUT settings', async () => {
      const expected =
        SETTINGS_DEFINITION.llmSupportConfidenceThreshold.schema.safeParse(2);
      expect(expected.success).toBe(false);

      const errors = await errorsOf({
        filters: {},
        overrides: { llmSupportConfidenceThreshold: 2 },
      });

      expect(errors[0]).toEqual({
        param: 'overrides.llmSupportConfidenceThreshold',
        message: expected.success ? '' : expected.error.issues[0].message,
      });
    });

    it('αναφέρει όλα τα σφάλματα μαζί', async () => {
      const errors = await errorsOf({
        filters: { limit: 0 },
        overrides: { temperature: 5, agnosto: 1 },
      });

      expect(errors.map((error) => error.param).sort()).toEqual([
        'filters.limit',
        'overrides.agnosto',
        'overrides.temperature',
      ]);
    });

    /**
     * D34/T87: το `limit` ψαλιδίζεται από το `REPLAY_MAX_MESSAGES`, δεν
     * απορρίπτεται — ένα `422` εδώ θα άλλαζε τη συμπεριφορά από άλλη πόρτα.
     */
    it('δέχεται limit πάνω από το όριο — το ψαλίδισμα ανήκει στον service', async () => {
      await controller.create({ filters: { limit: 5000 }, overrides: {} });

      expect(replay.create).toHaveBeenCalledWith({ limit: 5000 }, {});
    });

    it('απορρίπτει σώμα που δεν είναι αντικείμενο', async () => {
      await expect(controller.create('όχι JSON')).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
    });
  });

  describe('POST /admin/replay — ο έλεγχος structured_outputs (D10)', () => {
    it('απορρίπτει μοντέλο χωρίς structured outputs με 422 και ρητή αιτία', async () => {
      openRouter.verifyModelSupportsStructuredOutputs.mockResolvedValue({
        supported: false,
        reason: 'unsupported',
        detail: 'Το μοντέλο "kako/model" δεν υποστηρίζει structured_outputs.',
      });

      await expect(
        controller.create({ filters: {}, overrides: { model: 'kako/model' } }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(replay.create).not.toHaveBeenCalled();
    });

    it('απορρίπτει μοντέλο που δεν υπάρχει στο OpenRouter', async () => {
      openRouter.verifyModelSupportsStructuredOutputs.mockResolvedValue({
        supported: false,
        reason: 'unknown-model',
        detail: 'Το μοντέλο "den/yparxei" δεν βρέθηκε.',
      });

      await expect(
        controller.create({ filters: {}, overrides: { model: 'den/yparxei' } }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    /** D19: μπλοκάρει μόνο το βέβαιο «όχι». */
    it('προχωρά όταν το OpenRouter δεν απαντά (unreachable)', async () => {
      openRouter.verifyModelSupportsStructuredOutputs.mockResolvedValue({
        supported: false,
        reason: 'unreachable',
        detail: 'Το OpenRouter δεν απάντησε.',
      });

      await expect(
        controller.create({
          filters: {},
          overrides: { model: 'candidate/model' },
        }),
      ).resolves.toMatchObject({ id: RUN_ID });
      expect(replay.create).toHaveBeenCalled();
    });

    it('δεν ρωτά το OpenRouter όταν δεν αλλάζει μοντέλο', async () => {
      await controller.create({ filters: {}, overrides: { temperature: 0.2 } });

      expect(
        openRouter.verifyModelSupportsStructuredOutputs,
      ).not.toHaveBeenCalled();
    });
  });

  describe('POST /admin/replay — σημασιολογία σφαλμάτων', () => {
    it('γίνεται 409 με το id του ενεργού run', async () => {
      replay.create.mockRejectedValue(new ReplayRunActiveError('run-energo'));

      try {
        await controller.create({ filters: {}, overrides: {} });
        throw new Error('περίμενα 409');
      } catch (error) {
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          statusCode: 409,
          activeRunId: 'run-energo',
        });
      }
    });

    it('γίνεται 422 όταν κανένα μήνυμα δεν είναι αναπαράξιμο', async () => {
      replay.create.mockRejectedValue(
        new ReplayEmptyCorpusError({ matched: 3, ineligible: 3 }),
      );

      try {
        await controller.create({ filters: {}, overrides: {} });
        throw new Error('περίμενα 422');
      } catch (error) {
        expect(error).toBeInstanceOf(UnprocessableEntityException);
        const body = (error as UnprocessableEntityException).getResponse() as {
          statusCode: number;
          message: string;
        };
        expect(body.statusCode).toBe(422);
        expect(body.message).toContain('Κανένα αναπαράξιμο μήνυμα');
      }
    });
  });

  describe('POST /admin/replay — το σχήμα της απάντησης', () => {
    it('επιστρέφει το run με id και ISO ημερομηνίες', async () => {
      const created = await controller.create({ filters: {}, overrides: {} });

      expect(created).toEqual({
        id: RUN_ID,
        filters: {
          from: '2026-01-01T00:00:00.000Z',
          to: '2026-02-01T00:00:00.000Z',
          status: 'TICKETED',
          limit: 500,
        },
        candidateConfig: run().candidateConfig,
        counters: run().counters,
        status: 'RUNNING',
        promptVersion: 'v3',
        settingsVersion: 11,
        createdAt: '2026-03-01T10:00:00.000Z',
        updatedAt: '2026-03-01T10:05:00.000Z',
      });
    });
  });

  describe('GET /admin/replay', () => {
    it('σελιδοποιεί με τις προεπιλογές', async () => {
      const view = await controller.list({});

      expect(runs.list).toHaveBeenCalledWith(1, 25);
      expect(view).toMatchObject({ total: 1, page: 1, pageSize: 25 });
      expect(view.items[0].id).toBe(RUN_ID);
    });

    it('δέχεται page και pageSize', async () => {
      await controller.list({ page: '3', pageSize: '10' });

      expect(runs.list).toHaveBeenCalledWith(3, 10);
    });

    it('απορρίπτει pageSize πάνω από το όριο με 422', async () => {
      await expect(controller.list({ pageSize: '500' })).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
    });
  });

  describe('GET /admin/replay/:id', () => {
    it('επιστρέφει το run με τους μετρητές του', async () => {
      const view = await controller.detail(RUN_ID);

      expect(view.id).toBe(RUN_ID);
      expect(view.counters.processed).toBe(4);
    });

    it('γίνεται 404 σε άγνωστο id', async () => {
      runs.findById.mockResolvedValue(null);

      await expect(controller.detail(RUN_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    /** Ένα id που δεν είναι καν ObjectId δεν επιτρέπεται να γίνει 500. */
    it('γίνεται 404 σε id που δεν είναι ObjectId', async () => {
      await expect(controller.detail('den-einai-id')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(runs.findById).not.toHaveBeenCalled();
    });
  });

  describe('GET /admin/replay/:id/results', () => {
    it('σελιδοποιεί χωρίς φίλτρο όταν λείπει το changed', async () => {
      await controller.results(RUN_ID, {});

      expect(results.list).toHaveBeenCalledWith({
        runId: RUN_ID,
        page: 1,
        pageSize: 25,
      });
    });

    it('φιλτράρει με changed=true', async () => {
      await controller.results(RUN_ID, { changed: 'true' });

      expect(results.list).toHaveBeenCalledWith({
        runId: RUN_ID,
        changed: true,
        page: 1,
        pageSize: 25,
      });
    });

    it('φιλτράρει με changed=false', async () => {
      await controller.results(RUN_ID, { changed: 'false' });

      expect(results.list).toHaveBeenCalledWith(
        expect.objectContaining({ changed: false }),
      );
    });

    it('το changed=all σημαίνει χωρίς φίλτρο', async () => {
      await controller.results(RUN_ID, { changed: 'all' });

      expect(results.list).toHaveBeenCalledWith({
        runId: RUN_ID,
        page: 1,
        pageSize: 25,
      });
    });

    it('απορρίπτει άγνωστη τιμή του changed με 422', async () => {
      await expect(
        controller.results(RUN_ID, { changed: 'isws' }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    });

    it('γίνεται 404 όταν το run δεν υπάρχει', async () => {
      runs.findById.mockResolvedValue(null);

      await expect(controller.results(RUN_ID, {})).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(results.list).not.toHaveBeenCalled();
    });

    /**
     * D34: το `sentPrompt` **δεν** φεύγει από εδώ — το UI που θέλει να το δει
     * έχει το audit view του μηνύματος (T73), και εδώ υπάρχει το `auditId`.
     */
    it('δίνει whitelist πεδίων, με το μήνυμα και χωρίς sentPrompt', async () => {
      const view = await controller.results(RUN_ID, {});

      expect(view.items[0]).toEqual({
        id: RESULT_ID,
        runId: RUN_ID,
        auditId: 'audit-1',
        zohoMessageId: 'msg-1',
        oldDecision: {
          classification: { isSupportRequest: true, confidence: 0.6 },
          status: 'NEEDS_REVIEW',
          decisionPath: 'LLM',
        },
        newDecision: {
          classification: { isSupportRequest: true, confidence: 0.95 },
          outcome: { kind: 'CREATE_TICKET' },
        },
        changed: true,
        changedFields: ['confidence', 'decision.kind'],
        usage: { inputTokens: 900, outputTokens: 70 },
        createdAt: '2026-03-01T10:01:00.000Z',
        message: {
          subject: 'Δεν ανοίγει το site μου',
          fromAddress: 'pelatis@example.com',
          receivedTime: '2026-01-15T08:00:00.000Z',
        },
      });
    });

    it('δίνει null message όταν το μήνυμα δεν υπάρχει πια', async () => {
      results.list.mockResolvedValue({
        items: [result({ message: null })],
        total: 1,
      });

      const view = await controller.results(RUN_ID, {});

      expect(view.items[0].message).toBeNull();
    });

    it('κρατά το error και το κενό newDecision ενός αποτυχημένου μηνύματος', async () => {
      results.list.mockResolvedValue({
        items: [
          result({
            newDecision: null,
            changed: false,
            changedFields: [],
            usage: null,
            error: 'SCHEMA_MISMATCH',
          }),
        ],
        total: 1,
      });

      const view = await controller.results(RUN_ID, {});

      expect(view.items[0]).toMatchObject({
        newDecision: null,
        usage: null,
        error: 'SCHEMA_MISMATCH',
      });
    });
  });
});
