import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import OpenAI from 'openai';
import { AppConfigService } from '../../config/app-config.service';
import { SettingsService } from '../../config/settings.service';
import { requireSetting } from '../../config/settings.types';
import type { SettingsSnapshot } from '../../config/settings.types';

interface OpenRouterModelEntry {
  id?: string;
  supported_parameters?: string[];
}

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface CompletionRequest {
  system: string;
  user: string;
  jsonSchema: object;
  schemaName?: string;
}

export interface CompletionResult {
  raw: string;
  model: string;
  usage: LlmUsage;
  latencyMs: number;
}

/**
 * Ο διαχωρισμός του D17 μέσα σε έναν client: το κλειδί, το base url και το
 * transport (timeout, retries) είναι **bootstrap** και μπαίνουν στην κατασκευή
 * του SDK· το μοντέλο, το attribution και τα δύο flags είναι **λειτουργικές**
 * ρυθμίσεις και διαβάζονται ανά κλήση.
 *
 * Γι' αυτό τα attribution headers δεν είναι πια `defaultHeaders` του SDK αλλά
 * per-request: αλλιώς μια αλλαγή του `OPENROUTER_APP_TITLE` από το UI δεν θα
 * ίσχυε ποτέ χωρίς restart.
 */
@Injectable()
export class OpenRouterClient implements OnModuleInit {
  private static readonly BACKOFF_BASE_MS = 200;

  private readonly logger = new Logger(OpenRouterClient.name);
  private readonly client: OpenAI;

  constructor(
    private readonly config: AppConfigService,
    private readonly settings: SettingsService,
  ) {
    this.client = new OpenAI({
      apiKey: config.openRouterApiKey,
      baseURL: config.openRouterBaseUrl,
      timeout: config.openRouterTimeoutMs,
      maxRetries: 0,
    });
  }

  /**
   * Ο έλεγχος τρέχει στο boot του Nest. Αν πετάξει, το `app.init()`
   * αποτυγχάνει και η διεργασία δεν σηκώνεται — αυτό είναι το «crash».
   *
   * **Παραμένει crash-on-boot σε αυτό το task.** Η μετατροπή του σε readiness
   * gate (D18: η εφαρμογή σηκώνεται αρύθμιστη και το `/health/ready` απαντά
   * 503) είναι το T29 — μία αλλαγή συμπεριφοράς ανά task.
   */
  async onModuleInit(): Promise<void> {
    const settings = await this.settings.snapshot();

    if (!settings.openRouterVerifyModelOnBoot) {
      return;
    }
    await this.verifyModelSupportsStructuredOutputs(settings);
  }

