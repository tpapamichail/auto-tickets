import type {
  ClassificationResult,
  DecisionReason,
  PersistedDecisionPath,
  ProcessedMessageDetail,
  ProcessedMessageStatus,
} from '@auto-tickets/shared';

import { formatPercent } from '~/utils/format';

export type BadgeColor =
  | 'primary'
  | 'success'
  | 'info'
  | 'warning'
  | 'error'
  | 'neutral';

export interface StatusMeta {
  label: string;
  color: BadgeColor;
  icon: string;
}

/** Μια εμπιστοσύνη **δίπλα στο κατώφλι της** — μόνη της δεν λέει τίποτα. */
export interface ConfidenceReading {
  label: string;
  value: number;
  /** `null` όταν οι ρυθμίσεις δεν φόρτωσαν: δεν εφευρίσκουμε κατώφλι. */
  threshold: number | null;
  meetsThreshold: boolean | null;
}

export type DecisionTone = 'success' | 'neutral' | 'warning' | 'error';

export interface DecisionExplanation {
  headline: string;
  /** Ο λόγος — για `NEEDS_REVIEW`/`SKIPPED`/`FAILED` δεν είναι ποτέ `null`. */
  reason: string | null;
  tone: DecisionTone;
  classification: ClassificationResult | null;
  classificationSource: 'decision' | 'audit' | null;
  confidences: ConfidenceReading[];
}

const STATUS_META: Record<ProcessedMessageStatus, StatusMeta> = {
  CLAIMED: {
    label: 'Σε επεξεργασία',
    color: 'neutral',
    icon: 'i-lucide-loader',
  },
  CLASSIFIED: {
    label: 'Ταξινομήθηκε',
    color: 'info',
    icon: 'i-lucide-scan-eye',
  },
  TICKETED: { label: 'Ticket', color: 'success', icon: 'i-lucide-ticket' },
  APPENDED: {
    label: 'Προστέθηκε',
    color: 'success',
    icon: 'i-lucide-message-square-plus',
  },
  SKIPPED: {
    label: 'Απορρίφθηκε',
    color: 'neutral',
    icon: 'i-lucide-circle-slash',
  },
  NEEDS_REVIEW: {
    label: 'Χρειάζεται έλεγχο',
    color: 'warning',
    icon: 'i-lucide-triangle-alert',
  },
  FAILED: { label: 'Απέτυχε', color: 'error', icon: 'i-lucide-octagon-x' },
};

export function statusMeta(status: ProcessedMessageStatus): StatusMeta {
  // Άγνωστο status σημαίνει ότι το api προχώρησε και το UI έμεινε πίσω: το
  // δείχνουμε ωμό αντί να το κρύψουμε.
  return (
    STATUS_META[status] ?? {
      label: String(status),
      color: 'neutral',
      icon: 'i-lucide-circle-help',
    }
  );
}

const DECISION_PATH_LABEL: Record<
  NonNullable<PersistedDecisionPath>,
  string
> = {
  RULE: 'Κόπηκε από κανόνα, πριν φτάσει στο μοντέλο',
  LLM: 'Έκρινε το μοντέλο',
  THREAD_MATCH: 'Ταίριαξε με υπάρχον νήμα συζήτησης',
  FALLBACK: 'Μονοπάτι fallback — το μοντέλο δεν έδωσε αξιοποιήσιμη απάντηση',
  OPERATOR: 'Αποφάσισε ο χειριστής από το Triage Explorer',
};

export function decisionPathLabel(path: PersistedDecisionPath): string {
  if (path === null) {
    return 'Δεν έχει ληφθεί απόφαση ακόμη';
  }

  return DECISION_PATH_LABEL[path] ?? String(path);
}

/**
 * D37 — ο κωδικός του λόγου σε ανθρώπινα ελληνικά. Ο τύπος `Record` πάνω στα
 * δύο closed enum είναι το συμβόλαιο: ένας νέος κωδικός στο api σπάει τον
 * typecheck εδώ αντί να φτάσει άγλωσσος στην οθόνη.
 */
