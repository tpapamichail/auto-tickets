import { Test } from '@nestjs/testing';
import nock from 'nock';
import { AppConfigService } from '../../config/app-config.service';
import { SettingsService } from '../../config/settings.service';
import type { SettingsSnapshot } from '../../config/settings.types';
import { OpenRouterClient } from './openrouter.client';

const HOST = 'https://openrouter.test';
const BASE_PATH = '/api/v1';
const MODEL = 'vendor/model-x';

type ConfigOverrides = Partial<Record<string, unknown>>;

/**
 * Ο διαχωρισμός του D17 φαίνεται εδώ: κλειδί, base url και transport μένουν
 * bootstrap (`AppConfigService`), ενώ μοντέλο, attribution και τα δύο flags
 * είναι **λειτουργικές** ρυθμίσεις και έρχονται από τον `SettingsService`.
 */
const BOOTSTRAP_DEFAULTS: Record<string, unknown> = {
  openRouterApiKey: 'test-key',
  openRouterBaseUrl: `${HOST}${BASE_PATH}`,
  openRouterTimeoutMs: 500,
  openRouterMaxRetries: 2,
};

const SETTINGS_DEFAULTS: Record<string, unknown> = {
  openRouterModel: MODEL,
  openRouterAppUrl: 'https://app.test',
  openRouterAppTitle: 'zoho-triage',
  openRouterVerifyModelOnBoot: false,
  openRouterEnablePromptCache: false,
  openRouterTemperature: 0,
};

function pick(
  base: Record<string, unknown>,
  overrides: ConfigOverrides,
): Record<string, unknown> {
  const values: Record<string, unknown> = { ...base };
  for (const key of Object.keys(base)) {
    if (key in overrides) {
      values[key] = overrides[key];
    }
  }
  return values;
}

async function createClient(
  overrides: ConfigOverrides = {},
): Promise<OpenRouterClient> {
  const settings = pick(SETTINGS_DEFAULTS, overrides) as SettingsSnapshot;

  const moduleRef = await Test.createTestingModule({
    providers: [
      OpenRouterClient,
      {
        provide: AppConfigService,
        useValue: pick(BOOTSTRAP_DEFAULTS, overrides),
      },
      {
        provide: SettingsService,
        useValue: { snapshot: () => Promise.resolve(settings) },
      },
    ],
  }).compile();

  return moduleRef.get(OpenRouterClient);
}

const JSON_SCHEMA = {
  type: 'object',
  properties: { intent: { type: 'string' } },
  required: ['intent'],
  additionalProperties: false,
};

const PROMPT = {
  system: 'είσαι ταξινομητής',
  user: 'θέλω hosting',
  jsonSchema: JSON_SCHEMA,
};

