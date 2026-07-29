import { Injectable, Logger } from '@nestjs/common';

import { ZohoApiError } from '../common/errors/domain-errors';
import {
  DEFAULT_BACKOFF_BASE_MS,
  DEFAULT_BACKOFF_MAX_MS,
  Sleep,
  backoffDelayMs,
  parseRetryAfterMs,
  sleep as realSleep,
} from '../common/utils/backoff';
import { AppConfigService } from '../config/app-config.service';
import { ZohoAuthService, ZohoService } from './auth/zoho-auth.service';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * Ό,τι χρειάζεται ο HTTP client από το T08. Δηλώνεται ως interface (και
 * όχι ως η κλάση) ώστε τα tests των T09/T10 να δίνουν stub χωρίς να
 * στήνουν ολόκληρο το `ZohoAuthService` με Mongo και cipher.
 */
export interface ZohoTokenProvider {
  getAccessToken(service: ZohoService): Promise<string>;
  invalidate(service: ZohoService): Promise<void>;
}

export interface RetryPolicy {
  /**
   * **Συνολικές** HTTP κλήσεις ανά λογικό αίτημα — όχι ανά είδος
   * σφάλματος. Ένα μπέρδεμα 401/429/503 δεν μπορεί να ξεπεράσει αυτό το
   * όριο (δες `execute`).
   */
  readonly maxAttempts: number;
  readonly baseMs: number;
  readonly maxMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseMs: DEFAULT_BACKOFF_BASE_MS,
  maxMs: DEFAULT_BACKOFF_MAX_MS,
};

/**
 * Το 401 δίνει **ένα** retry: ακυρώνουμε το token, το ξαναζητάμε και
 * ξαναδοκιμάζουμε μία φορά. Δεύτερο συνεχόμενο 401 με φρέσκο token δεν
 * είναι πρόβλημα token (λάθος scope, λάθος orgId, ανακληθείς λογαριασμός)
 * και η επανάληψη θα ήταν ατέρμονος βρόχος.
 */
export const MAX_AUTH_RETRIES = 1;

/**
 * Ξεχωρίζει το multipart σώμα από το JSON. Το `FormData` **δεν** περνά από
 * `JSON.stringify` — θα γινόταν σιωπηλά `{}` (κενό αντικείμενο), κλήση που
 * φτάνει κανονικά στον server και απορρίπτεται εκεί.
 */
function isMultipart(body: unknown): body is FormData {
  return body instanceof FormData;
}

/** Μέθοδοι που, χωρίς απάντηση, είναι ασφαλές να ξανασταλούν. */
const IDEMPOTENT_METHODS: ReadonlySet<HttpMethod> = new Set<HttpMethod>([
  'GET',
  'PUT',
  'DELETE',
]);

export interface ZohoRequest {
  readonly method: HttpMethod;
  /** Path χωρίς query, π.χ. `/api/v1/contacts/search`. */
  readonly path: string;
  /** Τα `undefined` παραλείπονται· τα υπόλοιπα γίνονται string. */
  readonly query?: Readonly<
    Record<string, string | number | boolean | undefined>
  >;
  /**
   * Στέλνεται ως JSON με το ανάλογο `Content-Type` — **εκτός** αν είναι
   * `FormData`, οπότε φεύγει ως `multipart/form-data` και το `Content-Type`
   * (μαζί με το boundary) το γράφει το `fetch`. Δες {@link isMultipart}.
   */
  readonly body?: unknown;
  /** Extra headers μόνο γι' αυτήν την κλήση. */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * Statuses που **δεν** θεωρούνται σφάλμα και επιστρέφονται στον caller
   * (μόνο για `raw`/`jsonOrNull`). Καμία επανάληψη γι' αυτά.
   */
  readonly allowStatuses?: readonly number[];
  /**
   * Παρακάμπτει την προεπιλογή ανά method για το αν επιτρέπεται
   * επανάληψη όταν **δεν ήρθε καθόλου απάντηση** (timeout/δίκτυο).
   */
  readonly idempotent?: boolean;
}

export interface ZohoHttpResponse {
  readonly status: number;
  readonly body: string;
}

