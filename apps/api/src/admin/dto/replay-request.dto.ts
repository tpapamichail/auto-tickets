import { z } from 'zod';
import {
  DECISION_PATHS,
  PROCESSED_MESSAGE_STATUSES,
  REPLAY_RESULTS_DEFAULT_PAGE_SIZE,
  REPLAY_RESULTS_MAX_PAGE_SIZE,
  REPLAY_RUN_LIST_DEFAULT_PAGE_SIZE,
  REPLAY_RUN_LIST_MAX_PAGE_SIZE,
} from '@auto-tickets/shared';
import type {
  QueryParamError,
  ReplayCandidateConfig,
  ReplayResultsChangedFilter,
} from '@auto-tickets/shared';

import { SETTINGS_DEFINITION } from '../../config/settings.schema';
import type { SettingKey } from '../../config/settings.schema';
import type { ReplayRequestFilters } from '../../replay/replay.service';
import {
  parseEnum,
  parseInteger,
  parseIsoDate,
  unprocessable,
} from './query-params';

/**
 * Το validation του replay lab (T89): φίλτρα corpus, candidate config, και τα
 * query params των δύο σελιδοποιημένων αναγνώσεων.
 *
 * ── Ο κανόνας που το ορίζει ──────────────────────────────────────────
 * **Κανένας κανόνας δεν ξαναγράφεται εδώ.** Κάθε override περνά από το zod
 * schema του αντίστοιχου `SETTINGS_DEFINITION` — το ίδιο που καλεί το `PUT
 * /admin/settings` (D19, per-key, ποτέ `.partial()`). Ένα εύρος που αλλάζει
 * στις ρυθμίσεις αλλάζει ταυτόχρονα και για το πείραμα, και ο χειριστής
 * διαβάζει το ίδιο ελληνικό μήνυμα και στις δύο φόρμες.
 *
 * ── Γιατί όλα γίνονται `422` και όχι `400` ───────────────────────────
 * Ίδιο σκεπτικό με το `GET /admin/messages` και με το βήμα 2 του PUT settings:
 * το σώμα είναι συντακτικά σωστό JSON — ζητά ένα πείραμα που δεν επιτρέπεται.
 * Ένα συμβόλαιο σφάλματος για όλο το replay σημαίνει ότι το UI (T90) διαβάζει
 * ένα σχήμα, όχι τρία.
 */

/**
 * Τα κλειδιά που δέχεται το candidate config, και ποια ρύθμιση επικυρώνει το
 * καθένα. **Whitelist**: ό,τι δεν είναι εδώ απορρίπτεται ρητά — το πείραμα δεν
 * δέχεται ρυθμίσεις που το σύστημα δεν έχει, και ένα typo σε κλειδί θα
 * φαινόταν αλλιώς ως επιτυχία που δεν άλλαξε τίποτα.
 *
 * Τα τέσσερα κατώφλια και οι τρεις λίστες έχουν το ίδιο όνομα με τη ρύθμισή
 * τους· `model`/`temperature` όχι, γιατί στο πείραμα δεν υπάρχει άλλο μοντέλο
 * να μπερδευτούν με το `openRouter*` πρόθεμα.
 */
export const REPLAY_OVERRIDE_SETTINGS = {
  model: 'openRouterModel',
  temperature: 'openRouterTemperature',
  llmSupportConfidenceThreshold: 'llmSupportConfidenceThreshold',
  llmNotSupportConfidenceThreshold: 'llmNotSupportConfidenceThreshold',
  llmDepartmentConfidenceThreshold: 'llmDepartmentConfidenceThreshold',
  llmSkippedRuleConfidenceThreshold: 'llmSkippedRuleConfidenceThreshold',
  zohoDeskDepartments: 'zohoDeskDepartments',
  zohoMailSkippedRules: 'zohoMailSkippedRules',
  zohoDeskPriorities: 'zohoDeskPriorities',
} as const satisfies Record<keyof ReplayCandidateConfig, SettingKey>;

export type ReplayOverrideKey = keyof typeof REPLAY_OVERRIDE_SETTINGS;

const REPLAY_OVERRIDE_KEYS = Object.keys(
  REPLAY_OVERRIDE_SETTINGS,
) as ReplayOverrideKey[];