function completionBody(content = '{"intent":"support"}') {
  return {
    id: 'gen-1',
    model: MODEL,
    choices: [{ index: 0, message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
  };
}

beforeAll(() => {
  nock.disableNetConnect();
});

afterAll(() => {
  nock.enableNetConnect();
  nock.restore();
});

afterEach(() => {
  nock.abortPendingRequests();
  nock.cleanAll();
  jest.restoreAllMocks();
});

describe('OpenRouterClient.complete', () => {
  it('επιστρέφει το raw περιεχόμενο, το usage και τη διάρκεια της κλήσης', async () => {
    const scope = nock(HOST)
      .post(`${BASE_PATH}/chat/completions`)
      .reply(200, completionBody());

    const client = await createClient();
    const result = await client.complete(PROMPT);

    expect(result.raw).toBe('{"intent":"support"}');
    expect(result.model).toBe(MODEL);
    expect(result.usage).toEqual({
      promptTokens: 120,
      completionTokens: 30,
      totalTokens: 150,
    });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(scope.isDone()).toBe(true);
  });
});

describe('OpenRouterClient — το σώμα και οι κεφαλίδες του αιτήματος', () => {
  interface ChatRequestBody {
    model: string;
    messages: unknown[];
    response_format: unknown;
    temperature?: unknown;
  }

  function captureRequest(): {
    body: () => ChatRequestBody;
    headers: () => Record<string, string | string[] | undefined>;
  } {
    let body = {} as ChatRequestBody;
    let headers: Record<string, string | string[] | undefined> = {};

    nock(HOST)
      .post(`${BASE_PATH}/chat/completions`)
      .reply(function (_uri, requestBody) {
        body = requestBody as unknown as ChatRequestBody;
        headers = this.req.headers;
        return [200, completionBody()];
      });

    return { body: () => body, headers: () => headers };
  }

  it('ζητά strict json_schema με το schema που του δόθηκε', async () => {
    const captured = captureRequest();

    const client = await createClient();
    await client.complete({ ...PROMPT, schemaName: 'classification' });

    expect(captured.body().response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'classification',
        strict: true,
        schema: JSON_SCHEMA,
      },
    });
    expect(captured.body().model).toBe(MODEL);
  });

  it('στέλνει τις κεφαλίδες attribution του OpenRouter', async () => {
    const captured = captureRequest();

    const client = await createClient();
    await client.complete(PROMPT);

    expect(captured.headers()['http-referer']).toBe('https://app.test');
    expect(captured.headers()['x-title']).toBe('zoho-triage');
  });

  it('παραλείπει το HTTP-Referer όταν δεν έχει οριστεί OPENROUTER_APP_URL', async () => {
    const captured = captureRequest();

    const client = await createClient({ openRouterAppUrl: undefined });
    await client.complete(PROMPT);

    expect(captured.headers()['http-referer']).toBeUndefined();
    expect(captured.headers()['x-title']).toBe('zoho-triage');
  });

  it('στέλνει το system prompt ως σκέτο κείμενο όταν το prompt cache είναι κλειστό', async () => {
    const captured = captureRequest();

    const client = await createClient({ openRouterEnablePromptCache: false });
    await client.complete(PROMPT);

    expect(captured.body().messages[0]).toEqual({
      role: 'system',
      content: PROMPT.system,
    });
  });

  it('σημαδεύει το system block με cache_control όταν το prompt cache είναι ανοιχτό', async () => {
    const captured = captureRequest();

    const client = await createClient({ openRouterEnablePromptCache: true });
    await client.complete(PROMPT);

    expect(captured.body().messages[0]).toEqual({
      role: 'system',
      content: [
        {
          type: 'text',
          text: PROMPT.system,
          cache_control: { type: 'ephemeral' },
        },
      ],
    });
    expect(captured.body().messages[1]).toEqual({
      role: 'user',
      content: PROMPT.user,
    });
  });

  it('αποτυγχάνει όταν η απάντηση δεν έχει καθόλου περιεχόμενο', async () => {
    nock(HOST)
      .post(`${BASE_PATH}/chat/completions`)
      .reply(200, { id: 'gen-2', model: MODEL, choices: [], usage: {} });

    const client = await createClient();

    await expect(client.complete(PROMPT)).rejects.toThrow(/κενή απάντηση/);
  });
});

/**
 * D27: έξι emails πανομοιότυπα (ίδιο template ειδοποίησης ανανέωσης domain,
 * διέφεραν μόνο στο domain και στο order id) πήραν αντιφατικές αποφάσεις με
 * το default temperature 1.0 του API — 5× isSupportRequest:false και 1×
 * isSupportRequest:true, που άνοιξε λάθος ticket. Το `strict: true` του
 * structured output εγγυάται μόνο τη μορφή· η αναπαραγωγιμότητα της απόφασης
 * περνά από εδώ.
 */
describe('OpenRouterClient — temperature (D27)', () => {
  interface ChatRequestBody {
    temperature?: unknown;
  }

  function captureTemperature(): { body: () => ChatRequestBody } {
    let body = {} as ChatRequestBody;

    nock(HOST)
      .post(`${BASE_PATH}/chat/completions`)
      .reply(function (_uri, requestBody) {
        body = requestBody as unknown as ChatRequestBody;
        return [200, completionBody()];
      });

    return { body: () => body };
  }

  it('στέλνει το temperature της ρύθμισης, όχι το default 1.0 του API', async () => {
    const captured = captureTemperature();

    const client = await createClient({ openRouterTemperature: 0.4 });
    await client.complete(PROMPT);

    expect(captured.body().temperature).toBe(0.4);
  });

  it('στέλνει 0 όταν η ρύθμιση λείπει — ποτέ undefined που θα έφερνε πίσω το 1.0', async () => {
    const captured = captureTemperature();

    const client = await createClient({ openRouterTemperature: undefined });
    await client.complete(PROMPT);

    expect(captured.body().temperature).toBe(0);
  });

  it('στέλνει 0 όταν η ρύθμιση δεν είναι έγκυρος αριθμός', async () => {
    const captured = captureTemperature();

    const client = await createClient({ openRouterTemperature: 'ναι' });
    await client.complete(PROMPT);

    expect(captured.body().temperature).toBe(0);
  });
});

