import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import {
  DECISION_PATHS,
  MESSAGE_LIST_DEFAULT_PAGE_SIZE,
  MESSAGE_LIST_MAX_PAGE_SIZE,
  PROCESSED_MESSAGE_STATUSES,
  STATS_DEFAULT_HOURS,
  STATS_MAX_HOURS,
} from '@auto-tickets/shared';
import type {
  AdminQueryErrorBody,
  ClassificationAuditView,
  MessageDecisionSummary,
  MessageListView,
  ProcessedMessageDetail,
  ProcessedMessageListItem,
  QueryParamError,
  StatsView,
} from '@auto-tickets/shared';

import { ClassificationAuditRepository } from '../persistence/repositories/classification-audit.repository';
import {
  ProcessedMessageRepository,
  toOperatorActions,
} from '../persistence/repositories/processed-message.repository';
import type { MessageListFilter } from '../persistence/repositories/processed-message.repository';
import type { ClassificationAudit } from '../persistence/schemas/classification-audit.schema';
import type { ProcessedMessage } from '../persistence/schemas/processed-message.schema';
import { BearerGuard } from './bearer.guard';
import { StatsService } from './stats.service';

/**
 * Τα enums του συμβολαίου, ως zod. Η λίστα έρχεται από το
 * `@auto-tickets/shared` (T41): μία πηγή για Mongo, API και UI.
 */
const statusSchema = z.enum(PROCESSED_MESSAGE_STATUSES);
const decisionPathSchema = z.enum(DECISION_PATHS);

/**
 * **Ό,τι δεν καταλαβαίνουμε γίνεται `422`, ποτέ σιωπηλή αγνόηση.** Μια λίστα
 * «όλων» που ο χρήστης νόμιζε φιλτραρισμένη είναι χειρότερη από ένα σφάλμα:
 * θα διάβαζε «δεν υπάρχει τίποτα σε NEEDS_REVIEW» από μια σελίδα που στην
 * πραγματικότητα δεν φιλτράρισε τίποτα.
 *
 * `422` και όχι `400`: το query είναι συντακτικά σωστό — ζητά κάτι που δεν
 * υπάρχει. Ίδιος κωδικός με το βήμα 2 του `PUT /admin/settings` (T31), όπου
 * ισχύει το ίδιο σκεπτικό.
 */
function unprocessable(errors: readonly QueryParamError[]): never {
  throw new UnprocessableEntityException({
    statusCode: 422,
    message: 'Οι παράμετροι αναζήτησης δεν είναι έγκυρες.',
    errors,
  } satisfies AdminQueryErrorBody);
}

/** `?x=a&x=b` δίνει array· κρατάμε μόνο απλές τιμές κειμένου. */
function stringOf(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function parseEnum<Value extends string>(
  schema: z.ZodType<Value>,
  raw: unknown,
  param: string,
  allowed: readonly string[],
  errors: QueryParamError[],
): Value | undefined {
  const value = stringOf(raw);
  if (value === undefined) {
    if (raw !== undefined && raw !== '') {
      errors.push({ param, message: 'πρέπει να είναι κείμενο' });
    }
    return undefined;
  }

  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    errors.push({
      param,
      message: `άγνωστη τιμή "${value}" — επιτρέπονται: ${allowed.join(', ')}`,
    });
    return undefined;
  }

  return parsed.data;
}

function parseInteger(
  raw: unknown,
  param: string,
  min: number,
  max: number,
  fallback: number,
  errors: QueryParamError[],
): number {
  const value = stringOf(raw);
  if (value === undefined) {
    if (raw !== undefined && raw !== '') {
      errors.push({ param, message: 'πρέπει να είναι αριθμός' });
    }
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    errors.push({
      param,
      message: `πρέπει να είναι ακέραιος από ${min} έως ${max}`,
    });
    return fallback;
  }

  return parsed;
}

function parseIsoDate(
  raw: unknown,
  param: string,
  errors: QueryParamError[],
): Date | undefined {
  const value = stringOf(raw);
  if (value === undefined) {
    if (raw !== undefined && raw !== '') {
      errors.push({ param, message: 'πρέπει να είναι ημερομηνία ISO' });
    }
    return undefined;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    errors.push({
      param,
      message: `"${value}" δεν είναι έγκυρη ημερομηνία ISO`,
    });
    return undefined;
  }

  return date;
}

/**
 * Το query του `GET /admin/messages` → φίλτρα του repository. Όλα τα σφάλματα
 * μαζεύονται και αναφέρονται **μαζί**: το UI τα δείχνει σε μία φορά, όπως και
 * στο `PUT /admin/settings`.
 */