  private async verifyModelSupportsStructuredOutputs(
    settings: SettingsSnapshot,
  ): Promise<void> {
    const slug = requireSetting(settings, 'openRouterModel');
    let entries: OpenRouterModelEntry[];

    try {
      const response = await fetch(`${this.config.openRouterBaseUrl}/models`, {
        headers: { Authorization: `Bearer ${this.config.openRouterApiKey}` },
        signal: AbortSignal.timeout(this.config.openRouterTimeoutMs),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const body = (await response.json()) as { data?: OpenRouterModelEntry[] };
      entries = body.data ?? [];
    } catch (error) {
      // Δικτυακή αποτυχία στο boot check δεν μπλοκάρει το deploy — το
      // circuit breaker (T20) καλύπτει το runtime.
      this.logger.warn(
        `Ο έλεγχος μοντέλου στο boot απέτυχε (${(error as Error).message}). ` +
          `Συνεχίζω χωρίς επιβεβαίωση ότι το "${slug}" υποστηρίζει structured outputs.`,
      );
      return;
    }

    const entry = entries.find((candidate) => candidate.id === slug);

    if (!entry) {
      throw new Error(
        `Το μοντέλο "${slug}" (openRouterModel) δεν βρέθηκε στη λίστα μοντέλων του OpenRouter.`,
      );
    }

    if (!(entry.supported_parameters ?? []).includes('structured_outputs')) {
      throw new Error(
        `Το μοντέλο "${slug}" δεν υποστηρίζει structured_outputs. ` +
          'Θα αγνοούσε σιωπηλά το response_format, το zod validation θα αποτύγχανε ' +
          'και κάθε email θα κατέληγε σε NEEDS_REVIEW.',
      );
    }

    this.logger.log(
      `Το μοντέλο "${slug}" επιβεβαιώθηκε ότι υποστηρίζει structured outputs.`,
    );
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    // Ένα snapshot ανά κλήση: μοντέλο, prompt cache και attribution πρέπει να
    // προέρχονται από την ίδια έκδοση ρυθμίσεων.
    const settings = await this.settings.snapshot();
    const startedAt = Date.now();
    const response = await this.withRetries(() =>
      this.client.chat.completions.create(
        {
          model: requireSetting(settings, 'openRouterModel'),
          messages: [
            this.systemMessage(request.system, settings),
            { role: 'user', content: request.user },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: request.schemaName ?? 'classification',
              strict: true,
              schema: request.jsonSchema as Record<string, unknown>,
            },
          },
        },
        { headers: attributionHeaders(settings) },
      ),
    );

    const latencyMs = Date.now() - startedAt;
    const raw = response.choices[0]?.message?.content ?? '';

    if (raw.trim() === '') {
      throw new Error(
        'Το OpenRouter επέστρεψε κενή απάντηση για το αίτημα ταξινόμησης.',
      );
    }

    return {
      raw,
      model: response.model,
      usage: {
        promptTokens: response.usage?.prompt_tokens ?? 0,
        completionTokens: response.usage?.completion_tokens ?? 0,
        totalTokens: response.usage?.total_tokens ?? 0,
      },
      latencyMs,
    };
  }

  /**
   * Με ενεργό prompt cache το system prompt στέλνεται ως content block με
   * `cache_control` (OpenRouter extension) — αλλιώς ως σκέτο κείμενο.
   */
  private systemMessage(
    system: string,
    settings: SettingsSnapshot,
  ): OpenAI.Chat.Completions.ChatCompletionSystemMessageParam {
    if (!settings.openRouterEnablePromptCache) {
      return { role: 'system', content: system };
    }

    return {
      role: 'system',
      content: [
        {
          type: 'text',
          text: system,
          cache_control: { type: 'ephemeral' },
        } as OpenAI.Chat.Completions.ChatCompletionContentPartText,
      ],
    };
  }

  /**
   * Ένα και μόνο retry layer. Το `openai` SDK τρέχει με `maxRetries: 0`,
   * ώστε οι προσπάθειες να μην πολλαπλασιάζονται (SDK × δικές μας) και το
   * `OPENROUTER_TIMEOUT_MS` να ισχύει καθαρά ανά προσπάθεια.
   */
  private async withRetries<T>(attempt: () => Promise<T>): Promise<T> {
    const maxRetries = this.config.openRouterMaxRetries;

    for (let retry = 0; ; retry += 1) {
      try {
        return await attempt();
      } catch (error) {
        if (retry >= maxRetries || !this.isRetryable(error)) {
          throw error;
        }

        const delayMs = OpenRouterClient.BACKOFF_BASE_MS * 2 ** retry;
        this.logger.warn(
          `Η κλήση στο OpenRouter απέτυχε (${this.describe(error)}). ` +
            `Επανάληψη ${retry + 1}/${maxRetries} σε ${delayMs}ms.`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  /** 429 και 5xx είναι παροδικά· τα υπόλοιπα 4xx δεν ξαναδοκιμάζονται. */
  private isRetryable(error: unknown): boolean {
    const status = (error as { status?: number }).status;

    if (typeof status !== 'number') {
      // Δικτυακό σφάλμα ή timeout — δεν έφτασε ποτέ απάντηση.
      return true;
    }

    return status === 429 || status >= 500;
  }

  private describe(error: unknown): string {
    const status = (error as { status?: number }).status;
    return typeof status === 'number'
      ? `HTTP ${status}`
      : ((error as Error).name ?? 'unknown error');
  }
}

/**
 * Τα headers attribution του OpenRouter (φαίνονται στο dashboard του). Ταξιδεύουν
 * ανά αίτημα και όχι ως `defaultHeaders` του SDK, ώστε η αλλαγή τους από το UI
 * να ισχύει χωρίς restart.
 */
function attributionHeaders(
  settings: SettingsSnapshot,
): Record<string, string> {
  return {
    ...(settings.openRouterAppUrl
      ? { 'HTTP-Referer': settings.openRouterAppUrl }
      : {}),
    'X-Title': settings.openRouterAppTitle,
  };
}
