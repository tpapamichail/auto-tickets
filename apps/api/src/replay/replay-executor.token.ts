import type { ResolvedReplayCandidateConfig } from '@auto-tickets/shared';

import type { ReplayCorpusEntry } from '../persistence/repositories/classification-audit.repository';
import type {
  InsertReplayNewDecision,
  InsertReplayUsage,
} from '../persistence/repositories/replay-result.repository';

/**
 * Το συμβόλαιο ανάμεσα στον κύκλο ζωής του run (T87) και στην εκτέλεση ενός
 * μηνύματος (T88).
 *
 * **Γιατί interface και όχι κατευθείαν η υλοποίηση:** ο processor είναι
 * μεταφορά — ουρά, μεταβάσεις κατάστασης, μετρητές. Η κλήση στο μοντέλο είναι
 * η μόνη επικίνδυνη πράξη του replay (χρέωση, δίκτυο, prompt που ξαναφεύγει
 * προς πάροχο — D34, «το τίμημα»). Με το όριο εδώ, ο κύκλος ζωής τεστάρεται
 * χωρίς κανένα δίκτυο και η απομόνωση του D34 φαίνεται στον constructor του
 * T88: ο executor **δεν έχει** Zoho clients, ούτε εγγραφή στο
 * `classification_audit`.
 */
export const REPLAY_EXECUTOR = Symbol('REPLAY_EXECUTOR');

/**
 * Ό,τι χρειάζεται ένα μήνυμα για να ξανακριθεί. Τίποτα παραπάνω:
 *
 * - `entry` — η **τελευταία** εγγραφή audit του μηνύματος μαζί με την απόφαση
 *   που ισχύει σήμερα (`sentPrompt` για το user message, `classification` +
 *   `status`/`decisionPath` ως «παλιά απόφαση» για το diff).
 * - `candidateConfig` — το **επιλυμένο** snapshot του πειράματος (μοντέλο,
 *   θερμοκρασία, κατώφλια, οι τρεις λίστες). Ο executor δεν διαβάζει ποτέ τις
 *   τρέχουσες ρυθμίσεις: το run πρέπει να τρέχει με ό,τι δηλώθηκε όταν
 *   ξεκίνησε, ακόμη κι αν κάποιος αλλάξει ρυθμίσεις στο μεταξύ.
 * - `runId` — correlation id για τα logs, τίποτα άλλο· το `ReplayResult` το
 *   γράφει ο processor.
 */
export interface ReplayExecutionRequest {
  readonly runId: string;
  readonly entry: ReplayCorpusEntry;
  readonly candidateConfig: ResolvedReplayCandidateConfig;
}

/**
 * Η «νέα» πλευρά ενός `ReplayResult` — ακριβώς τα πεδία που δεν μπορεί να
 * ξέρει ο processor. Το `runId`/`auditId`/`zohoMessageId` και η παλιά απόφαση
 * έρχονται από το `entry` και τα συμπληρώνει ο processor, ώστε να υπάρχει
 * **ένας** γραφέας στο `replay_results`.
 *
 * `error` σημαίνει «το πείραμα δεν έβγαλε κρίση για αυτό το μήνυμα» και είναι
 * **κωδικός**, ποτέ ελεύθερο κείμενο (π.χ. `SCHEMA_MISMATCH`,
 * `CIRCUIT_OPEN`) — μηνύματα σφαλμάτων μπορεί να κουβαλούν περιεχόμενο email.
 * Ένα αποτέλεσμα με `error` μετριέται `failed` και το run **συνεχίζει**.
 */
export interface ReplayExecution {
  readonly newDecision: InsertReplayNewDecision | null;
  readonly changed: boolean;
  readonly changedFields: string[];
  /** `null` όταν δεν έγινε ποτέ κλήση (π.χ. breaker ανοιχτός). */
  readonly usage: InsertReplayUsage | null;
  readonly error?: string;
}

/**
 * Η εκτέλεση ενός μηνύματος. **Δεν γράφει τίποτα** — επιστρέφει.
 *
 * Επιτρέπεται να πετάξει: ο processor το μεταφράζει σε `ReplayResult` με
 * `error` και `failed++`, και το run προχωρά στο επόμενο μήνυμα. Μια αποτυχία
 * του πειράματος είναι **δεδομένο** του πειράματος, όχι λόγος να σταματήσει.
 */
export interface ReplayExecutor {
  execute(request: ReplayExecutionRequest): Promise<ReplayExecution>;
}
