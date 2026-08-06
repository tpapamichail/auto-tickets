import type {
  DecisionPath,
  DecisionReason,
  ProcessedMessageStatus,
} from '@auto-tickets/shared';
import {
  MESSAGE_LIST_DEFAULT_PAGE_SIZE,
  MESSAGE_LIST_MAX_PAGE_SIZE,
} from '@auto-tickets/shared';

/**
 * Τα φίλτρα της λίστας triage — **μία δομή, τρεις αναγνώσεις**: το URL, το
 * store και το query του `GET /admin/messages` μιλούν όλα με τα ίδια ονόματα
 * (`status`, `decisionPath`, `reason`, `q`, `from`, `to`, `page`, `pageSize`).
 * Έτσι ένας
 * σύνδεσμος `/triage?status=NEEDS_REVIEW` από το dashboard δεν χρειάζεται
 * καμία μετάφραση, και το refresh/back κρατά ό,τι έβλεπε ο χειριστής.
 */
export interface TriageFilters {
  status: ProcessedMessageStatus | null;
  decisionPath: DecisionPath | null;
  /** Ο κωδικός του λόγου (D37) — closed enum, όπως τα δύο από πάνω. */
  reason: DecisionReason | null;
  /** Substring σε `subject` ή `fromAddress` — κενό σημαίνει «χωρίς φίλτρο». */
  q: string;
  /** `YYYY-MM-DD` όπως το διάλεξε ο χρήστης (ή πλήρες ISO αν ήρθε έτσι). */
  from: string | null;
  to: string | null;
  page: number;
  pageSize: number;
}

/**
 * Ό,τι μπορεί να έχει ένα query param — ίδιο σχήμα με το `LocationQuery` του
 * vue-router, ώστε το `route.query` να περνά αυτούσιο χωρίς cast.
 */
export type RouteQueryValue =
  | string
  | null
  | undefined
  | readonly (string | null)[];
export type RouteQuery = Record<string, RouteQueryValue>;

/** Η προεπιλεγμένη προβολή: όλα, νεότερα πρώτα, πρώτη σελίδα. */
export const TRIAGE_DEFAULT_FILTERS: TriageFilters = {
  status: null,
  decisionPath: null,
  reason: null,
  q: '',
  from: null,
  to: null,
  page: 1,
  pageSize: MESSAGE_LIST_DEFAULT_PAGE_SIZE,
};

/** Same-origin πάντα: το bearer μπαίνει στον Nitro proxy, όχι εδώ (D22). */
export const MESSAGES_ENDPOINT = '/api/admin/messages';

