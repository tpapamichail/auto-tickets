import {
  DECISION_KINDS,
  DECISION_PATHS,
  NEEDS_REVIEW_REASONS,
  SKIP_REASONS,
  type DecisionKind,
  type DecisionPath,
  type NeedsReviewReason,
  type SkipReason,
} from '@auto-tickets/shared';

import { Classification } from '../classification/llm/classification.schema';
import { BlockReason, RedactionHit } from '../common/text/redactor';
import type { SettingsSnapshot } from '../config/settings.types';

/**
 * Το **συμβόλαιο της pipeline**. Ό,τι περνά ανάμεσα στα stages
 * (`fetchContent → normalize → redact → ruleEngine → [llmClassifier] →
 * decide → act → finalize`) ορίζεται εδώ και μόνο εδώ.
 *
 * Κανόνας: κανένα stage δεν ορίζει δικό του «context» ή «απόφαση». Αν
 * χρειάζεται νέο πεδίο, προστίθεται εδώ ως προαιρετικό.
 */

/**
 * Το αποτέλεσμα του LLM, όπως το επικυρώνει το zod schema του T19. Είναι
 * **alias**, όχι νέος τύπος: μία πηγή αλήθειας παραμένει το
 * `ClassificationSchema`. Το όνομα `ClassificationResult` κρατιέται επειδή
 * έτσι αναφέρεται στην προδιαγραφή, στο `ARCHITECTURE.md` και στο
 * `processed-message.schema.ts`.
 */
export type ClassificationResult = Classification;

/**
 * Ποιος έκρινε — ο κανόνας, το μοντέλο, το thread matching ή το fallback
 * μονοπάτι όταν όλα τα άλλα απέτυχαν.
 *
 * Οι τιμές πρέπει να είναι **ακριβώς** το enum του `decisionPath` στο
 * `processed-message.schema.ts` (εκεί υπάρχει επιπλέον το `null`, που
 * σημαίνει «δεν έχει ληφθεί ακόμη απόφαση» — στην pipeline αυτό
 * εκφράζεται με απουσία του πεδίου). Απόκλιση των δύο λιστών σημαίνει ότι
 * η Mongo θα απορρίπτει έγκυρες αποφάσεις· το
 * `pipeline.types.spec.ts` το κατοχυρώνει με test.
 *
 * Η λίστα ζει στο `@auto-tickets/shared` (T41) — την ίδια βλέπουν το enum της
 * Mongo, η αναφορά του shadow report και το UI.
 */
export { DECISION_PATHS };

export type { DecisionPath };

/**
 * Λόγοι απόρριψης — **closed enum**, όχι ελεύθερο κείμενο.
 *
 * Γιατί: το `reason` δεν είναι μήνυμα προς άνθρωπο· είναι το κλειδί πάνω στο
 * οποίο μετράμε (μετρικές T24), φιλτράρουμε στο shadow report (T23) και
 * γράφουμε ιστορικό στη Mongo. Ελεύθερο string σημαίνει ότι δύο stages
 * μπορούν να γράψουν «blocked domain» και «BLOCKED_DOMAIN» για το ίδιο
 * γεγονός και καμία αναφορά δεν συμφωνεί ποτέ. Η διάγνωση δεν χάνεται: πάει
 * στο προαιρετικό `detail`.
 *
 * | κωδικός | από πού |
 * |---|---|
 * | `AUTO_SUBMITTED` | rule #1 — `Auto-Submitted` / `Precedence: bulk\|list` / `X-Autoreply` (D5, D7) |
 * | `DROP_SENDER` | rule #2 — sender σε `DROP_SENDERS` |
 * | `BLOCKED_DOMAIN` | rule #4 — domain σε `BLOCKED_DOMAINS`, subdomain-aware (D5) |
 * | `NOT_SUPPORT_REQUEST` | LLM: `isSupportRequest: false` **με** confidence πάνω από το threshold |
 */
export { SKIP_REASONS };

export type { SkipReason };

/**
 * Λόγοι που κάτι πάει σε ανθρώπινη κρίση — επίσης **closed enum**.
 *
 * Καλύπτει όλα τα σημεία όπου η προδιαγραφή απαιτεί «σε αμφιβολία →
 * `NEEDS_REVIEW`, ποτέ σιωπηλή απόρριψη».
 *
 * | κωδικός | πότε |
 * |---|---|
 * | `LOW_CONFIDENCE` | το confidence του LLM κάτω από το `CONFIDENCE_THRESHOLD` |
 * | `LOW_DEPARTMENT_CONFIDENCE` | το `departmentConfidence` κάτω από το `llmDepartmentConfidenceThreshold` (D20) |
 * | `LLM_UNAVAILABLE` | circuit breaker ανοιχτό ή timeout (D10) |
 * | `LLM_INVALID_OUTPUT` | η απάντηση δεν περνά το `ClassificationSchema` (schema-miss) |
 * | `LLM_ERROR` | σφάλμα του OpenRouter που δεν είναι schema-miss |
 * | `CONTENT_UNAVAILABLE` | το σώμα/headers του email δεν ανακτήθηκαν |
 * | `CONTENT_EMPTY` | μετά το normalize δεν έμεινε κείμενο για ταξινόμηση |
 * | `CONTAINS_CREDENTIALS` | δεσμευμένο για policy που θα απαιτεί ανθρώπινο μάτι (D6: σήμερα μόνο tag) |
 * | `CONTENT_BLOCKED_SENSITIVE` | ο redactor έκρινε fail-closed ότι το κείμενο δεν φεύγει (T59) — `ctx.redactionBlock` |
 */
