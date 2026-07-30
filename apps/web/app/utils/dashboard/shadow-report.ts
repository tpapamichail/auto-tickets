import type {
  ConfidenceBucket,
  LowestConfidenceEntry,
  MappedDecision,
  ShadowReportByDecisionPath,
  ShadowReportTotals,
} from '@auto-tickets/shared';

/**
 * Το `GET /admin/shadow-report` δεν κουβαλά καθόλου flag «shadow mode
 * ναι/όχι» — αναφέρει αποφάσεις για ό,τι μπήκε στο διάστημα, ανεξάρτητα από
 * το `shadowMode` του κάθε μηνύματος. Το μόνο σήμα που έχουμε (χωρίς να
 * αγγίξουμε `/admin/settings`, εκτός scope του T46) είναι το `stats.shadow`
 * του `/admin/stats` (T42): πόσα από τα μηνύματα της περιόδου έτρεξαν με
 * `shadowMode: true`.
 *
 * Αν υπάρχουν μηνύματα στην περίοδο αλλά **κανένα** δεν ήταν σε shadow mode,
 * αυτό σημαίνει ότι η τρέχουσα ρύθμιση είναι shadow mode **off** — δεν έχει
 * νόημα να δείξουμε την αναφορά σαν να επρόκειτο να αλλάξει κάτι.
 * Χωρίς δεδομένα (period κενή ή stats δεν έχουν φτάσει ακόμη) δεν υπάρχει
 * στοιχείο να το διαψεύσει, οπότε παραμένουμε στο ασφαλές `true`.
 */
export function isShadowModeActive(
  stats: { total: number; shadow: number } | null,
): boolean {
  if (stats === null) {
    return true;
  }
  return !(stats.total > 0 && stats.shadow === 0);
}

/** Μια γραμμή του πίνακα «αποφάσεις» — ό,τι δίνει το `totals` του report. */
export interface ShadowDecisionRow {
  readonly decision: MappedDecision;
  readonly label: string;
  readonly count: number;
}

const DECISION_LABELS: Record<MappedDecision, string> = {
  CREATE_TICKET: 'Νέο ticket',
  APPEND_TO_TICKET: 'Πρόσθεση σε ticket',
  NEEDS_REVIEW: 'Χρειάζεται έλεγχο',
  SKIP: 'Παράλειψη',
  FAILED: 'Απέτυχε',
  OTHER: 'Άλλο',
};

const DECISION_ORDER: readonly MappedDecision[] = [
  'CREATE_TICKET',
  'APPEND_TO_TICKET',
  'NEEDS_REVIEW',
  'SKIP',
  'FAILED',
  'OTHER',
];

export function buildDecisionRows(
  totals: ShadowReportTotals,
): ShadowDecisionRow[] {
  return DECISION_ORDER.map((decision) => ({
    decision,
    label: DECISION_LABELS[decision],
    count: totals[decision],
  }));
}

export interface ShadowDecisionPathRow {
  readonly path: keyof ShadowReportByDecisionPath;
  readonly count: number;
}

export function buildDecisionPathRows(
  byDecisionPath: ShadowReportByDecisionPath,
): ShadowDecisionPathRow[] {
  return (Object.keys(byDecisionPath) as (keyof ShadowReportByDecisionPath)[]).map(
    (path) => ({ path, count: byDecisionPath[path] }),
  );
}

export type { ConfidenceBucket, LowestConfidenceEntry };

/** Το `range` της αναφοράς, σε μορφή που διαβάζεται — τοπική ώρα και τα δύο άκρα. */
export function formatRangeLabel(range: { from: string; to: string }): string {
  const format = (iso: string): string => new Date(iso).toLocaleString('el-GR');
  return `${format(range.from)} — ${format(range.to)}`;
}