/** `?x=a&x=b` δίνει array· κρατάμε την πρώτη μη κενή τιμή. */
function firstString(value: RouteQueryValue): string | null {
  const raw = Array.isArray(value) ? value[0] : value;

  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

function positiveInteger(
  value: RouteQueryValue,
  fallback: number,
  max: number,
): number {
  const raw = firstString(value);

  if (raw === null) {
    return fallback;
  }

  const parsed = Number(raw);

  if (!Number.isInteger(parsed) || parsed < 1) {
    return fallback;
  }

  return Math.min(parsed, max);
}

/**
 * URL → φίλτρα.
 *
 * **Οι τιμές των enum περνούν αυτούσιες**, ακόμη κι αν δεν ανήκουν στη λίστα:
 * ένα άγνωστο `status` πρέπει να φτάσει στο API και να γυρίσει ορατό `422`.
 * Αν το πετούσαμε εδώ, ο χειριστής θα διάβαζε μια λίστα «όλων» νομίζοντας ότι
 * είναι φιλτραρισμένη — ακριβώς η σιωπηλή αγνόηση που το api απαγορεύει.
 *
 * Εξαίρεση τα `page`/`pageSize`: δεν αλλάζουν *ποια* μηνύματα ταιριάζουν, μόνο
 * ποια φέτα βλέπουμε, οπότε μια άκυρη τιμή γυρίζει στην προεπιλογή αντί να
 * χαλάσει τη σελίδα. Το `pageSize` περιορίζεται στο όριο του API.
 */
export function parseTriageQuery(query: RouteQuery): TriageFilters {
  return {
    status: firstString(query.status) as ProcessedMessageStatus | null,
    decisionPath: firstString(query.decisionPath) as DecisionPath | null,
    reason: firstString(query.reason) as DecisionReason | null,
    q: firstString(query.q) ?? '',
    from: firstString(query.from),
    to: firstString(query.to),
    page: positiveInteger(query.page, 1, Number.MAX_SAFE_INTEGER),
    pageSize: positiveInteger(
      query.pageSize,
      MESSAGE_LIST_DEFAULT_PAGE_SIZE,
      MESSAGE_LIST_MAX_PAGE_SIZE,
    ),
  };
}

/**
 * Φίλτρα → URL. Ό,τι είναι προεπιλογή **λείπει** από το query: το `/triage`
 * της προεπιλεγμένης προβολής μένει καθαρό, και δύο URL που δείχνουν το ίδιο
 * πράγμα γράφονται το ίδιο.
 */
export function toRouteQuery(filters: TriageFilters): Record<string, string> {
  const query: Record<string, string> = {};

  if (filters.status !== null) {
    query.status = filters.status;
  }
  if (filters.decisionPath !== null) {
    query.decisionPath = filters.decisionPath;
  }
  if (filters.reason !== null) {
    query.reason = filters.reason;
  }
  if (filters.q !== '') {
    query.q = filters.q;
  }
  if (filters.from !== null) {
    query.from = filters.from;
  }
  if (filters.to !== null) {
    query.to = filters.to;
  }
  if (filters.page !== TRIAGE_DEFAULT_FILTERS.page) {
    query.page = String(filters.page);
  }
  if (filters.pageSize !== TRIAGE_DEFAULT_FILTERS.pageSize) {
    query.pageSize = String(filters.pageSize);
  }

  return query;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Μια σκέτη ημερομηνία γίνεται **τοπικό** άκρο της ημέρας.
 *
 * Χωρίς αυτό, το `to=2026-07-29` θα έφτανε στο api ως μεσάνυχτα UTC και όλη η
 * τελευταία μέρα του εύρους θα έλειπε από το αποτέλεσμα — ένα φίλτρο που
 * κρύβει δεδομένα χωρίς να το πει. Τα άκρα υπολογίζονται στη ζώνη του
 * χειριστή: αυτός διάλεξε «29 Ιουλίου», όχι «29 Ιουλίου UTC».
 */
export function dayBoundary(value: string, edge: 'start' | 'end'): string {
  if (!DATE_ONLY.test(value)) {
    return value;
  }

  const [year, month, day] = value.split('-').map(Number) as [
    number,
    number,
    number,
  ];

  const date =
    edge === 'start'
      ? new Date(year, month - 1, day, 0, 0, 0, 0)
      : new Date(year, month - 1, day, 23, 59, 59, 999);

  return date.toISOString();
}

/**
 * Φίλτρα → query του `GET /admin/messages`. Διαφέρει από το URL σε δύο σημεία
 * μόνο: τα `page`/`pageSize` στέλνονται **πάντα** (το api δεν μαντεύει τι
 * βλέπει ο χρήστης) και οι ημερομηνίες ανοίγουν σε πλήρη τοπική ημέρα.
 */
export function toApiQuery(filters: TriageFilters): Record<string, string> {
  const query: Record<string, string> = {
    ...toRouteQuery(filters),
    page: String(filters.page),
    pageSize: String(filters.pageSize),
  };

  if (filters.from !== null) {
    query.from = dayBoundary(filters.from, 'start');
  }
  if (filters.to !== null) {
    query.to = dayBoundary(filters.to, 'end');
  }

  return query;
}

/** Το URL που χτυπά το store — query string από τα params, ποτέ με το χέρι. */
export function buildMessagesUrl(filters: TriageFilters): string {
  return `${MESSAGES_ENDPOINT}?${new URLSearchParams(toApiQuery(filters))}`;
}

/**
 * Περιορίζει κάτι την προβολή; Πάνω σε αυτό στέκεται η διάκριση ανάμεσα σε
 * «δεν υπάρχουν δεδομένα» και «τα φίλτρα δεν έπιασαν τίποτα» — η σελίδα και η
 * πλοήγηση δεν είναι φίλτρα.
 */
export function hasActiveFilters(filters: TriageFilters): boolean {
  return (
    filters.status !== null ||
    filters.decisionPath !== null ||
    filters.reason !== null ||
    filters.q !== '' ||
    filters.from !== null ||
    filters.to !== null
  );
}
