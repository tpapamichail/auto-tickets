import { Injectable, Logger } from '@nestjs/common';
import OpenAI from 'openai';
import { AppConfigService } from '../../config/app-config.service';
import { SettingsService } from '../../config/settings.service';
import { requireSetting } from '../../config/settings.types';
import type { SettingsSnapshot } from '../../config/settings.types';

interface OpenRouterModelEntry {
  id?: string;
  name?: string;
  supported_parameters?: string[];
  /**
   * Όπως το δίνει το `GET /models`: **strings**, σε **USD ανά token**
   * (π.χ. `"0.000003"`) — όχι ανά εκατομμύριο.
   */
  pricing?: { prompt?: string; completion?: string };
  /**
   * Τι παράγει το μοντέλο (π.χ. `["text"]`, `["image","text"]`,
   * `["text","audio"]`). Το `structured_outputs` δεν αποδεικνύει «LLM
   * κειμένου» — image/audio generators το δηλώνουν το ίδιο. Το ποιο μοντέλο
   * είναι επιλέξιμο το κρίνει ο controller, όχι εδώ.
   */
  architecture?: { output_modalities?: string[] };
}

/**
 * Ένα μοντέλο όπως το βλέπει το API ρυθμίσεων (T31).
 *
 * Τα `supportedParameters` περνούν **αυτούσια**: ποιο μοντέλο είναι συμβατό
 * το κρίνει ο controller, όχι ο client. Έτσι η λίστα μένει πλήρης και το UI
 * δείχνει τα ασύμβατα απενεργοποιημένα με εξήγηση — ένα μοντέλο που απλώς
 * λείπει από τη λίστα διαβάζεται ως σφάλμα του συστήματος.
 *
 * Ίδιος κανόνας για το `pricing`: περνά όπως ήρθε — strings ανά token, χωρίς
 * parsing και χωρίς μετατροπή. Τη μονάδα που βλέπει ο άνθρωπος την επιλέγει ο
 * controller.
 *
 * Ίδιος κανόνας και για το `outputModalities`: αυτούσιο από το
 * `architecture.output_modalities` του API, `null` όταν λείπει το
 * `architecture` ή δεν είναι πίνακας. Το αν αυτό κάνει το μοντέλο μη
 * επιλέξιμο (π.χ. image/audio generator) το κρίνει ο controller.
 */
export interface OpenRouterModel {
  readonly id: string;
  readonly name: string;
  readonly supportedParameters: readonly string[];
  readonly pricing: {
    readonly prompt?: string;
    readonly completion?: string;
  } | null;
  readonly outputModalities: readonly string[] | null;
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
  /**
   * D34 (replay lab): το μοντέλο **αυτού** του αιτήματος, όταν δεν είναι αυτό
   * των ρυθμίσεων. Το ζωντανό pipeline δεν το δίνει ποτέ — το candidate
   * snapshot ενός πειράματος ναι, και είναι ο μόνος τρόπος να δοκιμαστεί άλλο
   * μοντέλο χωρίς να πειραχτεί η ζωντανή ρύθμιση.
   */
  model?: string;
  /** Ομοίως D34: η θερμοκρασία του πειράματος. Άκυρος αριθμός → `0` (D27). */
  temperature?: number;
}

export interface CompletionResult {
  raw: string;
  model: string;
  usage: LlmUsage;
  latencyMs: number;
}

/** Το αποτέλεσμα του ελέγχου του D10 — ποτέ exception, πάντα απάντηση. */
export type ModelVerification =
  | { readonly supported: true }
  | {
      readonly supported: false;
      readonly reason: 'unsupported' | 'unknown-model' | 'unreachable';
      readonly detail: string;
    };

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
export class OpenRouterClient {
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
   * Ο έλεγχος του D10: το μοντέλο δηλώνει `structured_outputs` στα
   * `supported_parameters` του `GET /models`;
   *
   * **Ήταν boot check που κρασάριζε τη διεργασία· τώρα απαντά.** Το D18 τον
   * μετακίνησε στο readiness (και, στο T31, πριν την αποθήκευση της ρύθμισης)
   * επειδή ένα λάθος μοντέλο δεν πρέπει να εμποδίζει την εφαρμογή να σηκωθεί
   * για να σερβίρει ακριβώς το API που θα το διόρθωνε. Η λογική είναι η ίδια:
   * μοντέλο που δεν υποστηρίζει structured outputs αγνοεί σιωπηλά το
   * `response_format`, το zod validation αποτυγχάνει και **κάθε** email
   * καταλήγει σε `NEEDS_REVIEW`.
   *
   * Δεν πετά ποτέ — ούτε καν σε αποτυχία δικτύου: ο καλών (`ReadinessService`)
   * χρειάζεται διαγνώσιμο 503, όχι 500.
   */
  async verifyModelSupportsStructuredOutputs(
    model: string,
  ): Promise<ModelVerification> {
    let entries: OpenRouterModelEntry[];

    try {
      entries = await this.fetchModels();
    } catch (error) {
      return {
        supported: false,
        reason: 'unreachable',
        detail:
          `Ο έλεγχος του μοντέλου "${model}" δεν ολοκληρώθηκε: το OpenRouter δεν ` +
          `απάντησε (${this.describe(error)}).`,
      };
    }

    const entry = entries.find((candidate) => candidate.id === model);

    if (!entry) {
      return {
        supported: false,
        reason: 'unknown-model',
        detail: `Το μοντέλο "${model}" δεν βρέθηκε στη λίστα μοντέλων του OpenRouter.`,
      };
    }

    if (!(entry.supported_parameters ?? []).includes('structured_outputs')) {
      return {
        supported: false,
        reason: 'unsupported',
        detail:
          `Το μοντέλο "${model}" δεν υποστηρίζει structured_outputs. ` +
          'Θα αγνοούσε σιωπηλά το response_format, το zod validation θα αποτύγχανε ' +
          'και κάθε email θα κατέληγε σε NEEDS_REVIEW.',
      };
    }

    return { supported: true };
  }

