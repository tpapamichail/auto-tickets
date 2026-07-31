import type { DecisionPath, StatsView } from '@auto-tickets/shared';

/**
 * Οι όψεις των καρτών του dashboard — καθαρή λογική, χωρίς Vue, ώστε να
 * ελέγχεται χωρίς να χρειάζεται mount ενός component.
 *
 * Το `to` είναι το συμβόλαιο URL του T47 (`/triage?status=…` /
 * `?decisionPath=…`) — τα ίδια ονόματα με τα query params του
 * `GET /admin/messages`.
 */
export interface StatusCardView {
  readonly key: 'total' | 'TICKETED' | 'SKIPPED' | 'NEEDS_REVIEW' | 'FAILED';
  readonly label: string;
  readonly count: number;
  /** `null` σημαίνει «δεν είναι link» — το σύνολο δεν αντιστοιχεί σε φίλτρο. */
  readonly to: string | null;
  /** `true` μόνο για το NEEDS_REVIEW — η ουρά του ανθρώπου, ξεχωριστό βάρος. */
  readonly emphasis: boolean;
}

export interface DecisionPathCardView {
  readonly key: DecisionPath;
  readonly label: string;
  readonly count: number;
  readonly to: string;
}

const STATUS_LABELS = {
  TICKETED: 'Έγιναν ticket',
  SKIPPED: 'Παραλείφθηκαν',
  NEEDS_REVIEW: 'Χρειάζονται έλεγχο',
  FAILED: 'Απέτυχαν',
} as const;

const DECISION_PATH_LABELS: Record<DecisionPath, string> = {
  RULE: 'Κανόνας',
  LLM: 'Μοντέλο',
  THREAD_MATCH: 'Ταίριασμα thread',
  FALLBACK: 'Fallback',
  // D33 — αποφάσεις που πήρε άνθρωπος από τις ενέργειες του Triage Explorer.
  OPERATOR: 'Χειριστής',
};

/**
 * Σύνολο + TICKETED/SKIPPED/NEEDS_REVIEW πάντα, FAILED μόνο όταν υπάρχει
 * τουλάχιστον ένα — δεν έχει νόημα μόνιμη κάρτα για κάτι που (συνήθως) δεν
 * συμβαίνει ποτέ.
 */
export function buildStatusCards(stats: StatsView | null): StatusCardView[] {
  if (stats === null) {
    return [];
  }

  const cards: StatusCardView[] = [
    { key: 'total', label: 'Σύνολο περιόδου', count: stats.total, to: null, emphasis: false },
    {
      key: 'TICKETED',
      label: STATUS_LABELS.TICKETED,
      count: stats.byStatus.TICKETED,
      to: '/triage?status=TICKETED',
      emphasis: false,
    },
    {
      key: 'SKIPPED',
      label: STATUS_LABELS.SKIPPED,
      count: stats.byStatus.SKIPPED,
      to: '/triage?status=SKIPPED',
      emphasis: false,
    },
    {
      key: 'NEEDS_REVIEW',
      label: STATUS_LABELS.NEEDS_REVIEW,
      count: stats.byStatus.NEEDS_REVIEW,
      to: '/triage?status=NEEDS_REVIEW',
      emphasis: true,
    },
  ];

  if (stats.byStatus.FAILED > 0) {
    cards.push({
      key: 'FAILED',
      label: STATUS_LABELS.FAILED,
      count: stats.byStatus.FAILED,
      to: '/triage?status=FAILED',
      emphasis: false,
    });
  }

  return cards;
}

/** Και τα τέσσερα μονοπάτια πάντα — δείχνει πόσο συχνά χρειάστηκε το μοντέλο. */
export function buildDecisionPathCards(
  stats: StatsView | null,
): DecisionPathCardView[] {
  if (stats === null) {
    return [];
  }

  return (Object.keys(DECISION_PATH_LABELS) as DecisionPath[]).map((key) => ({
    key,
    label: DECISION_PATH_LABELS[key],
    count: stats.byDecisionPath[key],
    to: `/triage?decisionPath=${key}`,
  }));
}
