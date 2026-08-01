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

// ── Replay lab (D34, T87) ────────────────────────────────────────

/**
 * Όνομα του BullMQ queue του replay lab — **δική του ουρά**, στο ίδιο Redis
 * (D34). Το triage δεν περιμένει ποτέ πίσω από πείραμα: το replay τρέχει σε
 * έναν worker με concurrency 1, οπότε τα ζωντανά emails έχουν προτεραιότητα εξ
 * ορισμού. Χρησιμοποιείται και ως job name, όπως στο triage.
 */
export const REPLAY_QUEUE_NAME = 'replay';

/** DI token για το BullMQ `Queue` instance του replay queue. */
export const REPLAY_QUEUE = Symbol('REPLAY_QUEUE');

/**
 * Payload ενός replay job. **Μόνο το id του run** — φίλτρα, candidate config
 * και μετρητές ζουν στο `replay_runs` και είναι η πηγή αλήθειας· ένα αντίγραφό
 * τους στο job θα μπορούσε να διαφωνήσει με το document. Καμία συμβολοσειρά
 * email δεν ταξιδεύει εδώ, με τον ίδιο κανόνα του `TriageJobData`.
 */
export interface ReplayJobData {
  runId: string;
}

/**
 * `jobId` ανά run: δεύτερο επίπεδο dedup πάνω από τη μετάβαση
 * `PENDING → RUNNING` του repository — δύο `add()` για το ίδιο run παράγουν
 * ένα job, δωρεάν.
 */
export function replayJobId(runId: string): string {
  return `replay-${runId}`;
}

/**
 * **Ένας worker, ένα run τη φορά** (D34). Σταθερά και όχι
 * `queueConcurrency`: το concurrency του triage ρυθμίζεται για throughput
 * ζωντανών emails, ενώ αυτό εδώ είναι εγγύηση απομόνωσης — ένα πείραμα που
 * τρέχει παράλληλα με άλλο διπλασιάζει τη χρέωση και μπερδεύει τους μετρητές.
 */
export const REPLAY_QUEUE_CONCURRENCY = 1;

/**
 * Default job options του replay queue.
 *
 * - `attempts: 1` — **καμία αυτόματη επανάληψη**, σε αντίθεση με το triage.
 *   Ένα run που ξανάτρεχε από την αρχή θα ξαναχρέωνε ό,τι είχε ήδη τρέξει, και
 *   ούτως ή άλλως η μετάβαση `PENDING → RUNNING` θα απέρριπτε τη δεύτερη
 *   προσπάθεια (το run δεν είναι πια `PENDING`) — δηλαδή ένα σιωπηλό no-op που
 *   μοιάζει με επανάληψη. Ένα κομμένο run ξαναπιάνεται **χειροκίνητα**, ως νέο
 *   run· κανένα auto-resume στη v1 (D34, ρητά).
 * - `removeOnFail: false` — ίδιος κανόνας με το triage: τίποτα δεν χάνεται
 *   σιωπηλά.
 */
export const replayDefaultJobOptions: DefaultJobOptions = {
  attempts: 1,
  removeOnComplete: { age: 86_400 },
  removeOnFail: false,
};