export interface ZohoHttpClientConfig {
  readonly service: ZohoService;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  /** Headers που μπαίνουν σε **κάθε** κλήση (π.χ. `orgId` στο Desk). */
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly retry?: Partial<RetryPolicy>;
  /** Injectable αναμονή — στα tests stub που δεν κοιμάται. */
  readonly sleep?: Sleep;
  /** Injectable τυχαιότητα για το jitter — στα tests σταθερή. */
  readonly random?: () => number;
}

export type ZohoHttpClientOptions = Omit<ZohoHttpClientConfig, 'timeoutMs'> & {
  readonly timeoutMs?: number;
};

interface Attempted extends ZohoHttpResponse {
  readonly attempts: number;
}

/**
 * Η κοινή HTTP συμπεριφορά των clients Zoho Mail (T09) και Desk (T10):
 * auth header, timeout ανά κλήση, retry σε 401/429/5xx με exponential
 * backoff + jitter, και τυποποιημένο `ZohoApiError` στο τέλος.
 *
 * **Καμία business logic** — ό,τι ξέρει για Mail ή Desk το παίρνει από το
 * `ZohoHttpClientConfig` (base url, service, σταθερά headers).
 *
 * Χρησιμοποιείται με **σύνθεση**, όχι κληρονομικότητα: κάθε client κρατά
 * το δικό του instance μέσω του {@link ZohoHttpClientFactory}, οπότε το
 * `MAIL` δεν μπορεί ποτέ να ακυρώσει το token του `DESK`.
 */
export class ZohoHttpClient {
  private readonly logger: Logger;
  private readonly retry: RetryPolicy;
  private readonly sleep: Sleep;

  constructor(
    private readonly auth: ZohoTokenProvider,
    private readonly config: ZohoHttpClientConfig,
  ) {
    this.logger = new Logger(`ZohoHttp:${config.service}`);
    this.retry = { ...DEFAULT_RETRY_POLICY, ...config.retry };
    this.sleep = config.sleep ?? realSleep;
  }

  get service(): ZohoService {
    return this.config.service;
  }

  /** Status + σώμα ως κείμενο — escape hatch όταν ο caller θέλει να κρίνει μόνος του. */
  async raw(request: ZohoRequest): Promise<ZohoHttpResponse> {
    const { status, body } = await this.execute(request);
    return { status, body };
  }

  /** Τυπωμένο JSON. Πετά `ZohoApiError` σε κάθε non-2xx ή άκυρο JSON. */
  async json<T>(request: ZohoRequest): Promise<T> {
    const response = await this.execute(request);
    return this.parseOrThrow<T>(request, response);
  }

  /**
   * Σαν το {@link json}, αλλά `404`, `204` και κενό σώμα δίνουν `null`
   * αντί για σφάλμα — για αναζητήσεις που απλώς δεν βρήκαν τίποτα.
   * Κάθε άλλο σφάλμα (400, 5xx, …) πετιέται κανονικά.
   */
  async jsonOrNull<T>(request: ZohoRequest): Promise<T | null> {
    const response = await this.execute({
      ...request,
      allowStatuses: [...(request.allowStatuses ?? []), 404],
    });

    if (response.status === 404 || response.body.trim() === '') {
      return null;
    }

    return this.parseOrThrow<T>(request, response);
  }

  /** Το σώμα αυτούσιο (π.χ. RFC822 από το `originalmessage` του Mail). */
  async text(request: ZohoRequest): Promise<string> {
    const response = await this.execute({
      ...request,
      headers: { Accept: '*/*', ...request.headers },
    });
    return response.body;
  }

  /** Για κλήσεις που δεν επιστρέφουν χρήσιμο σώμα (move, comment). */
  async send(request: ZohoRequest): Promise<void> {
    await this.execute(request);
  }

