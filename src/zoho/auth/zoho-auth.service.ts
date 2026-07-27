import { Injectable, Logger } from '@nestjs/common';

import { AppConfigService } from '../../config/app-config.service';
import {
  TokenCipher,
  TokenDecryptionError,
} from '../../common/crypto/token-cipher';
import { OAuthTokenRepository } from '../../persistence/repositories/oauth-token.repository';
import { ZohoService } from '../../persistence/schemas/oauth-token.schema';

export type { ZohoService };

const TOKEN_ENDPOINT_PATH = '/oauth/v2/token';

/**
 * Το access token του Zoho ζει 1 ώρα. Το θεωρούμε ληγμένο 5' νωρίτερα,
 * δηλαδή ανανεώνεται στα 55' — ώστε καμία κλήση να μην ξεκινήσει με token
 * που θα λήξει στο μεταξύ.
 *
 * Το περιθώριο εφαρμόζεται **μόνο στον έλεγχο**, ποτέ στο αποθηκευμένο
 * `expiresAt`: στη Mongo γράφεται η πραγματική λήξη (`now + expires_in`).
 * Αν το αφαιρούσαμε κατά την αποθήκευση, το περιθώριο θα εφαρμοζόταν δύο
 * φορές μετά από restart (10' αντί για 5') και θα χανόταν η αληθινή
 * ημερομηνία λήξης για διαγνωστικούς σκοπούς.
 */
const EXPIRY_SKEW_MS = 5 * 60_000;

/**
 * Επιτρεπτή μορφή για κωδικό σφάλματος του Zoho που μπαίνει σε μήνυμα
 * σφάλματος (`invalid_client`, `invalid_code`, ...). Τα tokens του Zoho
 * έχουν μορφή `1000.xxx.yyy` — οι τελείες **δεν** επιτρέπονται εδώ, οπότε
 * ένα token δεν μπορεί ποτέ να περάσει ως «κωδικός σφάλματος».
 */
const SAFE_ERROR_CODE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

interface CachedToken {
  accessToken: string;
  expiresAt: Date;
}

interface ServiceState {
  cached: CachedToken | null;
  /** Το in-flight refresh **αυτού** του service — mutex ανά service. */
  refreshPromise: Promise<string> | null;
}

/**
 * Αποτυχία απόκτησης access token. Το μήνυμα περιέχει μόνο το service, το
 * HTTP status και —όταν είναι ασφαλής— τον κωδικό σφάλματος του Zoho.
 * Ποτέ token, ποτέ client secret, ποτέ σώμα απάντησης.
 */
export class ZohoAuthError extends Error {
  constructor(
    readonly service: ZohoService,
    reason: string,
  ) {
    super(`Αποτυχία απόκτησης access token για ${service}: ${reason}`);
    this.name = 'ZohoAuthError';
  }
}

/**
 * Token manager του Zoho με **ανεξάρτητο state ανά service** (D2): ένα
 * ζεύγος `client_id`/`client_secret`, δύο refresh tokens σε env, δύο
 * ανεξάρτητα access tokens.
 *
 * Ανά service: in-memory cache → Mongo (κρυπτογραφημένο) → refresh, με
 * δικό του mutex. Ένα refresh του Mail δεν μπλοκάρει ποτέ το Desk.
 *
 * Τα **refresh** tokens δεν αποθηκεύονται ποτέ στη Mongo — μένουν σε env
 * (D2). Retry/backoff για 429 δεν ανήκει εδώ αλλά στους clients (T09/T10).
 */
@Injectable()
export class ZohoAuthService {
  private readonly logger = new Logger(ZohoAuthService.name);

  private readonly state: Record<ZohoService, ServiceState> = {
    MAIL: { cached: null, refreshPromise: null },
    DESK: { cached: null, refreshPromise: null },
  };

  constructor(
    private readonly config: AppConfigService,
    private readonly tokens: OAuthTokenRepository,
    private readonly cipher: TokenCipher,
  ) {}

  /** cache → Mongo → refresh, με ένα in-flight refresh ανά service. */
  getAccessToken(service: ZohoService): Promise<string> {
    const state = this.state[service];

    if (state.cached && this.isUsable(state.cached.expiresAt)) {
      return Promise.resolve(state.cached.accessToken);
    }

    // Ταυτόχρονοι καλούντες του ίδιου service μοιράζονται το ίδιο promise.
    // Ο έλεγχος και η ανάθεση γίνονται **σύγχρονα**, χωρίς ενδιάμεσο
    // `await` — αλλιώς θα ξέφευγαν παράλληλες κλήσεις.
    if (state.refreshPromise) {
      return state.refreshPromise;
    }

    const inFlight = this.resolveToken(service).finally(() => {
      // Καθαρισμός και στην αποτυχία: αλλιώς κάθε επόμενη κλήση θα
      // κολλούσε για πάντα στο ίδιο rejected promise.
      if (state.refreshPromise === inFlight) {
        state.refreshPromise = null;
      }
    });

    state.refreshPromise = inFlight;
    return inFlight;
  }

