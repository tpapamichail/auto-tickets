import { DefaultJobOptions } from 'bullmq';

/**
 * Όνομα του BullMQ queue για το triage pipeline. Χρησιμοποιείται και ως
 * job name (T15) — δεν χρειάζεται ξεχωριστό namespace.
 */
export const TRIAGE_QUEUE_NAME = 'triage';

/** DI token για το shared `ioredis` connection που καταναλώνει το BullMQ. */
export const QUEUE_REDIS_CONNECTION = Symbol('QUEUE_REDIS_CONNECTION');

/** DI token για το BullMQ `Queue` instance του triage queue. */
export const TRIAGE_QUEUE = Symbol('TRIAGE_QUEUE');

/**
 * Payload ενός triage job. **Μόνο το ID** — ποτέ περιεχόμενο email (θέμα,
 * σώμα, headers, attachments). Ο worker (T15) φέρνει το περιεχόμενο μέσω
 * `ZohoMailClient.getContent(zohoMessageId)` όταν επεξεργάζεται το job.
 *
 * `jobId` στο `.add()` πρέπει να είναι το ίδιο `zohoMessageId` — δεύτερο
 * επίπεδο dedup πάνω από το claim-before-work του Mongo (βλ. T02/T11).
 */
export interface TriageJobData {
  zohoMessageId: string;
  /**
   * **Μόνο το rerun του χειριστή** (D33, T83): το llm stage προσπερνά το
   * replay store του `classification_audit` και ρωτά ξανά το μοντέλο.
   *
   * Ταξιδεύει **μόνο** μέσα σε αυτό το payload και αφορά **μόνο** αυτό το
   * πέρασμα: δεν είναι ρύθμιση και δεν υπάρχει καθολικός διακόπτης. Ένα job
   * χωρίς αυτό (poller, claim reaper, retry του BullMQ) διατηρεί την εγγύηση
   * «μία ταξινόμηση ανά μήνυμα» αναλλοίωτη — γι' αυτό είναι προαιρετικό και
   * ποτέ `true` εξ ορισμού. Το audit μένει append-only (D30): η νέα κρίση
   * γράφεται δίπλα στην παλιά.
   */
  forceFreshClassification?: boolean;
}

/** Αριθμός προσπαθειών πριν το job θεωρηθεί οριστικά αποτυχημένο. */
export const TRIAGE_JOB_ATTEMPTS = 5;

/** Βάση καθυστέρησης (ms) για το exponential backoff μεταξύ προσπαθειών. */
export const TRIAGE_JOB_BACKOFF_DELAY_MS = 5_000;

/**
 * Ποσοστό jitter πάνω στο exponential backoff (0–1). Το built-in
 * `exponential` backoff strategy του BullMQ (>=5.x) υποστηρίζει native το
 * πεδίο `jitter` σε `BackoffOptions` — δεν χρειάζεται custom backoff
 * strategy δηλωμένη στον Worker (βλ. `node_modules/bullmq/.../backoffs.js`).
 */
export const TRIAGE_JOB_BACKOFF_JITTER = 0.2;

/**
 * Default job options του triage queue.
 * - `removeOnComplete`: κρατά ολοκληρωμένα jobs 24 ώρες (audit/μετρικές).
 * - `removeOnFail: false`: κρατά ΟΛΑ τα failed jobs για πάντα — σκόπιμο,
 *   ώστε να μη χάνεται ποτέ αίτημα σιωπηλά.
 */
export const triageDefaultJobOptions: DefaultJobOptions = {
  attempts: TRIAGE_JOB_ATTEMPTS,
  backoff: {
    type: 'exponential',
    delay: TRIAGE_JOB_BACKOFF_DELAY_MS,
    jitter: TRIAGE_JOB_BACKOFF_JITTER,
  },
  removeOnComplete: { age: 86_400 },
  removeOnFail: false,
};