export function parseMessageListQuery(
  query: Record<string, unknown>,
): MessageListFilter {
  const errors: QueryParamError[] = [];

  const status = parseEnum(
    statusSchema,
    query.status,
    'status',
    PROCESSED_MESSAGE_STATUSES,
    errors,
  );
  const decisionPath = parseEnum(
    decisionPathSchema,
    query.decisionPath,
    'decisionPath',
    DECISION_PATHS,
    errors,
  );
  const q = stringOf(query.q);
  const from = parseIsoDate(query.from, 'from', errors);
  const to = parseIsoDate(query.to, 'to', errors);
  const page = parseInteger(
    query.page,
    'page',
    1,
    Number.MAX_SAFE_INTEGER,
    1,
    errors,
  );
  const pageSize = parseInteger(
    query.pageSize,
    'pageSize',
    1,
    MESSAGE_LIST_MAX_PAGE_SIZE,
    MESSAGE_LIST_DEFAULT_PAGE_SIZE,
    errors,
  );

  if (from !== undefined && to !== undefined && from.getTime() > to.getTime()) {
    errors.push({ param: 'from', message: 'πρέπει να είναι πριν το "to"' });
  }

  if (errors.length > 0) {
    unprocessable(errors);
  }

  // Τα προαιρετικά φίλτρα μπαίνουν μόνο όταν υπάρχουν: ένα `status:
  // undefined` στο Mongo query θα σήμαινε «status ίσο με null».
  return {
    ...(status !== undefined ? { status } : {}),
    ...(decisionPath !== undefined ? { decisionPath } : {}),
    ...(q !== undefined ? { q } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
    page,
    pageSize,
  };
}

/** Το query του `GET /admin/stats` — παράθυρο σε ώρες, το πολύ 30 μέρες. */
export function parseStatsQuery(query: Record<string, unknown>): {
  hours: number;
} {
  const errors: QueryParamError[] = [];

  const hours = parseInteger(
    query.hours,
    'hours',
    1,
    STATS_MAX_HOURS,
    STATS_DEFAULT_HOURS,
    errors,
  );

  if (errors.length > 0) {
    unprocessable(errors);
  }

  return { hours };
}

/** ISO ή `null` — ποτέ `Date` στο wire (κανόνας του `@auto-tickets/shared`). */
function isoOf(value: Date | undefined | null): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

/**
 * Η **ελαφριά** όψη της απόφασης. Whitelist τριών πεδίων, όχι αφαίρεση: ένα
 * νέο πεδίο στο `decision` δεν μπορεί να μπει κρυφά στη λίστα.
 */
function summarizeDecision(
  decision: ProcessedMessage['decision'],
): MessageDecisionSummary | null {
  if (decision === null || typeof decision !== 'object') {
    return null;
  }

  const raw = decision as Record<string, unknown>;
  const summary: Record<string, unknown> = {};

  if (typeof raw.category === 'string') {
    summary.category = raw.category;
  }
  if (typeof raw.department === 'string') {
    summary.department = raw.department;
  }
  if (typeof raw.confidence === 'number') {
    summary.confidence = raw.confidence;
  }

  return summary;
}

/**
 * Το έγγραφο → γραμμή λίστας. **Whitelist πεδίων**: ό,τι δεν είναι εδώ δεν
 * φεύγει, ακόμη κι αν βρεθεί στη βάση (D23 — και το σώμα του email δεν
 * υπάρχει καν στη Mongo, ούτε προστίθεται εδώ).
 */
function toListItem(message: ProcessedMessage): ProcessedMessageListItem {
  return {
    zohoMessageId: message.zohoMessageId,
    zohoThreadId: message.zohoThreadId ?? null,
    folderId: message.folderId,
    fromAddress: message.fromAddress,
    subject: message.subject,
    receivedTime: isoOf(message.receivedTime) ?? '',
    status: message.status,
    decisionPath: message.decisionPath ?? null,
    deskTicketId: message.deskTicketId ?? null,
    attempts: message.attempts,
    shadowMode: message.shadowMode,
    // D29 — ίδιο μοτίβο με το `skippedRuleKey ?? null`: τα documents που
    // γράφτηκαν πριν υπάρξει η ρύθμιση δεν έχουν το πεδίο, και όλα έτρεξαν με
    // ενεργές εγγραφές. Έτσι απαντούν σωστά χωρίς κανένα migration.
    deskWritesEnabled: message.deskWritesEnabled ?? true,
    skippedRuleKey: message.skippedRuleKey ?? null,
    decision: summarizeDecision(message.decision),
    createdAt: isoOf(message.createdAt),
    updatedAt: isoOf(message.updatedAt),
  };
}

function toAuditView(audit: ClassificationAudit): ClassificationAuditView {
  return {
    zohoMessageId: audit.zohoMessageId,
    redactedInput: audit.redactedInput,
    /**
     * T72 — Το user message αυτούσιο, όπως στάλθηκε στο μοντέλο: αποστολέας,
     * λογοκριμένο θέμα, λογοκριμένο σώμα, οριοθέτες με nonce. Κενό όταν δεν
     * έγινε ποτέ κλήση.
     *
     * Η ανάγνωση είναι **αμυντική** επίτηδες: οι εγγραφές πριν το T72 δεν έχουν
     * καθόλου το πεδίο (καμία migration), και ούτε το endpoint επιτρέπεται να
     * πέσει γι' αυτό ούτε το wire να βγάλει `undefined`.
     */
    sentPrompt: audit.sentPrompt ?? '',
    rawResponse: audit.rawResponse,
    parsedResult: audit.parsedResult,
    model: audit.model,
    inputTokens: audit.inputTokens,
    outputTokens: audit.outputTokens,
    latencyMs: audit.latencyMs,
    promptVersion: audit.promptVersion,
    settingsVersion: audit.settingsVersion,
    createdAt: isoOf(audit.createdAt),
  };
}

/**
 * Το **read-model του UI** (T42): λίστα, λεπτομέρεια και aggregates πάνω στα
 * `processed_messages` και `classification_audit`.
 *
 * Τρεις κανόνες που το ορίζουν:
 *
 * - **Read-only.** Καμία μετάλλαξη, καμία κλήση σε Zoho — ούτε για
 *   «εμπλουτισμό». Ό,τι δείχνει το UI είναι ό,τι αποφάσισε η pipeline και το
 *   έγραψε στη Mongo.
 * - **Καμία διαρροή σώματος email** (D23): δεν υπάρχει στη Mongo και δεν
 *   φέρνεται από αλλού. Το κοντινότερο που δίνεται είναι το `redactedInput`
 *   του audit — αυτό που είδε το μοντέλο, ήδη καθαρισμένο.
 * - **Ελαφριά λίστα, πλήρης λεπτομέρεια.** Η λίστα δεν κουβαλά ούτε
 *   αιτιολογήσεις ούτε audit· η λεπτομέρεια τα δίνει όλα με μία κλήση.
 *
 * Το `stats` ζει εδώ αντί για δικό του controller: ίδιο read-model, ίδιες
 * πηγές, ίδιο συμβόλαιο σφαλμάτων.
 */
@UseGuards(BearerGuard)
@Controller('admin')
export class MessagesController {
  constructor(
    private readonly messages: ProcessedMessageRepository,
    private readonly audits: ClassificationAuditRepository,
    private readonly statsService: StatsService,
  ) {}

  @Get('messages')
  async list(
    @Query() query: Record<string, unknown>,
  ): Promise<MessageListView> {
    const filter = parseMessageListQuery(query);
    const page = await this.messages.list(filter);

    return {
      items: page.items.map(toListItem),
      total: page.total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  @Get('stats')
  async stats(@Query() query: Record<string, unknown>): Promise<StatsView> {
    const { hours } = parseStatsQuery(query);
    return this.statsService.generate(hours);
  }

  /**
   * Δηλώνεται **μετά** το `stats`: το Nest ταιριάζει με τη σειρά δήλωσης και
   * το `messages/:zohoMessageId` δεν πρέπει ποτέ να προλάβει άλλη διαδρομή.
   */
  @Get('messages/:zohoMessageId')
  async detail(
    @Param('zohoMessageId') zohoMessageId: string,
  ): Promise<ProcessedMessageDetail> {
    const message = await this.messages.findByMessageId(zohoMessageId);

    if (message === null) {
      throw new NotFoundException(
        `Δεν υπάρχει μήνυμα με zohoMessageId "${zohoMessageId}".`,
      );
    }

    const audits = await this.audits.findByZohoMessageId(zohoMessageId);

    return {
      ...toListItem(message),
      decision: message.decision ?? null,
      lastError: message.lastError ?? null,
      audits: audits.map(toAuditView),
      // D33 — το ίχνος ενεργειών χειριστή, στη **μορφή του wire** (ISO
      // ημερομηνίες). Η μετάφραση είναι η ίδια που επιστρέφουν και οι τρεις
      // ενέργειες, ώστε το UI να διαβάζει ένα σχήμα από δύο πηγές.
      operatorActions: toOperatorActions(message.operatorActions),
    };
  }
}
