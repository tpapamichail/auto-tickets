import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { LoggerModule, Params } from 'nestjs-pino';
import { LoggerOptions } from 'pino';

import { AppConfigService } from './config/app-config.service';
import { ConfigModule } from './config/config.module';
import { HealthModule } from './health/health.module';
import { MetricsModule } from './metrics/metrics.module';

/** Η τιμή που αντικαθιστά κάθε redacted πεδίο στα logs. */
export const PINO_REDACT_CENSOR = '[Redacted]';

/**
 * Paths που **δεν** επιτρέπεται να φτάσουν ποτέ σε log line.
 *
 * Δύο παγίδες του pino που καθορίζουν αυτή τη λίστα:
 *
 * 1. **Case-sensitive.** Το `authorization` δεν πιάνει το `Authorization`.
 *    Το Express πεζοποιεί τα headers, αλλά ένα raw αντικείμενο headers που
 *    λογάρεται κατά λάθος δεν πεζοποιείται — γι' αυτό δηλώνονται και οι δύο.
 * 2. **Χωρίς recursive wildcard.** Το `*` καλύπτει **ένα** επίπεδο· δεν
 *    υπάρχει `**`. Άρα κάθε βάθος που μας ενδιαφέρει γράφεται ρητά — εξ ου
 *    και τα `req.headers.*` δίπλα στα `*.authorization`.
 *
 * Οι snake_case παραλλαγές (`refresh_token`, `access_token`) είναι αυτές που
 * επιστρέφει το OAuth του Zoho· οι camelCase αυτές που χρησιμοποιεί ο δικός
 * μας κώδικας. Και οι δύο γραφές μπαίνουν, γιατί το κόστος ενός επιπλέον
 * path είναι μηδενικό και το κόστος μιας διαρροής δεν είναι.
 */
export const PINO_REDACT_PATHS: string[] = [
  // Επίπεδο 0 — ό,τι λογάρεται σκέτο.
  'authorization',
  'Authorization',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'apiKey',
  'api_key',
  'password',
  'cookie',
  // Επίπεδο 1 — οποιοδήποτε αντικείμενο περιέχει τα παραπάνω.
  '*.authorization',
  '*.Authorization',
  '*.accessToken',
  '*.access_token',
  '*.refreshToken',
  '*.refresh_token',
  '*.apiKey',
  '*.api_key',
  '*.password',
  '*.cookie',
  // Επίπεδο 2 — τα αυτόματα HTTP logs του pino-http.
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

/** Το υποσύνολο του `AppConfigService` που χρειάζεται ο logger. */
export type LoggerConfig = Pick<AppConfigService, 'logLevel' | 'isProduction'>;

/**
 * Οι επιλογές του pino logger. Καμία ανάγνωση `process.env` — το level
 * έρχεται από το validated config (κανόνας «καμία πρόσβαση σε `process.env`
 * εκτός του config»).
 */
export function buildPinoOptions(config: LoggerConfig): LoggerOptions {
  return {
    level: config.logLevel,
    redact: { paths: PINO_REDACT_PATHS, censor: PINO_REDACT_CENSOR },
  };
}

/**
 * Οι παράμετροι του `nestjs-pino`. Σε production το output είναι σκέτο JSON
 * (ένα object ανά γραμμή, έτοιμο για log shipper)· εκτός production περνά
 * από `pino-pretty` για να διαβάζεται από άνθρωπο.
 */
export function buildPinoParams(config: LoggerConfig): Params {
  return {
    pinoHttp: {
      ...buildPinoOptions(config),
      ...(config.isProduction
        ? {}
        : {
            transport: {
              target: 'pino-pretty',
              options: { singleLine: true },
            },
          }),
      // Τα health/metrics endpoints χτυπιούνται κάθε λίγα δευτερόλεπτα από
      // τον scraper και τον orchestrator· χωρίς αυτό πνίγουν κάθε άλλη γραμμή.
      autoLogging: {
        ignore: (request: { url?: string }): boolean =>
          request.url === '/metrics' ||
          request.url === '/health' ||
          request.url === '/health/ready',
      },
    },
  };
}

/**
 * Το root module.
 *
 * **Τι υπάρχει εδώ και γιατί:** μόνο ό,τι απαιτείται για να λειτουργούν τα
 * health checks, οι μετρικές και το structured logging.
 * - `ConfigModule` — global, επικυρώνει το env στο boot.
 * - `LoggerModule` — pino με redaction (δες `PINO_REDACT_PATHS`).
 * - `MongooseModule.forRootAsync` — η **σύνδεση** στη Mongo, την οποία
 *   χρειάζεται ο `MongooseHealthIndicator` του `/health`. Το
 *   `MongooseCoreModule` είναι global, οπότε το `HealthModule` τη βλέπει
 *   χωρίς δικό του import.
 * - `HealthModule` / `MetricsModule` — τα endpoints του T24. Μέσω αυτών
 *   μπαίνουν και τα `QueueModule` (Redis + βάθος ουράς) και `ProcessingModule`
 *   (ο worker που ελέγχει το `/health/ready`).
 *
 * **Τι λείπει σκόπιμα:** `PersistenceModule` (repositories), `ZohoModule`,
 * `AdminModule` και η σύνδεση των stages. Ανήκουν στο T22 (pipeline wiring) —
 * η προσθήκη τους εδώ θα σήκωνε ολόκληρη την pipeline πριν αυτή υπάρχει.
 */
@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => buildPinoParams(config),
    }),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({ uri: config.mongoUri }),
    }),
    HealthModule,
    MetricsModule,
  ],
})
export class AppModule {}
