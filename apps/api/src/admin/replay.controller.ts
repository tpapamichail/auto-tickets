import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import { Types } from 'mongoose';
import type {
  ReplayCandidateConfig,
  ReplayPreviewResponse,
  ReplayResultView,
  ReplayResultsView,
  ReplayRun as ReplayRunView,
  ReplayRunDetailView,
  ReplayRunListView,
} from '@auto-tickets/shared';

import { OpenRouterClient } from '../classification/llm/openrouter.client';
import { ReplayResultRepository } from '../persistence/repositories/replay-result.repository';
import type { ReplayResultWithMessage } from '../persistence/repositories/replay-result.repository';
import { ReplayRunRepository } from '../persistence/repositories/replay-run.repository';
import type { ReplayRun } from '../persistence/schemas/replay-run.schema';
import {
  ReplayEmptyCorpusError,
  ReplayRunActiveError,
  ReplayService,
} from '../replay/replay.service';
import {
  parseReplayResultsQuery,
  parseReplayRunListQuery,
  parseReplayRunRequest,
} from './dto/replay-request.dto';
import { BearerGuard } from './bearer.guard';

/**
 * Το admin API του replay lab (D34, T89): προεπισκόπηση, δημιουργία run,
 * λίστα, λεπτομέρεια, σελιδοποιημένα αποτελέσματα.
 *
 * **Λεπτό στρώμα HTTP.** Ό,τι δεν είναι validation ή mapping ζει στον
 * `ReplayService` (T87): το «ένα πείραμα τη φορά», το ψαλίδισμα του `limit`,
 * η επίλυση του candidate config, η ουρά. Εδώ γίνεται μόνο η μετάφραση σε
 * HTTP — και ο ένας έλεγχος που **πρέπει** να προηγηθεί κάθε δαπάνης:
 *
 * ── Οι τρεις κανόνες που το ορίζουν ──────────────────────────────────
 * 1. **Το candidate config επικυρώνεται με τους ίδιους ελέγχους του PUT
 *    settings** (D19, per-key), με **πρώτο** τον έλεγχο `structured_outputs`
 *    του D10: ένα μοντέλο χωρίς structured outputs θα παρήγαγε 500 zod
 *    failures — και θα τα χρέωνε κιόλας. Ο έλεγχος γίνεται μόνο στο create:
 *    το preview καλείται ξανά και ξανά καθώς ο χειριστής παίζει με τα φίλτρα,
 *    και μια κλήση δικτύου ανά προεπισκόπηση δεν αγοράζει τίποτα — τα χρήματα
 *    ξοδεύονται στο create.
 * 2. **Καμία επιστροφή `sentPrompt`** (D34). Τα results δίνουν `auditId` και
 *    `zohoMessageId`· όποιος θέλει το κείμενο έχει το audit view του T73.
 *    Η μετάφραση είναι **whitelist πεδίων**, όχι spread του lean document.
 * 3. **Σελιδοποίηση πάντα server-side** (D23) — ποτέ «φέρε τα όλα». Ένα run
 *    έχει έως `REPLAY_MAX_MESSAGES` αποτελέσματα και το UI δείχνει σελίδες.
 *
 * Δεν υπάρχει `DELETE`: η διαγραφή runs είναι μελλοντική απόφαση (T86) — και
 * ένα run που σβήνεται παίρνει μαζί του την απόδειξη του πειράματος.
 */
@UseGuards(BearerGuard)
@Controller('admin/replay')
export class ReplayController {
  private readonly logger = new Logger(ReplayController.name);

  constructor(
    private readonly replay: ReplayService,
    private readonly runRepository: ReplayRunRepository,
    private readonly resultRepository: ReplayResultRepository,
    private readonly openRouter: OpenRouterClient,
  ) {}

