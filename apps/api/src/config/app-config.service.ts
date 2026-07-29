import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvConfig } from './env.schema';

/**
 * Typed πρόσβαση στις **bootstrap** μεταβλητές περιβάλλοντος (D17): runtime,
 * υποδομή, κρυπτογραφία, secrets, region, transport και `QUEUE_CONCURRENCY`.
 * Ό,τι χρειάζεται για να σηκωθεί η εφαρμογή, και τίποτα άλλο.
 *
 * Οι **λειτουργικές** ρυθμίσεις —μοντέλο, κατώφλια, folder ids, blocked
 * domains— δεν ζουν εδώ: τις σερβίρει ο `SettingsService` με την αλυσίδα
 * Mongo → env → default. Το κριτήριο του διαχωρισμού είναι «αν η τιμή
 * χρειάζεται για να σηκωθεί η εφαρμογή», όχι αν είναι ευαίσθητη.
 */
@Injectable()
export class AppConfigService {
  constructor(private readonly configService: ConfigService<EnvConfig, true>) {}

  private get<K extends keyof EnvConfig>(key: K): EnvConfig[K] {
    return this.configService.get(key, { infer: true });
  }

  // ── App ────────────────────────────────────────────────────
  get nodeEnv(): EnvConfig['NODE_ENV'] {
    return this.get('NODE_ENV');
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }

  get port(): number {
    return this.get('PORT');
  }

  get logLevel(): string {
    return this.get('LOG_LEVEL');
  }

  // ── MongoDB ────────────────────────────────────────────────
  get mongoUri(): string {
    return this.get('MONGO_URI');
  }

  // ── Redis ──────────────────────────────────────────────────
  get redisHost(): string {
    return this.get('REDIS_HOST');
  }

  get redisPort(): number {
    return this.get('REDIS_PORT');
  }

  get redisPassword(): string {
    return this.get('REDIS_PASSWORD');
  }

  get redisTls(): boolean {
    return this.get('REDIS_TLS');
  }

  // ── Zoho base URLs ─────────────────────────────────────────
  get zohoHttpTimeoutMs(): number {
    return this.get('ZOHO_HTTP_TIMEOUT_MS');
  }

  get zohoAccountsBaseUrl(): string {
    return this.get('ZOHO_ACCOUNTS_BASE_URL');
  }

  get zohoMailBaseUrl(): string {
    return this.get('ZOHO_MAIL_BASE_URL');
  }

  get zohoDeskBaseUrl(): string {
    return this.get('ZOHO_DESK_BASE_URL');
  }

  // ── Zoho OAuth ─────────────────────────────────────────────
  get zohoClientId(): string {
    return this.get('ZOHO_CLIENT_ID');
  }

  get zohoClientSecret(): string {
    return this.get('ZOHO_CLIENT_SECRET');
  }

  get zohoMailRefreshToken(): string {
    return this.get('ZOHO_MAIL_REFRESH_TOKEN');
  }

  get zohoDeskRefreshToken(): string {
    return this.get('ZOHO_DESK_REFRESH_TOKEN');
  }

  // ── Token encryption ───────────────────────────────────────
  get tokenEncryptionKey(): string {
    return this.get('TOKEN_ENCRYPTION_KEY');
  }

  // ── OpenRouter ─────────────────────────────────────────────
  get openRouterApiKey(): string {
    return this.get('OPENROUTER_API_KEY');
  }

  get openRouterBaseUrl(): string {
    return this.get('OPENROUTER_BASE_URL');
  }

  get openRouterTimeoutMs(): number {
    return this.get('OPENROUTER_TIMEOUT_MS');
  }

  get openRouterMaxRetries(): number {
    return this.get('OPENROUTER_MAX_RETRIES');
  }

  // ── Worker ─────────────────────────────────────────────────
  // D17: εξαίρεση — ο worker του BullMQ παίρνει το concurrency στην
  // κατασκευή του, οπότε η αλλαγή του απαιτεί restart.
  get queueConcurrency(): number {
    return this.get('QUEUE_CONCURRENCY');
  }

  // ── Admin (secret) ─────────────────────────────────────────
  get adminBearerToken(): string {
    return this.get('ADMIN_BEARER_TOKEN');
  }
}
