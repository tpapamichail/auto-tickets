import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { LoggerModule, Params } from 'nestjs-pino';
import { LoggerOptions } from 'pino';

import { AdminModule } from './admin/admin.module';
import { ClassificationModule } from './classification/classification.module';
import { AppConfigService } from './config/app-config.service';
import { ConfigModule } from './config/config.module';
import { ReadinessModule } from './config/readiness.module';
import { SettingsModule } from './config/settings.module';
import { HealthModule } from './health/health.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { MetricsModule } from './metrics/metrics.module';
import { PersistenceModule } from './persistence/persistence.module';
import { PipelineModule } from './processing/pipeline.module';
import { QueueModule } from './queue/queue.module';
import { ReplayModule } from './replay/replay.module';
import { ZohoModule } from './zoho/zoho.module';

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
 * Το root module — από το T22 και μετά, ολόκληρη η εφαρμογή.
 *
 * - `ConfigModule` — global, επικυρώνει το env στο boot (bootstrap μόνο, D17).
 * - `SettingsModule` — global, οι λειτουργικές ρυθμίσεις από τη Mongo με
 *   fallback στο env. Μπαίνει **μετά** το `PersistenceModule`, του οποίου το
 *   `SettingsRepository` είναι η πηγή του.
 * - `LoggerModule` — pino με redaction (δες `PINO_REDACT_PATHS`).
 * - `MongooseModule.forRootAsync` — η **σύνδεση** στη Mongo. Το
 *   `MongooseCoreModule` είναι global, οπότε το `PersistenceModule` και ο
 *   `MongooseHealthIndicator` τη βλέπουν χωρίς δικό τους import.
 * - `ReadinessModule` — global, ο έλεγχος «είμαστε ρυθμισμένοι;» (D18). Μπαίνει
 *   **μετά** τα `ZohoModule`/`ClassificationModule`, τους clients των οποίων
 *   καλεί, και **πριν** από όποιον τον καταναλώνει (health, ingestion,
 *   pipeline) — αν και ως global η σειρά είναι θέμα ανάγνωσης, όχι DI.
 * - `PersistenceModule`, `QueueModule`, `ZohoModule`, `ClassificationModule` —
 *   δηλώνονται **ρητά** παρότι τα φέρνουν ούτως ή άλλως τα modules από κάτω.
 *   Τα modules του Nest είναι singletons, οπότε το κόστος είναι μηδέν, και η
 *   σύνθεση της εφαρμογής διαβάζεται σε ένα σημείο αντί να ανακατασκευάζεται
 *   από το γράφημα εξαρτήσεων.
 * - `IngestionModule` — poller, watermark, claim reaper. **Προσοχή:** από τη
 *   στιγμή που μπαίνει εδώ, κάθε boot ξεκινά κύκλο polling προς το πραγματικό
 *   Zoho· ο διακόπτης είναι το `POLLER_ENABLED` (δες `env.schema.ts`).
 * - `PipelineModule` — τα stages και η σύνδεσή τους με τον BullMQ worker.
 *   Φέρνει μαζί του το `ProcessingModule`.
 * - `ReplayModule` — το replay lab (D34): ο `ReplayService` και ο worker της
 *   ουράς `replay`. **Προσοχή:** από τη στιγμή που μπαίνει εδώ, κάθε boot
 *   σηκώνει δεύτερο BullMQ worker — με concurrency 1 και δική του ουρά, ώστε
 *   να μην ανταγωνίζεται ποτέ το triage.
 * - `HealthModule` / `MetricsModule` / `AdminModule` — τα endpoints.
 *
 * **Το `ScheduleModule.forRoot()` μένει στο `IngestionModule`.** Καλείται μία
 * φορά ανά εφαρμογή (interval του poller, `@Cron` του claim reaper). Με το
 * T92 (D35) το ingestion **έπαψε** να είναι το μοναδικό module με χρονισμένη
 * δουλειά: ο `ReplayReaperService` του `ReplayModule` έχει κι αυτός `@Cron`.
 * Η μετακόμιση εδώ εξακολουθεί να μη χρειάζεται — το `forRoot()` είναι
 * `global: true` και ο explorer σαρώνει όλους τους providers, όπου κι αν
 * ζουν· η προϋπόθεση του T13 έγινε πραγματικότητα χωρίς να αλλάξει τίποτα
 * λειτουργικά.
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
    PersistenceModule,
    SettingsModule,
    QueueModule,
    ZohoModule,
    ClassificationModule,
    ReadinessModule,
    IngestionModule,
    PipelineModule,
    ReplayModule,
    HealthModule,
    MetricsModule,
    AdminModule,
  ],
})
export class AppModule {}