const FILTER_KEYS = ['from', 'to', 'status', 'decisionPath', 'limit'] as const;

const statusSchema = z.enum(PROCESSED_MESSAGE_STATUSES);
const decisionPathSchema = z.enum(DECISION_PATHS);
/**
 * Οι τρεις τιμές του `?changed=` — δεμένες με τον τύπο του wire, ώστε μια
 * αλλαγή στο `@auto-tickets/shared` να σπάει εδώ και όχι στο UI.
 */
const changedSchema = z.enum([
  'true',
  'false',
  'all',
] as const satisfies readonly ReplayResultsChangedFilter[]);

export interface ParsedReplayRunRequest {
  readonly filters: ReplayRequestFilters;
  readonly overrides: ReplayCandidateConfig;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Το σώμα του `POST /admin/replay/preview` και του `POST /admin/replay` —
 * **ίδιο** και στα δύο: η προεπισκόπηση αφορά ακριβώς το πείραμα που θα
 * ξεκινήσει (D34, «το κόστος είναι ορατό πριν ξεκινήσει»), οπότε δεν
 * επιτρέπεται να επικυρώνεται με χαλαρότερους κανόνες.
 *
 * Πετάει `422` με **όλα** τα σφάλματα μαζί.
 */
export function parseReplayRunRequest(body: unknown): ParsedReplayRunRequest {
  const errors: QueryParamError[] = [];

  if (!isRecord(body)) {
    unprocessable([
      { param: '(body)', message: 'πρέπει να είναι αντικείμενο JSON' },
    ]);
  }

  const filters = parseFilters(body.filters, errors);
  const overrides = parseOverrides(body.overrides, errors);

  if (errors.length > 0) {
    unprocessable(errors);
  }

  return { filters, overrides };
}

function parseFilters(
  raw: unknown,
  errors: QueryParamError[],
): ReplayRequestFilters {
  if (raw === undefined || raw === null) {
    return {};
  }

  if (!isRecord(raw)) {
    errors.push({
      param: 'filters',
      message: 'πρέπει να είναι αντικείμενο με φίλτρα',
    });
    return {};
  }

  for (const key of Object.keys(raw)) {
    if (!(FILTER_KEYS as readonly string[]).includes(key)) {
      errors.push({
        param: `filters.${key}`,
        message: `δεν είναι γνωστό φίλτρο — επιτρέπονται: ${FILTER_KEYS.join(', ')}`,
      });
    }
  }

  const from = parseIsoDate(raw.from, 'filters.from', errors);
  const to = parseIsoDate(raw.to, 'filters.to', errors);
  const status = parseEnum(
    statusSchema,
    raw.status,
    'filters.status',
    PROCESSED_MESSAGE_STATUSES,
    errors,
  );
  const decisionPath = parseEnum(
    decisionPathSchema,
    raw.decisionPath,
    'filters.decisionPath',
    DECISION_PATHS,
    errors,
  );
  const limit = parseLimit(raw.limit, errors);

  if (from !== undefined && to !== undefined && from.getTime() > to.getTime()) {
    errors.push({
      param: 'filters.from',
      message: 'πρέπει να είναι πριν το "to"',
    });
  }

  // Τα προαιρετικά φίλτρα μπαίνουν μόνο όταν υπάρχουν: ένα `status: undefined`
  // στο Mongo query θα σήμαινε «status ίσο με null» (ίδιος κανόνας με το
  // `GET /admin/messages`).
  return {
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(decisionPath !== undefined ? { decisionPath } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

/**
 * Το `limit` έρχεται ως **αριθμός** JSON, όχι ως query param — γι' αυτό δεν
 * χρησιμοποιείται ο `parseInteger` των query params.
 *
 * **Δεν** ελέγχεται άνω όριο εδώ: το `REPLAY_MAX_MESSAGES` ψαλιδίζει, δεν
 * απορρίπτει (D34/T87) — ένα αίτημα για 5.000 μηνύματα είναι κατανοητή
 * επιθυμία, όχι σφάλμα, και το run καταγράφει το πραγματικό όριο που έτρεξε.
 * Ένα `422` εδώ θα άλλαζε αυτή τη συμπεριφορά από άλλη πόρτα.
 */
function parseLimit(
  raw: unknown,
  errors: QueryParamError[],
): number | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }

  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    errors.push({
      param: 'filters.limit',
      message: 'πρέπει να είναι ακέραιος μεγαλύτερος από 0',
    });
    return undefined;
  }

  return raw;
}

/**
 * Per-key, **μόνο για ό,τι στάλθηκε** (D19): ό,τι λείπει σημαίνει «η τρέχουσα
 * τιμή», και το `ReplayService.resolveCandidateConfig` το γεμίζει από το
 * τρέχον snapshot. Ένα `.partial()` εδώ θα γέμιζε τα απόντα κλειδιά με
 * defaults και το πείραμα θα δοκίμαζε κάτι άλλο από αυτό που ζητήθηκε.
 */
function parseOverrides(
  raw: unknown,
  errors: QueryParamError[],
): ReplayCandidateConfig {
  if (raw === undefined || raw === null) {
    return {};
  }

  if (!isRecord(raw)) {
    errors.push({
      param: 'overrides',
      message: 'πρέπει να είναι αντικείμενο με ρυθμίσεις του πειράματος',
    });
    return {};
  }

  const overrides: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(raw)) {
    if (!isOverrideKey(key)) {
      errors.push({
        param: `overrides.${key}`,
        message:
          'δεν είναι γνωστή ρύθμιση του πειράματος — επιτρέπονται: ' +
          REPLAY_OVERRIDE_KEYS.join(', '),
      });
      continue;
    }

    if (value === undefined) {
      errors.push({
        param: `overrides.${key}`,
        message: 'δεν μπορεί να είναι κενή — παρέλειψε το πεδίο αντί γι᾽ αυτό',
      });
      continue;
    }

    // Ο **ίδιος** έλεγχος με το PUT settings — ίδια εύρη, ίδια μηνύματα.
    const result =
      SETTINGS_DEFINITION[REPLAY_OVERRIDE_SETTINGS[key]].schema.safeParse(
        value,
      );

    if (!result.success) {
      for (const issue of result.error.issues) {
        errors.push({ param: `overrides.${key}`, message: issue.message });
      }
      continue;
    }

    overrides[key] = result.data;
  }