  /**
   * Ο πυρήνας: μία λογική κλήση = μέχρι `maxAttempts` HTTP κλήσεις.
   *
   * Δύο **ανεξάρτητοι** μετρητές πάνω από τον συνολικό: ο `authRetries`
   * (401, όριο {@link MAX_AUTH_RETRIES}) και ο `backoffRetries` (429/5xx,
   * τροφοδοτεί τον εκθέτη). Έτσι ένα 401 ανάμεσα σε δύο 429 δεν
   * «προχωράει» τον εκθέτη ούτε τον μηδενίζει — αλλά μετράει κανονικά
   * στο συνολικό όριο των προσπαθειών.
   */
  private async execute(request: ZohoRequest): Promise<Attempted> {
    const endpoint = this.normalizePath(request.path);
    const url = this.buildUrl(endpoint, request.query);
    const allowed = new Set(request.allowStatuses ?? []);

    let attempts = 0;
    let authRetries = 0;
    let backoffRetries = 0;

    for (;;) {
      // Πάντα φρέσκο token: μετά από `invalidate` η επόμενη προσπάθεια
      // παίρνει άλλο token, αλλιώς το retry του 401 δεν έχει νόημα.
      const token = await this.auth.getAccessToken(this.config.service);
      attempts += 1;

      let response: Response;
      try {
        response = await fetch(url, {
          method: request.method,
          headers: this.buildHeaders(token, request),
          body: this.serializeBody(request.body),
          // Χωρίς όριο, μια κρεμασμένη κλήση κρατά έναν worker του BullMQ
          // δεσμευμένο μέχρι το default timeout του undici.
          signal: AbortSignal.timeout(this.config.timeoutMs),
        });
      } catch (error) {
        const reason = this.describeNetworkFailure(error);

        if (
          this.mayRetryWithoutResponse(request) &&
          attempts < this.retry.maxAttempts
        ) {
          await this.waitBeforeRetry(request, endpoint, backoffRetries, reason);
          backoffRetries += 1;
          continue;
        }

        throw new ZohoApiError({
          service: this.config.service,
          method: request.method,
          endpoint,
          status: null,
          attempts,
          reason,
        });
      }

      // Το σώμα διαβάζεται πάντα (και όταν δεν το θέλουμε), ώστε να
      // ελευθερώνεται η σύνδεση του undici.
      const body = await response.text().catch(() => '');

      if (response.ok || allowed.has(response.status)) {
        return { status: response.status, body, attempts };
      }

      if (response.status === 401) {
        if (
          authRetries < MAX_AUTH_RETRIES &&
          attempts < this.retry.maxAttempts
        ) {
          authRetries += 1;
          this.logger.warn(
            `401 στο ${request.method} ${endpoint} — ακύρωση token και μία επανάληψη.`,
          );
          await this.auth.invalidate(this.config.service);
          continue;
        }
      } else if (
        this.isRetryableStatus(response.status) &&
        attempts < this.retry.maxAttempts
      ) {
        const retryAfterMs = parseRetryAfterMs(
          response.headers.get('retry-after'),
          this.retry.maxMs,
        );
        await this.waitBeforeRetry(
          request,
          endpoint,
          backoffRetries,
          `HTTP ${response.status}`,
          retryAfterMs,
        );
        backoffRetries += 1;
        continue;
      }

      throw new ZohoApiError({
        service: this.config.service,
        method: request.method,
        endpoint,
        status: response.status,
        attempts,
      });
    }
  }

  /**
   * Το ίδιο `FormData` object ταξιδεύει σε **κάθε** προσπάθεια. Είναι
   * ασφαλές: τα parts του είναι `Blob` (στιγμιότυπα bytes στη μνήμη, όχι
   * streams), οπότε το `fetch` τα ξανασειριοποιεί από την αρχή σε κάθε
   * κλήση — με νέο boundary και ίδιο περιεχόμενο. Ένα part που τυλίγει
   * stream θα άδειαζε στη δεύτερη προσπάθεια· γι' αυτό ο
   * `ZohoDeskClient.uploadAttachment` φτιάχνει πάντα `Blob`.
   */
  private serializeBody(body: unknown): BodyInit | undefined {
    if (body === undefined) {
      return undefined;
    }

    return isMultipart(body) ? body : JSON.stringify(body);
  }

  /** 429 και 5xx είναι παροδικά· τα υπόλοιπα 4xx δεν ξαναδοκιμάζονται ποτέ. */
  private isRetryableStatus(status: number): boolean {
    return status === 429 || status >= 500;
  }

