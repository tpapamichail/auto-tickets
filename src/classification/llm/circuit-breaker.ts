/**
 * Ελάχιστο interface — δέχεται τον `Logger` του Nest χωρίς να τον απαιτεί,
 * ώστε ο breaker να παραμένει καθαρή κλάση (δοκιμάζεται χωρίς DI).
 */
export interface CircuitBreakerLogger {
  warn(message: string): void;
  log(message: string): void;
}

/**
 * Τα κατώφλια δίνονται ως **συναρτήσεις** και όχι ως τιμές: διαβάζονται από το
 * snapshot ρυθμίσεων της τρέχουσας κλήσης (D17) τη στιγμή που χρειάζονται,
 * οπότε καμία ρύθμιση δεν «παγώνει» σε constructor και καμία δεν γίνεται
 * constant του κώδικα.
 *
 * Ο λόγος που δεν περνούν ως παράμετρος των μεθόδων, όπως στα stages: ο
 * breaker είναι **σύγχρονος και μακρόβιος** — η κατάστασή του ζει πέρα από
 * ένα μήνυμα, ενώ το snapshot ανήκει σε ένα job. Ο ιδιοκτήτης του
 * (`LlmClassifierService`) γεφυρώνει τα δύο.
 */
export interface CircuitBreakerOptions {
  failureThreshold: () => number | undefined;
  cooldownMs: () => number | undefined;
  /** Injectable clock ώστε το cooldown να δοκιμάζεται χωρίς αναμονή. */
  now?: () => number;
  logger?: CircuitBreakerLogger;
}

/**
 * Circuit breaker για τις κλήσεις στο LLM.
 *
 * Κατάσταση: `κλειστό → (N συνεχόμενες αποτυχίες) → ανοιχτό → (cooldown) →
 * half-open`. Στο half-open επιτρέπεται **μία** δοκιμαστική κλήση: ο
 * μετρητής αποτυχιών δεν μηδενίζεται από το πέρασμα του χρόνου, μόνο από
 * επιτυχία. Έτσι μία και μόνο αποτυχία μετά το cooldown ξανανοίγει αμέσως
 * το κύκλωμα, αντί να απαιτούνται άλλες N αποτυχίες που θα σήμαιναν N
 * περιττές κλήσεις σε ένα service που είναι ήδη γνωστό ως πεσμένο.
 *
 * Η κλάση **δεν** είναι `@Injectable`: το instance το φτιάχνει ο
 * `LlmClassifierService`. Έτσι η (stateful) κατάστασή του ζει όσο και ο
 * ιδιοκτήτης του και δεν διαρρέει ανάμεσα σε tests που φτιάχνουν νέο
 * testing module.
 */
export class CircuitBreaker {
  private consecutiveFailures = 0;
  private openedAt: number | null = null;

  constructor(private readonly options: CircuitBreakerOptions) {}

  /**
   * `true` → μην καλέσεις το LLM. Η μετάβαση «ανοιχτό → half-open» γίνεται
   * εδώ, γιατί εδώ είναι το μόνο σημείο όπου ο breaker κοιτά το ρολόι.
   */
  isOpen(): boolean {
    if (this.openedAt === null) {
      return false;
    }

    const cooldownMs = this.cooldownMs();
    const elapsed = this.now() - this.openedAt;

    if (elapsed < cooldownMs) {
      return true;
    }

    this.openedAt = null;
    this.options.logger?.log(
      `Το circuit breaker του LLM έκλεισε μετά από ${elapsed}ms cooldown — επιτρέπεται δοκιμαστική κλήση.`,
    );
    return false;
  }

  recordFailure(): void {
    this.consecutiveFailures += 1;

    const threshold = this.failureThreshold();

    if (this.openedAt !== null || this.consecutiveFailures < threshold) {
      return;
    }

    this.openedAt = this.now();
    this.options.logger?.warn(
      `Το circuit breaker του LLM άνοιξε μετά από ${this.consecutiveFailures} συνεχόμενες αποτυχίες ` +
        `(κατώφλι ${threshold}) — οι επόμενες κλήσεις πάνε σε NEEDS_REVIEW για ${this.cooldownMs()}ms.`,
    );
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openedAt = null;
  }

  /** Μόνο για tests και για χειροκίνητη επαναφορά — ποτέ στη ροή απόφασης. */
  reset(): void {
    this.consecutiveFailures = 0;
    this.openedAt = null;
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /**
   * Άκυρη ρύθμιση → `Infinity`, δηλαδή breaker που δεν ανοίγει ποτέ. Δεν
   * βάζουμε «λογικό» fallback: μια αυθαίρετη σταθερή τιμή θα έκρυβε τη
   * λάθος ρύθμιση, ενώ το settings schema έχει ήδη default (5). Η μόνη εγγύηση
   * που δεν επιτρέπεται να σπάσει είναι ότι ο breaker δεν πετά ποτέ.
   */
  private failureThreshold(): number {
    return CircuitBreaker.finiteOr(this.options.failureThreshold, Infinity);
  }

  /** Άκυρο cooldown → `0`, δηλαδή το κύκλωμα κλείνει στην αμέσως επόμενη κλήση. */
  private cooldownMs(): number {
    return CircuitBreaker.finiteOr(this.options.cooldownMs, 0);
  }

  private static finiteOr(
    read: () => number | undefined,
    fallback: number,
  ): number {
    let value: number | undefined;

    try {
      value = read();
    } catch {
      return fallback;
    }

    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? value
      : fallback;
  }
}