/**
 * D34 (replay lab): το πείραμα τρέχει με **δικό του** μοντέλο και θερμοκρασία,
 * που ζουν στο candidate snapshot του run και όχι στις ρυθμίσεις. Χωρίς
 * override ανά αίτημα, ο replay executor θα έπρεπε είτε να πειράξει τις
 * ζωντανές ρυθμίσεις (απαγορευμένο: πλήρης απομόνωση) είτε να γράψει δεύτερη
 * υλοποίηση της κλήσης HTTP.
 */
describe('OpenRouterClient — overrides μοντέλου/θερμοκρασίας (D34)', () => {
  interface ChatRequestBody {
    model?: string;
    temperature?: unknown;
  }

  function captureRequest(): { body: () => ChatRequestBody } {
    let body = {} as ChatRequestBody;

    nock(HOST)
      .post(`${BASE_PATH}/chat/completions`)
      .reply(function (_uri, requestBody) {
        body = requestBody as unknown as ChatRequestBody;
        return [200, completionBody()];
      });

    return { body: () => body };
  }

  it('στέλνει το μοντέλο και τη θερμοκρασία του αιτήματος, όχι των ρυθμίσεων', async () => {
    const captured = captureRequest();

    const client = await createClient({ openRouterTemperature: 0.4 });
    await client.complete({
      ...PROMPT,
      model: 'candidate/model-y',
      temperature: 0.2,
    });

    expect(captured.body().model).toBe('candidate/model-y');
    expect(captured.body().temperature).toBe(0.2);
  });

  it('στέλνει temperature 0 όταν το override είναι άκυρος αριθμός', async () => {
    const captured = captureRequest();

    const client = await createClient({ openRouterTemperature: 0.4 });
    await client.complete({
      ...PROMPT,
      model: 'candidate/model-y',
      temperature: Number.NaN,
    });

    expect(captured.body().temperature).toBe(0);
  });

  it('χωρίς overrides μένουν οι ρυθμίσεις — καμία αλλαγή για το ζωντανό pipeline', async () => {
    const captured = captureRequest();

    const client = await createClient({ openRouterTemperature: 0.4 });
    await client.complete(PROMPT);

    expect(captured.body().model).toBe(MODEL);
    expect(captured.body().temperature).toBe(0.4);
  });
});