  /**
   * «Τι θα κοστίσει;» (D34) — καμία εγγραφή, καμία κλήση στο μοντέλο. Το
   * validation είναι το **ίδιο** με του create: μια προεπισκόπηση που δέχεται
   * config το οποίο το create θα απέρριπτε δεν προεπισκοπεί τίποτα.
   */
  @Post('preview')
  // `200`, όχι το προεπιλεγμένο `201` του Nest: η προεπισκόπηση δεν
  // δημιουργεί τίποτα — είναι ανάγνωση που τυχαίνει να έχει σώμα.
  @HttpCode(HttpStatus.OK)
  async preview(@Body() body: unknown): Promise<ReplayPreviewResponse> {
    const { filters, overrides } = parseReplayRunRequest(body);
    return this.replay.preview(filters, overrides);
  }

  @Post()
  async create(@Body() body: unknown): Promise<ReplayRunDetailView> {
    const { filters, overrides } = parseReplayRunRequest(body);
    await this.checkModel(overrides);

    try {
      const created = await this.replay.create(filters, overrides);
      return toRunView(created.id, created.run);
    } catch (error) {
      // Ένα πείραμα τη φορά (D34): το concurrency 1 της ουράς γίνεται
      // συμβόλαιο του API, αλλιώς τα runs στοιβάζονται σιωπηλά. Το id του
      // ενεργού run φεύγει μαζί, ώστε το UI να δείχνει πού να κοιτάξει.
      if (error instanceof ReplayRunActiveError) {
        throw new ConflictException({
          statusCode: 409,
          message: error.message,
          activeRunId: error.activeRunId,
        });
      }

      // Μηδέν επιλέξιμα δεν είναι κενό run που ολοκληρώνεται αμέσως ως
      // επιτυχία — είναι ακριβώς το ψέμα που το D34 απαγορεύει.
      if (error instanceof ReplayEmptyCorpusError) {
        throw new UnprocessableEntityException({
          statusCode: 422,
          message: error.message,
        });
      }

      throw error;
    }
  }

  @Get()
  async list(
    @Query() query: Record<string, unknown>,
  ): Promise<ReplayRunListView> {
    const { page, pageSize } = parseReplayRunListQuery(query);
    const found = await this.runRepository.list(page, pageSize);

    return {
      items: found.items.map((run) => toRunView(String(run._id), run)),
      total: found.total,
      page,
      pageSize,
    };
  }

  @Get(':id')
  async detail(@Param('id') id: string): Promise<ReplayRunDetailView> {
    return toRunView(id, await this.requireRun(id));
  }

  @Get(':id/results')
  async results(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ): Promise<ReplayResultsView> {
    const { changed, page, pageSize } = parseReplayResultsQuery(query);
    // Πρώτα το run: μια κενή λίστα αποτελεσμάτων για ανύπαρκτο run διαβάζεται
    // ως «το πείραμα δεν βρήκε τίποτα», που είναι άλλη πληροφορία.
    await this.requireRun(id);

    const found = await this.resultRepository.list({
      runId: id,
      ...(changed !== undefined ? { changed } : {}),
      page,
      pageSize,
    });

    return {
      items: found.items.map(toResultView),
      total: found.total,
      page,
      pageSize,
    };
  }

  /**
   * Ο έλεγχος του D10, μόνο όταν το πείραμα **αλλάζει** μοντέλο: το μοντέλο
   * της παραγωγής το έχει ήδη περάσει (PUT settings, boot check).
   *
   * D19 — μπλοκάρει μόνο το βέβαιο «όχι»: `unreachable` σημαίνει ότι ο έλεγχος
   * δεν έγινε, όχι ότι απέτυχε. Το run προχωρά με σημείωση· η εναλλακτική θα
   * ήταν ένα πείραμα να μπλοκάρεται επειδή το OpenRouter είχε ένα timeout.
   */
  private async checkModel(overrides: ReplayCandidateConfig): Promise<void> {
    const model = overrides.model;
    if (model === undefined) {
      return;
    }

    const verification =
      await this.openRouter.verifyModelSupportsStructuredOutputs(model);

    if (verification.supported) {
      return;
    }

    if (verification.reason === 'unreachable') {
      this.logger.warn(
        `Ο έλεγχος του υποψήφιου μοντέλου δεν ολοκληρώθηκε πριν το run: ${verification.detail}`,
      );
      return;
    }

    throw new UnprocessableEntityException({
      statusCode: 422,
      message: 'Το υποψήφιο μοντέλο δεν μπορεί να τρέξει το πείραμα.',
      errors: [{ param: 'overrides.model', message: verification.detail }],
    });
  }