export { NEEDS_REVIEW_REASONS };

export type { NeedsReviewReason };

/**
 * Το «κεφάλι» ενός μηνύματος όπως το επιστρέφει το `messages/view` του Zoho
 * Mail. **Κανονικό συμβόλαιο**: ο `ZohoMailClient` (T09) κάνει import από εδώ
 * αντί να ορίσει δικό του — η pipeline δεν πρέπει να ξέρει τη μορφή που
 * γυρίζει το Zoho.
 *
 * Ευθύνη του client είναι η μετάφραση: το Zoho επιστρέφει το `receivedTime`
 * ως **epoch millis σε string** — εδώ φτάνει πάντα `Date`, ίδιος τύπος με το
 * `processed_messages.receivedTime`. Ομοίως το `fromAddress` φτάνει
 * κανονικοποιημένο (μόνο η διεύθυνση, πεζά, χωρίς display name), γιατί πάνω
 * του τρέχουν τα `DROP_SENDERS` / `BLOCKED_DOMAINS` και η αναζήτηση επαφής
 * στο Desk.
 *
 * Τα προαιρετικά πεδία υπάρχουν επειδή τα χρειάζεται το `act` stage και όχι
 * «για κάθε ενδεχόμενο»: το `fromName` για `createContact` όταν η επαφή δεν
 * υπάρχει, το `hasAttachment` για να σημειωθεί στο ticket ότι το πρωτότυπο
 * email είχε συνημμένα (δεν μεταφέρονται).
 */
export interface MailMessageSummary {
  readonly messageId: string;
  readonly folderId: string;
  readonly fromAddress: string;
  readonly subject: string;
  readonly receivedTime: Date;
  readonly fromName?: string;
  readonly hasAttachment?: boolean;
}

/**
 * Η ενέργεια που αποφασίστηκε για το μήνυμα. Discriminated union στο `kind`:
 * το `act` stage κάνει εξαντλητικό `switch` και ο compiler εγγυάται ότι καμία
 * περίπτωση δεν ξεχνιέται.
 *
 * - `CREATE_TICKET` — φέρνει μαζί του ολόκληρο το `ClassificationResult`,
 *   γιατί το `act` χρειάζεται subject/summary/priority/category/tags και το
 *   `finalize` το γράφει στο `classification_audit`.
 * - `APPEND_TO_TICKET` — μόνο το ticket id· προκύπτει από το
 *   `thread_ticket_map` (rule #3) **χωρίς** κλήση στο LLM.
 * - `NEEDS_REVIEW` / `SKIP` — κωδικός λόγου από closed enum + προαιρετικό
 *   `detail` για ανθρώπινη διάγνωση (ποτέ περιεχόμενο email — δες
 *   `ARCHITECTURE.md`, «Ποτέ περιεχόμενο email στα logs»).
 *
 * Το `skippedRuleKey` του `SKIP` (D28) είναι το `key` του κανόνα τακτοποίησης
 * που ταίριαξε το μοντέλο — **δεδομένο**, όχι λόγος: ο `SkipReason` μένει
 * `NOT_SUPPORT_REQUEST` και κανείς δεν αποφασίζει διαφορετικά εξαιτίας του. Η
 * μετάφρασή του σε φάκελο/ετικέτα γίνεται ντετερμινιστικά αργότερα, από το
 * ίδιο snapshot ρυθμίσεων.
 */
export type Decision =
  | { kind: 'CREATE_TICKET'; classification: ClassificationResult }
  | { kind: 'APPEND_TO_TICKET'; deskTicketId: string }
  | { kind: 'NEEDS_REVIEW'; reason: NeedsReviewReason; detail?: string }
  | {
      kind: 'SKIP';
      reason: SkipReason;
      detail?: string;
      skippedRuleKey?: string;
    };

/** Οι τιμές του `kind` ως runtime λίστα (μετρικές, αναφορές, tests). */
export { DECISION_KINDS };

export type { DecisionKind };

