import type { ZohoService } from '../../persistence/schemas/oauth-token.schema';

/**
 * Τυποποιημένα σφάλματα του domain που **διασχίζουν** modules.
 *
 * Σημείωση: το `ZohoAuthError` (αποτυχία απόκτησης access token) ζει μαζί
 * με τον κάτοχό του, στο `zoho/auth/zoho-auth.service.ts` (T08), και δεν
 * μετακινείται εδώ — το πετά και το καταναλώνει το ίδιο module.
 */

/**
 * Επιτρεπτή μορφή για την προαιρετική `reason`. Είναι σκόπιμα στενή:
 * γράμματα, αριθμοί, κενά και ελάχιστα σημεία στίξης — **χωρίς τελείες,
 * χωρίς `:`, `"`, `{`, `/`**. Τα tokens του Zoho (`1000.xxx.yyy`), τα URLs
 * και τα JSON σώματα απαντήσεων δεν περνούν αυτόν τον έλεγχο, οπότε ούτε
 * ένα λάθος call site δεν μπορεί να τα διαρρεύσει στο μήνυμα.
 */
const SAFE_REASON = /^[\p{L}\p{N} ,()\-–]{1,80}$/u;

export interface ZohoApiErrorDetails {
  readonly service: ZohoService;
  /** HTTP method της κλήσης που απέτυχε. */
  readonly method: string;
  /** **Μόνο** το path, χωρίς query string (το query κουβαλά PII). */
  readonly endpoint: string;
  /** `null` όταν δεν έφτασε ποτέ απάντηση (timeout / σφάλμα δικτύου). */
  readonly status: number | null;
  /** Πόσες HTTP κλήσεις έγιναν συνολικά πριν τα παρατήσουμε. */
  readonly attempts: number;
  /** Σύντομη, **σταθερή** αιτία — ποτέ σώμα απάντησης ή δεδομένα χρήστη. */
  readonly reason?: string;
}

/**
 * Αποτυχία κλήσης προς API του Zoho: είτε εξαντλήθηκαν οι επαναλήψεις
 * (429/5xx/401), είτε το σφάλμα δεν επαναλαμβάνεται (400/404).
 *
 * **Δεν διαρρέει ποτέ** access token, headers, σώμα απάντησης ή query
 * string. Κρατά μόνο service, method, endpoint, status και αριθμό
 * προσπαθειών — αρκετά για διάγνωση, τίποτα για διαρροή.
 */
export class ZohoApiError extends Error {
  readonly service: ZohoService;
  readonly method: string;
  readonly endpoint: string;
  readonly status: number | null;
  readonly attempts: number;
  readonly reason?: string;

  constructor(details: ZohoApiErrorDetails) {
    super(ZohoApiError.buildMessage(details));
    this.name = 'ZohoApiError';
    this.service = details.service;
    this.method = details.method;
    this.endpoint = details.endpoint;
    this.status = details.status;
    this.attempts = details.attempts;

    const reason = ZohoApiError.safeReason(details.reason);
    if (reason !== undefined) {
      this.reason = reason;
    }
  }

  /**
   * `true` για σφάλματα που αξίζει να ξαναδοκιμαστούν **αργότερα**, σε
   * επίπεδο job (BullMQ retry): rate limit, 5xx, ή καθόλου απάντηση.
   * Ένα 400/404 δεν θα γίνει σωστό επειδή περιμέναμε.
   */
  get transient(): boolean {
    if (this.status === null) {
      return true;
    }
    return this.status === 429 || this.status >= 500;
  }

  private static safeReason(reason?: string): string | undefined {
    return reason !== undefined && SAFE_REASON.test(reason)
      ? reason
      : undefined;
  }

  private static buildMessage(details: ZohoApiErrorDetails): string {
    const reason = ZohoApiError.safeReason(details.reason);
    const outcome =
      details.status === null
        ? (reason ?? 'δεν ήρθε απάντηση')
        : `HTTP ${details.status}${reason !== undefined ? ` (${reason})` : ''}`;
    const attempts =
      details.attempts === 1
        ? '1 προσπάθεια'
        : `${details.attempts} προσπάθειες`;

    return (
      `Η κλήση ${details.service} ${details.method} ${details.endpoint} ` +
      `απέτυχε: ${outcome} — ${attempts}.`
    );
  }
}

/**
 * Optimistic locking conflict στο `settings.repository.ts` (D17, T27): το
 * `expectedVersion` που στάλθηκε δεν ταιριάζει με το τρέχον `version` του
 * `app_settings`. Κάποιος άλλος πρόλαβε να γράψει ανάμεσα στο διάβασμα και
 * στην αποθήκευση — χωρίς αυτό τον έλεγχο, δύο ταυτόχρονα PUT από δύο
 * καρτέλες του UI θα έχαναν σιωπηλά το ένα από τα δύο σετ αλλαγών.
 *
 * `actualVersion: null` σημαίνει ότι δεν υπάρχει καν έγγραφο ρυθμίσεων ακόμη
 * — μόνο `expectedVersion: 0` είναι αποδεκτό σε αυτή την περίπτωση.
 */
export class SettingsVersionConflictError extends Error {
  readonly expectedVersion: number;
  readonly actualVersion: number | null;

  constructor(expectedVersion: number, actualVersion: number | null) {
    super(
      actualVersion === null
        ? `Οι ρυθμίσεις δεν υπάρχουν ακόμη — αναμενόταν expectedVersion 0, δόθηκε ${expectedVersion}.`
        : `Οι ρυθμίσεις άλλαξαν από άλλη ενέργεια: αναμενόταν version ${expectedVersion}, το τρέχον είναι ${actualVersion}.`,
    );
    this.name = 'SettingsVersionConflictError';
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}
