import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvConfig } from './env.schema';

/**
 * Typed πρόσβαση στο validated env. ΚΑΜΙΑ πρόσβαση σε `process.env`
 * πουθενά αλλού στο codebase — μόνο μέσω αυτού του service.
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

  // ── Zoho Mail — IDs ────────────────────────────────────────
  get zohoMailAccountId(): string {
    return this.get('ZOHO_MAIL_ACCOUNT_ID');
  }

  get zohoMailInboxFolderId(): string {
    return this.get('ZOHO_MAIL_INBOX_FOLDER_ID');
  }

  get zohoMailReviewFolderId(): string {
    return this.get('ZOHO_MAIL_REVIEW_FOLDER_ID');
  }

  get zohoVerifyFoldersOnBoot(): boolean {
    return this.get('ZOHO_VERIFY_FOLDERS_ON_BOOT');
  }

  get zohoMailProcessedFolderId(): string {
    return this.get('ZOHO_MAIL_PROCESSED_FOLDER_ID');
  }

  get zohoMailSkippedFolderId(): string {
    return this.get('ZOHO_MAIL_SKIPPED_FOLDER_ID');
  }

  // ── Zoho Desk — IDs ────────────────────────────────────────
  get zohoDeskOrgId(): string {
    return this.get('ZOHO_DESK_ORG_ID');
  }

  get zohoDeskDefaultDepartmentId(): string {
    return this.get('ZOHO_DESK_DEFAULT_DEPARTMENT_ID');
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

  get openRouterModel(): string {
    return this.get('OPENROUTER_MODEL');
  }

  get openRouterAppUrl(): string | undefined {
    return this.get('OPENROUTER_APP_URL');
  }

  get openRouterAppTitle(): string {
    return this.get('OPENROUTER_APP_TITLE');
  }

  get openRouterTimeoutMs(): number {
    return this.get('OPENROUTER_TIMEOUT_MS');
  }

  get openRouterMaxRetries(): number {
    return this.get('OPENROUTER_MAX_RETRIES');
  }

  get openRouterVerifyModelOnBoot(): boolean {
    return this.get('OPENROUTER_VERIFY_MODEL_ON_BOOT');
  }

  get openRouterEnablePromptCache(): boolean {
    return this.get('OPENROUTER_ENABLE_PROMPT_CACHE');
  }

  // ── Κατώφλια ταξινόμησης ───────────────────────────────────
  get llmSupportConfidenceThreshold(): number {
    return this.get('LLM_SUPPORT_CONFIDENCE_THRESHOLD');
  }

  get llmNotSupportConfidenceThreshold(): number {
    return this.get('LLM_NOT_SUPPORT_CONFIDENCE_THRESHOLD');
  }

  get llmCircuitBreakerFailures(): number {
    return this.get('LLM_CIRCUIT_BREAKER_FAILURES');
  }

  get llmCircuitBreakerCooldownMs(): number {
    return this.get('LLM_CIRCUIT_BREAKER_COOLDOWN_MS');
  }

  // ── Pipeline ───────────────────────────────────────────────
  get shadowMode(): boolean {
    return this.get('SHADOW_MODE');
  }

  get pollerEnabled(): boolean {
    return this.get('POLLER_ENABLED');
  }

  get pollIntervalSeconds(): number {
    return this.get('POLL_INTERVAL_SECONDS');
  }

  get pollPageSize(): number {
    return this.get('POLL_PAGE_SIZE');
  }

  get pollMaxPages(): number {
    return this.get('POLL_MAX_PAGES');
  }

  get pollOverlapMinutes(): number {
    return this.get('POLL_OVERLAP_MINUTES');
  }

  get claimReaperStaleMinutes(): number {
    return this.get('CLAIM_REAPER_STALE_MINUTES');
  }

  get claimReaperMaxAttempts(): number {
    return this.get('CLAIM_REAPER_MAX_ATTEMPTS');
  }

  get queueConcurrency(): number {
    return this.get('QUEUE_CONCURRENCY');
  }

  get maxContentChars(): number {
    return this.get('MAX_CONTENT_CHARS');
  }

  // ── Rule engine ────────────────────────────────────────────
  get blockedDomains(): string[] {
    return this.get('BLOCKED_DOMAINS');
  }

  get dropSenders(): string[] {
    return this.get('DROP_SENDERS');
  }

  // ── Admin / metrics ────────────────────────────────────────
  get adminBearerToken(): string {
    return this.get('ADMIN_BEARER_TOKEN');
  }

  get metricsRequireAuth(): boolean {
    return this.get('METRICS_REQUIRE_AUTH');
  }
}