describe('OpenRouterClient — retries', () => {
  it('ξαναπροσπαθεί μετά από 429 και επιστρέφει το αποτέλεσμα της δεύτερης κλήσης', async () => {
    let calls = 0;
    nock(HOST)
      .post(`${BASE_PATH}/chat/completions`)
      .times(2)
      .reply(() => {
        calls += 1;
        return calls === 1
          ? [429, { error: 'rate limited' }]
          : [200, completionBody()];
      });

    const client = await createClient({ openRouterMaxRetries: 2 });
    const result = await client.complete(PROMPT);

    expect(calls).toBe(2);
    expect(result.raw).toBe('{"intent":"support"}');
  });

  it('δεν ξαναπροσπαθεί σε 400 — κάνει ακριβώς μία HTTP κλήση', async () => {
    let calls = 0;
    nock(HOST)
      .persist()
      .post(`${BASE_PATH}/chat/completions`)
      .reply(() => {
        calls += 1;
        return [400, { error: { message: 'bad request' } }];
      });

    const client = await createClient({ openRouterMaxRetries: 2 });

    await expect(client.complete(PROMPT)).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it('ξαναπροσπαθεί σε 500 και σταματά όταν εξαντληθούν οι προσπάθειες', async () => {
    let calls = 0;
    nock(HOST)
      .persist()
      .post(`${BASE_PATH}/chat/completions`)
      .reply(() => {
        calls += 1;
        return [500, { error: { message: 'upstream down' } }];
      });

    const client = await createClient({ openRouterMaxRetries: 2 });

    await expect(client.complete(PROMPT)).rejects.toThrow();
    expect(calls).toBe(3);
  });

  it('δεν ξαναπροσπαθεί όταν το OPENROUTER_MAX_RETRIES είναι 0', async () => {
    let calls = 0;
    nock(HOST)
      .persist()
      .post(`${BASE_PATH}/chat/completions`)
      .reply(() => {
        calls += 1;
        return [503, { error: { message: 'unavailable' } }];
      });

    const client = await createClient({ openRouterMaxRetries: 0 });

    await expect(client.complete(PROMPT)).rejects.toThrow();
    expect(calls).toBe(1);
  });

  it('αποτυγχάνει μέσα στο όριο του timeout αντί να περιμένει την απάντηση', async () => {
    nock(HOST)
      .post(`${BASE_PATH}/chat/completions`)
      .delay(2000)
      .reply(200, completionBody());

    const client = await createClient({
      openRouterTimeoutMs: 150,
      openRouterMaxRetries: 0,
    });

    const startedAt = Date.now();
    await expect(client.complete(PROMPT)).rejects.toThrow();
    expect(Date.now() - startedAt).toBeLessThan(1500);
  });
});

/**
 * Ο έλεγχος του D10 — ότι το μοντέλο υποστηρίζει `structured_outputs` —
 * **δεν καταργήθηκε, μετακόμισε** (T29/D18): δεν κρασάρει πια το boot αλλά
 * απαντά με αποτέλεσμα, το οποίο ο `ReadinessService` μεταφράζει σε
 * `MODEL_UNSUPPORTED` και το `/health/ready` σε 503.
 */
describe('OpenRouterClient — έλεγχος μοντέλου (D10)', () => {
  function modelsBody(models: unknown[]) {
    return { data: models };
  }

  it('δεν έχει πια boot check — τίποτα δεν τρέχει στο onModuleInit', async () => {
    const client = await createClient();

    expect(
      (client as unknown as { onModuleInit?: unknown }).onModuleInit,
    ).toBeUndefined();
  });

  it('περνά όταν το μοντέλο δηλώνει structured_outputs', async () => {
    const scope = nock(HOST)
      .get(`${BASE_PATH}/models`)
      .reply(
        200,
        modelsBody([
          {
            id: MODEL,
            supported_parameters: ['tools', 'structured_outputs'],
          },
        ]),
      );

    const client = await createClient();

    await expect(
      client.verifyModelSupportsStructuredOutputs(MODEL),
    ).resolves.toEqual({ supported: true });
    expect(scope.isDone()).toBe(true);
  });

  it('δεν πετά όταν το μοντέλο δεν υποστηρίζει structured_outputs — το εξηγεί', async () => {
    nock(HOST)
      .get(`${BASE_PATH}/models`)
      .reply(200, modelsBody([{ id: MODEL, supported_parameters: ['tools'] }]));

    const client = await createClient();
    const result = await client.verifyModelSupportsStructuredOutputs(MODEL);

    expect(result.supported).toBe(false);
    expect(result).toMatchObject({ reason: 'unsupported' });
    expect(result.supported === false && result.detail).toMatch(
      /structured_outputs[\s\S]*NEEDS_REVIEW/,
    );
  });

  it('ονομάζει το slug όταν το μοντέλο δεν υπάρχει στη λίστα', async () => {
    nock(HOST)
      .get(`${BASE_PATH}/models`)
      .reply(
        200,
        modelsBody([
          { id: 'other/model', supported_parameters: ['structured_outputs'] },
        ]),
      );

    const client = await createClient();
    const result = await client.verifyModelSupportsStructuredOutputs(MODEL);

    expect(result).toMatchObject({ supported: false, reason: 'unknown-model' });
    expect(result.supported === false && result.detail).toContain(MODEL);
  });

  it('επιστρέφει unreachable —όχι exception— όταν το /models είναι απροσπέλαστο', async () => {
    nock(HOST).get(`${BASE_PATH}/models`).replyWithError('ECONNREFUSED');

    const client = await createClient();

    await expect(
      client.verifyModelSupportsStructuredOutputs(MODEL),
    ).resolves.toMatchObject({ supported: false, reason: 'unreachable' });
  });

  it('επιστρέφει unreachable όταν το /models απαντά με σφάλμα HTTP', async () => {
    nock(HOST).get(`${BASE_PATH}/models`).reply(500, 'boom');

    const client = await createClient();

    await expect(
      client.verifyModelSupportsStructuredOutputs(MODEL),
    ).resolves.toMatchObject({ supported: false, reason: 'unreachable' });
  });
});

/**
 * `listModels()` (T31): η λίστα που τροφοδοτεί το `model-select` της φόρμας.
 *
 * Ο client μένει **χαζός** — επιστρέφει τα `supported_parameters` όπως ήρθαν
 * και δεν κρίνει τίποτα. Ποιο μοντέλο είναι συμβατό το υπολογίζει ο
 * controller, ώστε τα ασύμβατα να φαίνονται απενεργοποιημένα αντί να λείπουν.
 */
describe('OpenRouterClient — listModels', () => {
  function modelsBody(models: unknown[]) {
    return { data: models };
  }

  it('επιστρέφει ΟΛΑ τα μοντέλα, μαζί με τα ασύμβατα', async () => {
    nock(HOST)
      .get(`${BASE_PATH}/models`)
      .reply(
        200,
        modelsBody([
          {
            id: MODEL,
            name: 'Vendor: Model X',
            supported_parameters: ['tools', 'structured_outputs'],
          },
          { id: 'vendor/legacy', name: 'Vendor: Legacy' },
        ]),
      );

    const client = await createClient();

    await expect(client.listModels()).resolves.toEqual([
      {
        id: MODEL,
        name: 'Vendor: Model X',
        supportedParameters: ['tools', 'structured_outputs'],
        pricing: null,
        outputModalities: null,
      },
      {
        id: 'vendor/legacy',
        name: 'Vendor: Legacy',
        supportedParameters: [],
        pricing: null,
        outputModalities: null,
      },
    ]);
  });

  it('χρησιμοποιεί το slug ως όνομα όταν το OpenRouter δεν δίνει name', async () => {
    nock(HOST)
      .get(`${BASE_PATH}/models`)
      .reply(200, modelsBody([{ id: MODEL }]));

    const client = await createClient();

    await expect(client.listModels()).resolves.toEqual([
      {
        id: MODEL,
        name: MODEL,
        supportedParameters: [],
        pricing: null,
        outputModalities: null,
      },
    ]);
  });

  /**
   * Το `outputModalities` (T-model-filter) περνά **αυτούσιο** από το
   * `architecture.output_modalities` του `GET /models` — καμία κρίση εδώ. Το
   * αν ένα μοντέλο είναι επιλέξιμο (μόνο-κειμένου) το αποφασίζει ο
   * controller, όχι ο client (ίδιο μοτίβο με το `supportedParameters`).
   */
  it('περνά το architecture.output_modalities αυτούσιο', async () => {
    nock(HOST)
      .get(`${BASE_PATH}/models`)
      .reply(
        200,
        modelsBody([
          {
            id: MODEL,
            name: 'Vendor: Model X',
            architecture: { output_modalities: ['image', 'text'] },
          },
        ]),
      );

    const client = await createClient();
    const models = await client.listModels();

    expect(models[0]?.outputModalities).toEqual(['image', 'text']);
  });

  it('δίνει outputModalities null όταν λείπει το architecture', async () => {
    nock(HOST)
      .get(`${BASE_PATH}/models`)
      .reply(200, modelsBody([{ id: MODEL, name: 'Vendor: Model X' }]));

    const client = await createClient();
    const models = await client.listModels();

    expect(models[0]?.outputModalities).toBeNull();
  });

  /**
   * Το `pricing` του OpenRouter είναι **strings σε USD ανά token**. Ο client
   * δεν το μεταφράζει: η μετατροπή σε τιμή ανά εκατομμύριο είναι κρίση
   * παρουσίασης και ζει στον controller (κανόνας 2 — ο client μένει χαζός).
   */
  it('περνά το pricing αυτούσιο — καμία μετατροπή, κανένα parsing', async () => {
    nock(HOST)
      .get(`${BASE_PATH}/models`)
      .reply(
        200,
        modelsBody([
          {
            id: MODEL,
            name: 'Vendor: Model X',
            pricing: {
              prompt: '0.000003',
              completion: '0.000015',
              request: '0',
            },
          },
        ]),
      );

    const client = await createClient();
    const models = await client.listModels();

    expect(models[0]?.pricing).toEqual({
      prompt: '0.000003',
      completion: '0.000015',
      request: '0',
    });
  });

  it('δίνει pricing null όταν το OpenRouter δεν στέλνει τιμολόγηση', async () => {
    nock(HOST)
      .get(`${BASE_PATH}/models`)
      .reply(200, modelsBody([{ id: MODEL, name: 'Vendor: Model X' }]));

    const client = await createClient();
    const models = await client.listModels();

    expect(models[0]?.pricing).toBeNull();
  });

  it('πετά —όχι κενή λίστα— όταν το /models απαντά με σφάλμα', async () => {
    nock(HOST).get(`${BASE_PATH}/models`).reply(500, 'boom');

    const client = await createClient();

    await expect(client.listModels()).rejects.toThrow();
  });

  it('πετά όταν το OpenRouter είναι απροσπέλαστο', async () => {
    nock(HOST).get(`${BASE_PATH}/models`).replyWithError('ECONNREFUSED');

    const client = await createClient();

    await expect(client.listModels()).rejects.toThrow();
  });
});