  /**
   * Όταν **δεν ήρθε απάντηση** δεν ξέρουμε αν ο server εκτέλεσε ή όχι το
   * αίτημα. Για GET/PUT/DELETE η επανάληψη είναι αβλαβής. Για POST όχι:
   * ένα `POST /tickets` που έκανε timeout μπορεί να έχει ήδη δημιουργήσει
   * ticket, και η επανάληψη θα έφτιαχνε δεύτερο. Ο caller μπορεί να το
   * παρακάμψει με `idempotent: true` (π.χ. search μέσω POST).
   */
  private mayRetryWithoutResponse(request: ZohoRequest): boolean {
    return request.idempotent ?? IDEMPOTENT_METHODS.has(request.method);
  }

  private async waitBeforeRetry(
    request: ZohoRequest,
    endpoint: string,
    backoffRetries: number,
    reason: string,
    retryAfterMs?: number | null,
  ): Promise<void> {
    const delayMs =
      retryAfterMs ??
      backoffDelayMs(backoffRetries, {
        baseMs: this.retry.baseMs,
        maxMs: this.retry.maxMs,
        random: this.config.random,
      });

    this.logger.warn(
      `${reason} στο ${request.method} ${endpoint} — επανάληψη σε ${delayMs}ms.`,
    );
    await this.sleep(delayMs);
  }

  private describeNetworkFailure(error: unknown): string {
    const name = error instanceof Error ? error.name : '';
    // `AbortSignal.timeout` πετά DOMException με name `TimeoutError`.
    return name === 'TimeoutError' || name === 'AbortError'
      ? 'λήξη χρονικού ορίου'
      : 'σφάλμα δικτύου';
  }

  private parseOrThrow<T>(request: ZohoRequest, response: Attempted): T {
    try {
      return JSON.parse(response.body) as T;
    } catch {
      // Το σώμα δεν μπαίνει στο σφάλμα: μπορεί να είναι σελίδα
      // συντήρησης, HTML με cookies ή ό,τι άλλο.
      throw new ZohoApiError({
        service: this.config.service,
        method: request.method,
        endpoint: this.normalizePath(request.path),
        status: response.status,
        attempts: response.attempts,
        reason: 'μη έγκυρη απάντηση JSON',
      });
    }
  }

  private normalizePath(path: string): string {
    return path.startsWith('/') ? path : `/${path}`;
  }

  private buildUrl(endpoint: string, query: ZohoRequest['query']): string {
    const url = new URL(
      `${this.config.baseUrl.replace(/\/+$/, '')}${endpoint}`,
    );

    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }

    return url.toString();
  }

  private buildHeaders(
    token: string,
    request: ZohoRequest,
  ): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Zoho-oauthtoken ${token}`,
      Accept: 'application/json',
      ...this.config.extraHeaders,
      ...request.headers,
    };

    if (isMultipart(request.body)) {
      // Το boundary το παράγει το `fetch` όταν σειριοποιεί το FormData.
      // Χειροκίνητο `Content-Type` το αντικαθιστά **χωρίς** boundary, οπότε
      // ο server βλέπει σώμα που δεν μπορεί να τεμαχίσει — αποτυχία που δεν
      // φαίνεται πουθενά στον client. Φεύγει ό,τι κι αν το έβαλε.
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'content-type') {
          delete headers[key];
        }
      }
      return headers;
    }

    if (request.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    return headers;
  }
}

/**
 * Φτιάχνει έναν {@link ZohoHttpClient} ανά service, με το timeout από το
 * validated config. Οι clients Mail/Desk το κάνουν inject και δηλώνουν
 * μόνο τι τους ξεχωρίζει (base url, service, σταθερά headers).
 */
@Injectable()
export class ZohoHttpClientFactory {
  constructor(
    private readonly auth: ZohoAuthService,
    private readonly config: AppConfigService,
  ) {}

  create(options: ZohoHttpClientOptions): ZohoHttpClient {
    return new ZohoHttpClient(this.auth, {
      timeoutMs: this.config.zohoHttpTimeoutMs,
      ...options,
    });
  }
}