  return overrides;
}

function isOverrideKey(key: string): key is ReplayOverrideKey {
  return (REPLAY_OVERRIDE_KEYS as readonly string[]).includes(key);
}

export interface ParsedReplayRunListQuery {
  readonly page: number;
  readonly pageSize: number;
}

/** Το query του `GET /admin/replay` — σελιδοποίηση όπως στο D23. */
export function parseReplayRunListQuery(
  query: Record<string, unknown>,
): ParsedReplayRunListQuery {
  const errors: QueryParamError[] = [];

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
    REPLAY_RUN_LIST_MAX_PAGE_SIZE,
    REPLAY_RUN_LIST_DEFAULT_PAGE_SIZE,
    errors,
  );

  if (errors.length > 0) {
    unprocessable(errors);
  }

  return { page, pageSize };
}

export interface ParsedReplayResultsQuery {
  /** `undefined` = χωρίς φίλτρο, δηλαδή `?changed=all`. */
  readonly changed?: boolean;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * Το query του `GET /admin/replay/:id/results`. Το `changed` έχει **τρεις**
 * τιμές: `all` σημαίνει «χωρίς φίλτρο» ρητά, όχι απουσία παραμέτρου — ώστε το
 * UI να μπορεί να επιστρέψει στο «όλα» χωρίς να χτίσει άλλο URL.
 */
export function parseReplayResultsQuery(
  query: Record<string, unknown>,
): ParsedReplayResultsQuery {
  const errors: QueryParamError[] = [];

  const changed = parseEnum(
    changedSchema,
    query.changed,
    'changed',
    changedSchema.options,
    errors,
  );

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
    REPLAY_RESULTS_MAX_PAGE_SIZE,
    REPLAY_RESULTS_DEFAULT_PAGE_SIZE,
    errors,
  );

  if (errors.length > 0) {
    unprocessable(errors);
  }

  return {
    ...(changed === 'true' || changed === 'false'
      ? { changed: changed === 'true' }
      : {}),
    page,
    pageSize,
  };
}