  /**
   * Η λίστα μοντέλων για το `model-select` της φόρμας (T31).
   *
   * Σε αντίθεση με το `verifyModelSupportsStructuredOutputs`, εδώ η αποτυχία
   * **πετιέται**: ο controller τη μεταφράζει σε `502` με σαφή αιτία. Κενή
   * λίστα θα σήμαινε «δεν υπάρχουν μοντέλα» και θα έστελνε τον χρήστη να
   * ψάχνει λάθος πράγμα.
   */
  async listModels(): Promise<OpenRouterModel[]> {
    const entries = await this.fetchModels();

    return entries
      .filter((entry) => typeof entry.id === 'string' && entry.id !== '')
      .map((entry) => ({
        id: entry.id as string,
        // Χωρίς εμπορικό όνομα, το slug είναι ό,τι καλύτερο έχουμε να δείξουμε.
        name: entry.name ?? (entry.id as string),
        supportedParameters: entry.supported_parameters ?? [],
        pricing: entry.pricing ?? null,
        outputModalities: Array.isArray(entry.architecture?.output_modalities)
          ? entry.architecture.output_modalities
          : null,
      }));
  }

  /**
   * `GET /models` — η μία κλήση που τροφοδοτεί και τον έλεγχο του D10 και τη
   * λίστα του UI. Δηλωμένη μία φορά ώστε ο έλεγχος και η λίστα να μη μπορούν
   * να διαφωνήσουν για το τι υποστηρίζει ένα μοντέλο.
   */
  private async fetchModels(): Promise<OpenRouterModelEntry[]> {
    const response = await fetch(`${this.config.openRouterBaseUrl}/models`, {
      headers: { Authorization: `Bearer ${this.config.openRouterApiKey}` },
      signal: AbortSignal.timeout(this.config.openRouterTimeoutMs),
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const body = (await response.json()) as { data?: OpenRouterModelEntry[] };
    return body.data ?? [];
  }

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    // Ένα snapshot ανά κλήση: μοντέλο, prompt cache και attribution πρέπει να
    // προέρχονται από την ίδια έκδοση ρυθμίσεων.
    const settings = await this.settings.snapshot();
    const startedAt = Date.now();
    const response = await this.withRetries(() =>
      this.client.chat.completions.create(
        {
          // Το override του D34 προηγείται της ρύθμισης — και μόνο τότε
          // παρακάμπτεται το `requireSetting`: ένα πείραμα φέρνει το δικό του
          // μοντέλο και δεν έχει λόγο να απαιτεί ρυθμισμένο ζωντανό μοντέλο.
          model: request.model ?? requireSetting(settings, 'openRouterModel'),
          messages: [
            this.systemMessage(request.system, settings),
            { role: 'user', content: request.user },
          ],
          // D27: έξι emails πανομοιότυπα (ίδιο template ειδοποίησης ανανέωσης
          // domain, διέφεραν μόνο στο domain και στο order id) πήραν
          // αντιφατικές αποφάσεις — 5× isSupportRequest:false και 1×
          // isSupportRequest:true — με το default temperature 1.0 του API. Το
          // `strict: true` πιο κάτω εγγυάται τη ΜΟΡΦΗ της απάντησης, όχι το
          // ΠΕΡΙΕΧΟΜΕΝΟ· η αναπαραγωγιμότητα περνά από εδώ.
          temperature:
            request.temperature === undefined
              ? temperatureOf(settings)
              : finiteOrZero(request.temperature),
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
 * Η θερμοκρασία του D27: `0` όταν η ρύθμιση λείπει ή δεν είναι έγκυρος
 * αριθμός, ποτέ `undefined`. Ένα `undefined` θα άφηνε το SDK να παραλείψει το
 * πεδίο, οπότε θα ίσχυε ξανά το default 1.0 του API — ακριβώς η τυχαιότητα
 * που το D27 προσπαθεί να εξαλείψει.
 */
function temperatureOf(settings: SettingsSnapshot): number {
  return finiteOrZero(settings.openRouterTemperature);
}

/** Ο ίδιος κανόνας του D27 και για το override του αιτήματος (D34). */
function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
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
