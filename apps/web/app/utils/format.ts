/** Ό,τι δεν υπάρχει γράφεται έτσι — ποτέ κενό κελί, ποτέ «null» στην οθόνη. */
export const EMPTY_VALUE = '—';

/**
 * Η μορφοποίηση γίνεται **με το χέρι** και όχι με `Intl.NumberFormat`: τα
 * ποσοστά και οι χρόνοι εμφανίζονται σε πίνακες δίπλα σε κατώφλια, και μια
 * αλλαγή locale του λειτουργικού δεν πρέπει να αλλάζει το πλάτος των στηλών
 * ούτε το δεκαδικό σύμβολο. Οι ημερομηνίες αντίθετα **πρέπει** να ακολουθούν
 * τη ζώνη του χειριστή, γι' αυτό εκεί χρησιμοποιείται `Intl`.
 */
const DATE_TIME = new Intl.DateTimeFormat('el-GR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * ISO (πάντα UTC από το api) → **τοπική** ώρα του χειριστή. Το `receivedTime`
 * απαντά στο «πότε ήρθε», και η απάντηση σε ζώνη UTC θα ήταν λάθος κατά τρεις
 * ώρες για κάθε ελληνικό inbox.
 */
export function formatDateTime(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return EMPTY_VALUE;
  }

  const date = new Date(value);

  // Ό,τι δεν είναι ημερομηνία φαίνεται αυτούσιο: «Invalid Date» θα έκρυβε τι
  // ακριβώς ήρθε από το api.
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return DATE_TIME.format(date);
}

/** `0.755` → `75,5%`. Ένα δεκαδικό μόνο όταν χρειάζεται. */
export function formatPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return EMPTY_VALUE;
  }

  const percent = Math.round(value * 1000) / 10;
  return `${String(percent).replace('.', ',')}%`;
}

export function formatLatency(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || Number.isNaN(ms)) {
    return EMPTY_VALUE;
  }

  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }

  const seconds = Math.round(ms / 100) / 10;
  return `${String(seconds).replace('.', ',')} s`;
}

/** Το structured output του μοντέλου, σε μορφή που διαβάζεται. */
export function formatJson(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    // Κυκλική αναφορά ή BigInt: καλύτερα κάτι παρά άδεια οθόνη.
    return String(value);
  }
}