const DECISION_REASON_LABEL: Record<DecisionReason, string> = {
  AUTO_SUBMITTED: 'Αυτόματο ή μαζικό μήνυμα',
  DROP_SENDER: 'Αποστολέας σε λίστα απόρριψης',
  BLOCKED_DOMAIN: 'Domain σε λίστα αποκλεισμού',
  NOT_SUPPORT_REQUEST: 'Δεν είναι αίτημα υποστήριξης',
  LOW_CONFIDENCE: 'Χαμηλή βεβαιότητα του μοντέλου',
  LOW_DEPARTMENT_CONFIDENCE: 'Χαμηλή βεβαιότητα για το τμήμα',
  LLM_UNAVAILABLE: 'Το μοντέλο δεν ήταν διαθέσιμο',
  LLM_INVALID_OUTPUT: 'Άκυρη απάντηση του μοντέλου',
  LLM_ERROR: 'Σφάλμα του παρόχου',
  CONTENT_UNAVAILABLE: 'Το περιεχόμενο δεν ανακτήθηκε',
  CONTENT_EMPTY: 'Κενό περιεχόμενο μετά την κανονικοποίηση',
  CONTAINS_CREDENTIALS: 'Πιθανά διαπιστευτήρια στο κείμενο',
  CONTENT_BLOCKED_SENSITIVE: 'Μπλοκαρίστηκε από τη λογοκρισία',
};

/**
 * `null` σημαίνει «μήνυμα πριν την καταγραφή λόγου» (D37: κανένα backfill) ή
 * έκβαση που δεν έχει λόγο — παύλα, όχι εφευρημένη εξήγηση.
 *
 * Άγνωστος κωδικός επιστρέφεται **αυτούσιος**: ένα enum που μεγάλωσε στο api
 * δεν επιτρέπεται να εξαφανίσει πληροφορία από την οθόνη.
 */
export function decisionReasonLabel(reason: DecisionReason | null): string {
  if (reason === null) {
    return '—';
  }

  return DECISION_REASON_LABEL[reason] ?? String(reason);
}

/**
 * D16 — κάθε τελική έκβαση έχει τον φάκελό της στο Zoho Mail. Το UI δεν
 * ανοίγει email (D23): δείχνει πού να το ψάξει ο χειριστής.
 */
const DESTINATION_FOLDER: Partial<Record<ProcessedMessageStatus, string>> = {
  TICKETED: '/Ticketed',
  APPENDED: '/Ticketed',
  SKIPPED: '/Skipped',
  NEEDS_REVIEW: '/Review',
};

export function destinationFolder(
  status: ProcessedMessageStatus,
): string | null {
  return DESTINATION_FOLDER[status] ?? null;
}

/**
 * D29 — τα statuses όπου μια εγγραφή προς το Desk θα είχε γίνει: το act
 * stage περνά από τον `deskWritesEnabled` guard και στα δύο (`createTicket`,
 * `appendToTicket`). Στα `SKIP`/`NEEDS_REVIEW` το `deskWritesEnabled`
 * καταγράφεται κι εκεί, αλλά δεν σήμαινε ποτέ ticket — δεν έχει νόημα το
 * badge σε αυτά.
 */
const DESK_WRITE_STATUSES: ReadonlySet<ProcessedMessageStatus> = new Set([
  'TICKETED',
  'APPENDED',
]);

/**
 * Δείχνει το badge «χωρίς ticket» όταν έτρεξε κανονικά (όχι shadow) αλλά οι
 * εγγραφές προς το Desk ήταν κλειστές (D29) — αλλιώς ένα `TICKETED` χωρίς
 * `deskTicketId` διαβάζεται σαν αποτυχία.
 *
 * **Ποτέ μαζί με το shadow badge**: εκεί δεν έγινε τίποτα προς τα έξω, οπότε
 * το `deskWritesEnabled` δεν έχει σημασία.
 *
 * `deskWritesEnabled` λείπει μόνο σε ιστορικά documents πριν το T69 — η
 * απουσία **δεν** σημαίνει `false` (το api τα γεμίζει `true`).
 */
export function showsDeskWritesDisabledBadge(
  status: ProcessedMessageStatus,
  shadowMode: boolean,
  deskWritesEnabled: boolean | null | undefined,
): boolean {
  return (
    !shadowMode &&
    deskWritesEnabled === false &&
    DESK_WRITE_STATUSES.has(status)
  );
}

/**
 * Ο λόγος που δεν υπάρχει `deskTicketId` σε ένα μήνυμα που κανονικά θα το
 * είχε (D29) — για να μην αφήνει η λεπτομέρεια κενό ή παύλα εκεί που ο
 * χειριστής περιμένει το ticket.
 *
 * Σε shadow mode επιστρέφει `null`: αυτή η περίπτωση την εξηγεί ήδη το
 * shadow badge της σελίδας, και τα δύο μηνύματα μαζί θα ήταν αντιφατικά.
 */