/**
 * Ό,τι κουβαλά η pipeline από stage σε stage. Ξεκινά με **μόνο** το
 * `zohoMessageId`, το `summary` και το `settings`· κάθε stage προσθέτει το
 * δικό του πεδίο. Όλα τα υπόλοιπα είναι προαιρετικά ακριβώς επειδή σε κάθε
 * σημείο η pipeline μπορεί να τερματίσει νωρίς (π.χ. rule #1 → `SKIP` χωρίς
 * να ζητηθεί ποτέ σώμα από το LLM).
 *
 * Κρίσιμη διάκριση — τρία πεδία κειμένου και **μία απαγόρευση**:
 *
 * - `bodyText`: το **πλήρες** κείμενο, πηγαίνει στο Desk. Τίθεται **πάντα**,
 *   ακόμη και όταν η λογοκρισία μπλόκαρε το μήνυμα: ο agent πρέπει να δει τα
 *   πάντα.
 * - `redactedText`: το λογοκριμένο σώμα. Μόνο αυτό φεύγει προς το LLM.
 * - `redactedSubject`: το λογοκριμένο θέμα. Μόνο αυτό φεύγει προς το LLM —
 *   **ποτέ** το `summary.subject`, που είναι αυτούσιο header.
 *
 * Η απαγόρευση: όταν το `redactionBlock` είναι ορισμένο, **κανένα** κείμενο δεν
 * επιτρέπεται να φύγει προς το LLM, και τα δύο redacted πεδία μένουν
 * `undefined`. Δεν επιτρέπεται ποτέ το ανάποδο.
 */
export interface PipelineContext {
  zohoMessageId: string;
  summary: MailMessageSummary;
  /**
   * Οι ρυθμίσεις όπως ίσχυαν όταν ξεκίνησε αυτό το job (D17, T30). Η
   * `TriagePipeline.run()` καλεί `SettingsService.snapshot()` **μία φορά**,
   * πριν το `fetchContent`, και το αποτέλεσμα ταξιδεύει εδώ αμετάβλητο μέχρι
   * το τέλος. Τα stages διαβάζουν **μόνο** από εδώ — ποτέ δικιά τους κλήση
   * `snapshot()` — αλλιώς ένα μήνυμα θα μπορούσε να περάσει το `llm` stage με
   * το παλιό κατώφλι και το `act` stage με το νέο. **Δεν** είναι
   * προαιρετικό: ένα job χωρίς ρυθμίσεις δεν μπορεί να ξεκινήσει. Το
   * αντικείμενο είναι ήδη immutable (το `SettingsService` το παγώνει) και το
   * `readonly` εδώ εμποδίζει ένα stage να το αντικαταστήσει με δικό του.
   */
  readonly settings: SettingsSnapshot;
  /** Headers από `GET /messages/{id}/originalmessage` (D7), lowercase κλειδιά. */
  rawHeaders?: Record<string, string>;
  /**
   * Το κλειδί νήματος (rule #3). **Δεν** έρχεται από το Zoho — κανένα endpoint
   * του Mail δεν επιστρέφει threadId — αλλά παράγεται από τα RFC 5322 headers
   * στο `fetch-content` stage, που τρέχει πριν τον rule engine. Δες
   * `thread-key.ts`.
   */
  threadId?: string;
  /** Πλήρες κανονικοποιημένο κείμενο — πάει στο Desk. */
  bodyText?: string;
  /** Κείμενο μετά τον redactor — **μόνο** αυτό πάει στο LLM. */
  redactedText?: string;
  /** Redacted θέμα — **μόνο** αυτό πάει στο LLM, ποτέ το `summary.subject`. */
  redactedSubject?: string;
  /**
   * Όταν τίθεται, το κείμενο **δεν** επιτρέπεται να φύγει προς το LLM: ο
   * redactor έκρινε fail-closed (private key, πολλά μυστικά, dump, κείμενο κατά
   * βάση ευαίσθητο, ή αστοχία scanning). Ο classifier το ελέγχει **πρώτο**.
   */
  redactionBlock?: BlockReason;
  /** Τύπος και θέση των λογοκριμένων τιμών του **σώματος** — ποτέ η τιμή. */
  redactionHits?: readonly RedactionHit[];
  decision?: Decision;
  decisionPath?: DecisionPath;
  /**
   * **Το rerun του χειριστή ζητά φρέσκια κρίση** (D33, T83). Έρχεται από το
   * payload του job και ισχύει **μόνο** γι' αυτό το πέρασμα: το llm stage
   * προσπερνά το replay store του `classification_audit` και ρωτά ξανά το
   * μοντέλο. Χωρίς αυτό, το rerun θα διάβαζε την αποθηκευμένη απόφαση και θα
   * κατέληγε στο ίδιο `NEEDS_REVIEW` — κουμπί που φαίνεται να δουλεύει και δεν
   * κάνει τίποτα.
   *
   * `readonly` και προαιρετικό: κανένα stage δεν το θέτει, και η απουσία του
   * είναι η κανονική περίπτωση (κάθε job του poller και κάθε retry).
   */
  readonly forceFreshClassification?: boolean;
}