  /**
   * Καλείται σε 401 από τον client του αντίστοιχου service. Καθαρίζει
   * cache **και** Mongo μόνο γι' αυτό το service — το άλλο δεν αγγίζεται.
   */
  async invalidate(service: ZohoService): Promise<void> {
    this.state[service].cached = null;
    await this.tokens.clear(service);
    this.logger.warn(`Ακυρώθηκε το access token του ${service}.`);
  }

  private isUsable(expiresAt: Date): boolean {
    return expiresAt.getTime() - EXPIRY_SKEW_MS > Date.now();
  }

  private async resolveToken(service: ZohoService): Promise<string> {
    const stored = await this.loadFromStore(service);
    if (stored) {
      this.state[service].cached = stored;
      return stored.accessToken;
    }

    const refreshed = await this.refresh(service);
    this.state[service].cached = refreshed;
    return refreshed.accessToken;
  }

  /** Επιστρέφει `null` όταν δεν υπάρχει χρησιμοποιήσιμο token στη Mongo. */
  private async loadFromStore(
    service: ZohoService,
  ): Promise<CachedToken | null> {
    const stored = await this.tokens.get(service);
    if (!stored || !this.isUsable(stored.expiresAt)) {
      return null;
    }

    try {
      return {
        accessToken: this.cipher.decrypt(stored.accessToken),
        expiresAt: stored.expiresAt,
      };
    } catch (error) {
      if (error instanceof TokenDecryptionError) {
        // Ρεαλιστικό σε rotation του TOKEN_ENCRYPTION_KEY: το αποθηκευμένο
        // payload δεν διαβάζεται πια. Δεν σκάμε — refresh σαν να μην υπήρχε.
        this.logger.warn(
          `Το αποθηκευμένο access token του ${service} δεν αποκρυπτογραφείται· ` +
            'γίνεται refresh.',
        );
        return null;
      }
      throw error;
    }
  }

  private async refresh(service: ZohoService): Promise<CachedToken> {
    const url = `${this.config.zohoAccountsBaseUrl.replace(/\/+$/, '')}${TOKEN_ENDPOINT_PATH}`;
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: this.config.zohoClientId,
      client_secret: this.config.zohoClientSecret,
      refresh_token: this.refreshTokenFor(service),
    });

    this.logger.log(`Ανανέωση access token για ${service}.`);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        // Χωρίς όριο, ένα κρεμασμένο refresh κρατά το mutex του service
        // κλειδωμένο μέχρι το default timeout του undici.
        signal: AbortSignal.timeout(this.config.zohoHttpTimeoutMs),
      });
    } catch {
      // Το αρχικό σφάλμα δεν προωθείται: το URL/σώμα του αιτήματος μπορεί
      // να εμφανιστεί σε μηνύματα undici.
      throw new ZohoAuthError(service, 'αποτυχία δικτύου προς το Zoho');
    }

    const payload = await this.readJson(response);
    const errorCode = this.safeErrorCode(payload);

    if (!response.ok) {
      throw new ZohoAuthError(
        service,
        `HTTP ${response.status}${errorCode ? ` (${errorCode})` : ''}`,
      );
    }

    if (errorCode) {
      // Το Zoho απαντά 200 με `{"error":"invalid_code"}` σε αρκετές
      // περιπτώσεις — το status από μόνο του δεν αρκεί.
      throw new ZohoAuthError(service, `το Zoho απάντησε "${errorCode}"`);
    }

    const accessToken = this.readAccessToken(payload);
    if (!accessToken) {
      throw new ZohoAuthError(service, 'η απάντηση δεν περιέχει access_token');
    }

    const expiresAt = new Date(Date.now() + this.readExpiresIn(payload) * 1000);

    // Στη Mongo μόνο το access token, κρυπτογραφημένο. Ποτέ το refresh (D2).
    await this.tokens.save(service, {
      accessToken: this.cipher.encrypt(accessToken),
      expiresAt,
    });

    return { accessToken, expiresAt };
  }

  private refreshTokenFor(service: ZohoService): string {
    return service === 'MAIL'
      ? this.config.zohoMailRefreshToken
      : this.config.zohoDeskRefreshToken;
  }

  private async readJson(response: Response): Promise<Record<string, unknown>> {
    try {
      const parsed: unknown = await response.json();
      return typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }

  private safeErrorCode(payload: Record<string, unknown>): string | null {
    const code = payload.error;
    return typeof code === 'string' && SAFE_ERROR_CODE.test(code) ? code : null;
  }

  private readAccessToken(payload: Record<string, unknown>): string | null {
    const token = payload.access_token;
    return typeof token === 'string' && token.length > 0 ? token : null;
  }

  /** Default 3600s όταν το Zoho παραλείψει ή στείλει άκυρο `expires_in`. */
  private readExpiresIn(payload: Record<string, unknown>): number {
    const raw = payload.expires_in;
    const value = typeof raw === 'string' ? Number(raw) : raw;
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? value
      : 3600;
  }
}