export function deskTicketMissingReason(
  status: ProcessedMessageStatus,
  deskTicketId: string | null,
  shadowMode: boolean,
  deskWritesEnabled: boolean | null | undefined,
): string | null {
  if (deskTicketId !== null) {
    return null;
  }

  if (!showsDeskWritesDisabledBadge(status, shadowMode, deskWritesEnabled)) {
    return null;
  }

  return (
    'Οι εγγραφές προς το Zoho Desk ήταν απενεργοποιημένες όταν έτρεξε αυτό ' +
    'το μήνυμα — δεν δημιουργήθηκε ticket.'
  );
}

/**
 * Τα στάδια της pipeline, όπως τα γράφει το `lastError` (`στάδιο:αιτία`).
 * Αντίγραφο του `PIPELINE_STAGES` του api — δεν εκτίθεται από το
 * `@auto-tickets/shared`, οπότε η λίστα μένει κλειστή και **ρητή**: ό,τι δεν
 * είναι εδώ δεν σπάει σε στάδιο και αιτία, δείχνεται ολόκληρο.
 */
const PIPELINE_STAGES = [
  'fetchContent',
  'normalize',
  'rules',
  'llm',
  'act',
  'finalize',
] as const;

export function parseLastError(
  lastError: string | null,
): { stage: string; detail: string } | null {
  if (lastError === null || lastError === '') {
    return null;
  }

  const separator = lastError.indexOf(':');
  const head = separator === -1 ? '' : lastError.slice(0, separator);

  if ((PIPELINE_STAGES as readonly string[]).includes(head)) {
    return { stage: head, detail: lastError.slice(separator + 1).trim() };
  }

  return { stage: '', detail: lastError };
}

const HEADLINE: Record<ProcessedMessageStatus, string> = {
  CLAIMED: 'Σε επεξεργασία — δεν υπάρχει απόφαση ακόμη',
  CLASSIFIED: 'Ταξινομήθηκε — εκκρεμεί η ενέργεια',
  TICKETED: 'Δημιουργήθηκε ticket',
  APPENDED: 'Προστέθηκε σε υπάρχον ticket',
  SKIPPED: 'Απορρίφθηκε — δεν δημιουργήθηκε ticket',
  NEEDS_REVIEW: 'Χρειάζεται ανθρώπινη κρίση',
  FAILED: 'Το σύστημα τα παράτησε μετά από επαναλαμβανόμενες αποτυχίες',
};

const TONE: Record<ProcessedMessageStatus, DecisionTone> = {
  CLAIMED: 'neutral',
  CLASSIFIED: 'neutral',
  TICKETED: 'success',
  APPENDED: 'success',
  SKIPPED: 'neutral',
  NEEDS_REVIEW: 'warning',
  FAILED: 'error',
};

/**
 * Η απάντηση στο «γιατί αυτό το email κατέληξε εκεί;», από ό,τι **υπάρχει**
 * στο read-model.
 *
 * Δύο πράγματα δεν αποθηκεύονται και πρέπει να ανασυντεθούν εδώ:
 *
 * - Το `decision` γράφεται **μόνο** στα `CREATE_TICKET` (finalize stage). Σε
 *   `SKIP` και `NEEDS_REVIEW` είναι `null`, οπότε η ταξινόμηση αναζητείται
 *   στη νεότερη εγγραφή audit — και δηλώνεται από πού ήρθε.
 * - Ο **κωδικός λόγου** (`NeedsReviewReason`/`SkipReason`) δεν αποθηκεύεται
 *   πουθενά. Ο λόγος συνάγεται με σειρά προτεραιότητας: σφάλμα σταδίου →
 *   διαπιστευτήρια → εμπιστοσύνη κάτω από το κατώφλι → εμπιστοσύνη τμήματος.
 *   Όταν τίποτα δεν εξηγεί την έκβαση, το λέμε — ποτέ κενό πλαίσιο.
 */
export function explainDecision(
  message: ProcessedMessageDetail,
  thresholds: Record<string, number> = {},
): DecisionExplanation {
  const status = message.status;
  const fromAudit =
    message.decision === null ? classificationFromAudits(message) : null;
  const classification = message.decision ?? fromAudit;

  const explanation: DecisionExplanation = {
    headline: HEADLINE[status] ?? String(status),
    reason: null,
    tone: TONE[status] ?? 'neutral',
    classification,
    classificationSource:
      message.decision !== null
        ? 'decision'
        : fromAudit !== null
          ? 'audit'
          : null,
    confidences: readConfidences(classification, thresholds),
  };

  if (status === 'SKIPPED') {
    explanation.reason = skipReason(message, classification);
  } else if (status === 'NEEDS_REVIEW' || status === 'FAILED') {
    explanation.reason = reviewReason(message, classification, thresholds);
  }

  return explanation;
}

