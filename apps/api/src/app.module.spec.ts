import pino from 'pino';

import { AdminModule } from './admin/admin.module';
import {
  AppModule,
  PINO_REDACT_CENSOR,
  PINO_REDACT_PATHS,
  buildPinoOptions,
  buildPinoParams,
} from './app.module';
import { ClassificationModule } from './classification/classification.module';
import { HealthModule } from './health/health.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { MetricsModule } from './metrics/metrics.module';
import { PersistenceModule } from './persistence/persistence.module';
import { PipelineModule } from './processing/pipeline.module';
import { QueueModule } from './queue/queue.module';
import { ReplayModule } from './replay/replay.module';
import { ZohoModule } from './zoho/zoho.module';

/** Λογάρει ένα αντικείμενο και επιστρέφει την παρσαρισμένη γραμμή JSON. */
function logAndParse<T extends Record<string, unknown>>(
  payload: Record<string, unknown>,
  logLevel = 'info',
): T {
  const lines: string[] = [];
  const stream = {
    write: (line: string): void => {
      lines.push(line);
    },
  };

  const logger = pino(
    buildPinoOptions({ logLevel, isProduction: true }),
    stream,
  );
  logger.info(payload, 'δοκιμαστική γραμμή');

  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]) as T;
}

describe('pino config — redaction', () => {
  it('σβήνει το authorization header', () => {
    const line = logAndParse({ authorization: 'Bearer πολύ-μυστικό' });

    expect(line.authorization).toBe(PINO_REDACT_CENSOR);
    expect(JSON.stringify(line)).not.toContain('πολύ-μυστικό');
  });

  it('σβήνει accessToken, refresh_token και apiKey', () => {
    const line = logAndParse({
      accessToken: 'access-μυστικό',
      refresh_token: 'refresh-μυστικό',
      apiKey: 'key-μυστικό',
    });

    expect(line.accessToken).toBe(PINO_REDACT_CENSOR);
    expect(line.refresh_token).toBe(PINO_REDACT_CENSOR);
    expect(line.apiKey).toBe(PINO_REDACT_CENSOR);
    expect(JSON.stringify(line)).not.toContain('μυστικό');
  });

  it('σβήνει το nested req.headers.authorization των HTTP logs', () => {
    const line = logAndParse<{
      req: { headers: { authorization: string; accept: string } };
    }>({
      req: {
        method: 'GET',
        url: '/metrics',
        headers: { authorization: 'Bearer μυστικό-header', accept: '*/*' },
      },
    });

    expect(line.req.headers.authorization).toBe(PINO_REDACT_CENSOR);
    expect(line.req.headers.accept).toBe('*/*');
  });

  it('σβήνει tokens που βρίσκονται ένα επίπεδο βαθύτερα, μέσω wildcard', () => {
    const line = logAndParse<{
      zoho: { accessToken: string; service: string };
    }>({
      zoho: { accessToken: 'μυστικό-zoho', service: 'MAIL' },
    });

    expect(line.zoho.accessToken).toBe(PINO_REDACT_CENSOR);
    expect(line.zoho.service).toBe('MAIL');
  });

  it('σβήνει το authorization ανεξαρτήτως πεζών/κεφαλαίων', () => {
    // Τα paths του pino είναι case-sensitive — γι' αυτό δηλώνονται ρητά και
    // οι δύο γραφές. Χωρίς αυτό, ένα raw header object θα διέρρεε το token.
    const line = logAndParse({ Authorization: 'Bearer κεφαλαίο-μυστικό' });

    expect(line.Authorization).toBe(PINO_REDACT_CENSOR);
  });

  it('δεν αγγίζει πεδία που δεν είναι μυστικά — το zohoMessageId μένει ορατό', () => {
    const line = logAndParse({ zohoMessageId: '1234567890', decision: 'SKIP' });

    expect(line.zohoMessageId).toBe('1234567890');
    expect(line.decision).toBe('SKIP');
  });

  it('δηλώνει τα τέσσερα paths που απαιτεί το T24', () => {
    for (const path of [
      'authorization',
      'accessToken',
      'refresh_token',
      'apiKey',
    ]) {
      expect(PINO_REDACT_PATHS).toContain(path);
    }
  });
});

describe('pino config — παράμετροι', () => {
  it('παίρνει το level από το config και όχι από το process.env', () => {
    const options = buildPinoOptions({ logLevel: 'warn', isProduction: true });

    expect(options.level).toBe('warn');
  });

  it('σε production γράφει σκέτο JSON, χωρίς transport για pretty printing', () => {
    const params = buildPinoParams({ logLevel: 'info', isProduction: true });
    const pinoHttp = params.pinoHttp as Record<string, unknown>;

    expect(pinoHttp.transport).toBeUndefined();
  });

  it('εκτός production ενεργοποιεί το pino-pretty για αναγνώσιμα logs', () => {
    const params = buildPinoParams({ logLevel: 'debug', isProduction: false });
    const pinoHttp = params.pinoHttp as { transport?: { target?: string } };

    expect(pinoHttp.transport?.target).toBe('pino-pretty');
  });

  it('τα redaction paths ισχύουν και στα HTTP logs του pino-http', () => {
    const params = buildPinoParams({ logLevel: 'info', isProduction: true });
    const pinoHttp = params.pinoHttp as {
      redact?: { paths: string[]; censor: string };
    };

    expect(pinoHttp.redact?.paths).toEqual(PINO_REDACT_PATHS);
    expect(pinoHttp.redact?.censor).toBe(PINO_REDACT_CENSOR);
  });
});

/**
 * Έλεγχος **σύνθεσης**, όχι εκκίνησης: διαβάζει τα metadata του `@Module`
 * χωρίς να σηκώσει τίποτα. Ένα module που ξεχάστηκε δεν φαίνεται σε κανένα
 * unit test — φαίνεται στην παραγωγή, ως pipeline που δεν τρέχει ποτέ.
 */
describe('AppModule — σύνθεση', () => {
  const imports = (Reflect.getMetadata('imports', AppModule) ??
    []) as unknown[];

  it.each([
    ['PersistenceModule', PersistenceModule],
    ['QueueModule', QueueModule],
    ['ZohoModule', ZohoModule],
    ['ClassificationModule', ClassificationModule],
    ['IngestionModule', IngestionModule],
    ['PipelineModule', PipelineModule],
    ['HealthModule', HealthModule],
    ['MetricsModule', MetricsModule],
    ['AdminModule', AdminModule],
    ['ReplayModule', ReplayModule],
  ])('φορτώνει το %s', (_name, module) => {
    expect(imports).toContain(module);
  });
});