  /**
   * Το run ή `404`. Ένα id που δεν είναι καν `ObjectId` γίνεται κι αυτό `404`
   * και όχι `500`: η ερώτηση «υπάρχει αυτό το πείραμα;» έχει την ίδια απάντηση
   * — απλώς το ξέρουμε χωρίς να ρωτήσουμε τη Mongo.
   */
  private async requireRun(id: string): Promise<ReplayRun> {
    const run = Types.ObjectId.isValid(id)
      ? await this.runRepository.findById(id)
      : null;

    if (run === null) {
      throw new NotFoundException(`Δεν υπάρχει πείραμα replay με id "${id}".`);
    }

    return run;
  }
}

/** ISO ή `null` — ποτέ `Date` στο wire (κανόνας του `@auto-tickets/shared`). */
function isoOf(value: Date | undefined | null): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

/**
 * Το έγγραφο → το run του wire. **Whitelist πεδίων**: ό,τι δεν είναι εδώ δεν
 * φεύγει, ακόμη κι αν βρεθεί στη βάση.
 *
 * Το `id` έρχεται χωριστά γιατί έχει δύο πηγές — το `_id` της λίστας και το
 * id που μόλις δημιούργησε ο service.
 */
function toRunView(id: string, run: ReplayRun): ReplayRunView {
  const filters = run.filters;
  const from = isoOf(filters.from);
  const to = isoOf(filters.to);

  return {
    id,
    filters: {
      ...(from !== null ? { from } : {}),
      ...(to !== null ? { to } : {}),
      ...(filters.status !== undefined ? { status: filters.status } : {}),
      ...(filters.decisionPath !== undefined
        ? { decisionPath: filters.decisionPath }
        : {}),
      limit: filters.limit,
    },
    candidateConfig: run.candidateConfig,
    counters: run.counters,
    status: run.status,
    ...(run.error !== undefined && run.error !== null
      ? { error: run.error }
      : {}),
    promptVersion: run.promptVersion,
    settingsVersion: run.settingsVersion,
    createdAt: isoOf(run.createdAt) ?? '',
    updatedAt: isoOf(run.updatedAt) ?? '',
  };
}

/**
 * Το έγγραφο → μία γραμμή diff. Whitelist, και **χωρίς κανένα κείμενο
 * prompt**: το `replay_results` δεν το αποθηκεύει (D34) και τίποτα εδώ δεν το
 * προσθέτει — το `auditId` είναι ο σύνδεσμος προς το audit view (T73).
 */
function toResultView(result: ReplayResultWithMessage): ReplayResultView {
  const message = result.message;

  return {
    id: String(result._id),
    runId: result.runId,
    auditId: result.auditId,
    zohoMessageId: result.zohoMessageId,
    oldDecision: {
      classification: result.oldDecision.classification,
      status: result.oldDecision.status,
      decisionPath: result.oldDecision.decisionPath,
    },
    newDecision:
      result.newDecision === null || result.newDecision === undefined
        ? null
        : {
            classification: result.newDecision.classification,
            outcome: {
              kind: result.newDecision.outcome.kind,
              ...(result.newDecision.outcome.reason !== undefined
                ? { reason: result.newDecision.outcome.reason }
                : {}),
            },
          },
    changed: result.changed,
    changedFields: result.changedFields,
    usage:
      result.usage === null || result.usage === undefined
        ? null
        : {
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
          },
    ...(result.error !== undefined && result.error !== null
      ? { error: result.error }
      : {}),
    createdAt: isoOf(result.createdAt) ?? '',
    message:
      message === null || message === undefined
        ? null
        : {
            subject: message.subject,
            fromAddress: message.fromAddress,
            receivedTime: isoOf(message.receivedTime),
          },
  };
}