function classificationFromAudits(
  message: ProcessedMessageDetail,
): ClassificationResult | null {
  // Η λίστα έρχεται νεότερη πρώτη από το api — η νεότερη προσπάθεια είναι
  // αυτή που εξηγεί την τρέχουσα κατάσταση.
  for (const audit of message.audits) {
    if (isClassification(audit.parsedResult)) {
      return audit.parsedResult;
    }
  }

  return null;
}

function isClassification(value: unknown): value is ClassificationResult {
  const candidate = value as ClassificationResult | null;

  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof candidate.isSupportRequest === 'boolean' &&
    typeof candidate.confidence === 'number'
  );
}

/**
 * Ποιο κατώφλι ισχύει εξαρτάται από **τι** έκρινε το μοντέλο: για «είναι
 * αίτημα» το κατώφλι αποδοχής, για «δεν είναι» το κατώφλι απόρριψης.
 */
function readConfidences(
  classification: ClassificationResult | null,
  thresholds: Record<string, number>,
): ConfidenceReading[] {
  if (classification === null) {
    return [];
  }

  const readings: ConfidenceReading[] = [
    reading(
      'Εμπιστοσύνη ταξινόμησης',
      classification.confidence,
      classification.isSupportRequest
        ? thresholds.llmSupportConfidenceThreshold
        : thresholds.llmNotSupportConfidenceThreshold,
    ),
  ];

  if (typeof classification.departmentConfidence === 'number') {
    readings.push(
      reading(
        'Εμπιστοσύνη τμήματος',
        classification.departmentConfidence,
        thresholds.llmDepartmentConfidenceThreshold,
      ),
    );
  }

  return readings;
}

function reading(
  label: string,
  value: number,
  threshold: number | undefined,
): ConfidenceReading {
  return {
    label,
    value,
    threshold: threshold ?? null,
    meetsThreshold: threshold === undefined ? null : value >= threshold,
  };
}

function skipReason(
  message: ProcessedMessageDetail,
  classification: ClassificationResult | null,
): string {
  if (message.decisionPath === 'RULE') {
    return (
      'Κόπηκε από κανόνα πριν φτάσει στο μοντέλο — αυτόματο μήνυμα, ' +
      'αποστολέας σε drop list ή domain σε blocked list.'
    );
  }

  if (classification !== null && !classification.isSupportRequest) {
    return 'Το μοντέλο έκρινε ότι δεν πρόκειται για αίτημα υποστήριξης.';
  }

  return 'Απορρίφθηκε χωρίς καταγεγραμμένο λόγο — δες το audit παρακάτω.';
}

function reviewReason(
  message: ProcessedMessageDetail,
  classification: ClassificationResult | null,
  thresholds: Record<string, number>,
): string {
  const failure = parseLastError(message.lastError);

  if (failure !== null) {
    return failure.stage === ''
      ? failure.detail
      : `Το στάδιο "${failure.stage}" απέτυχε: ${failure.detail}`;
  }

  if (classification === null) {
    return (
      'Δεν καταγράφηκε ταξινόμηση: το μοντέλο δεν έδωσε αξιοποιήσιμη ' +
      'απάντηση ή δεν κλήθηκε καθόλου.'
    );
  }

  if (classification.containsCredentials) {
    return (
      'Το μήνυμα περιέχει διαπιστευτήρια — δεν προωθείται αυτόματα, ' +
      'χρειάζεται ανθρώπινο μάτι.'
    );
  }

  const support = classification.isSupportRequest
    ? thresholds.llmSupportConfidenceThreshold
    : thresholds.llmNotSupportConfidenceThreshold;

  if (support !== undefined && classification.confidence < support) {
    return (
      `Χαμηλή εμπιστοσύνη ταξινόμησης: ${formatPercent(classification.confidence)} ` +
      `κάτω από το κατώφλι ${formatPercent(support)}.`
    );
  }

  const departmentThreshold = thresholds.llmDepartmentConfidenceThreshold;

  if (
    departmentThreshold !== undefined &&
    typeof classification.departmentConfidence === 'number' &&
    classification.departmentConfidence < departmentThreshold
  ) {
    return (
      `Χαμηλή εμπιστοσύνη τμήματος: ${formatPercent(classification.departmentConfidence)} ` +
      `κάτω από το κατώφλι ${formatPercent(departmentThreshold)}. ` +
      'Η ταξινόμηση στάθηκε, το τμήμα όχι (D20).'
    );
  }

  return (
    'Ο κωδικός του λόγου δεν αποθηκεύεται από το api — η ταξινόμηση και το ' +
    'audit παρακάτω δείχνουν τι είδε το μοντέλο.'
  );
}
