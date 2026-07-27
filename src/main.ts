import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module';
import { AppConfigService } from './config/app-config.service';

/** Τα σήματα μετά από τα οποία η εφαρμογή κλείνει ομαλά. */
export const SHUTDOWN_SIGNALS: NodeJS.Signals[] = ['SIGTERM', 'SIGINT'];

/**
 * Πόσο περιμένουμε το graceful shutdown πριν τερματίσουμε βίαια.
 *
 * Πρέπει να είναι **μεγαλύτερο** από τη διάρκεια ενός job (ο worker αφήνει τα
 * ενεργά jobs να τελειώσουν) και **μικρότερο** από το `terminationGracePeriod`
 * του orchestrator, αλλιώς το SIGKILL έρχεται πριν προλάβουμε να κλείσουμε.
 * Τα 30s καλύπτουν ένα job που περιμένει LLM στο `OPENROUTER_TIMEOUT_MS`.
 */
export const SHUTDOWN_TIMEOUT_MS = 30_000;

/**
 * Δίχτυ ασφαλείας γύρω από τα shutdown hooks του Nest.
 *
 * Το `enableShutdownHooks()` περιμένει **επ' άπειρον** να ολοκληρωθούν τα
 * `onModuleDestroy`. Ένα κολλημένο socket προς Redis ή μια κλήση Zoho που δεν
 * απαντά αρκεί για να μη σβήσει ποτέ η διεργασία — και ο orchestrator θα
 * στείλει SIGKILL, σκοτώνοντας τα εν εξελίξει jobs. Εδώ μπαίνει ρητό όριο:
 * τερματίζουμε εμείς, ελεγχόμενα και με log.
 *
 * Το χρονόμετρο είναι `unref()`-αρισμένο ώστε, αν το shutdown τελειώσει
 * κανονικά, να μην κρατά το event loop ζωντανό μέχρι να λήξει.
 *
 * @returns συνάρτηση που ξηλώνει τους listeners (χρησιμοποιείται στα tests).
 */
export function armShutdownWatchdog(
  timeoutMs: number,
  onTimeout: (signal: NodeJS.Signals) => void,
): () => void {
  const listeners = new Map<NodeJS.Signals, () => void>();

  for (const signal of SHUTDOWN_SIGNALS) {
    const listener = (): void => {
      const timer = setTimeout(() => onTimeout(signal), timeoutMs);
      timer.unref();
    };

    process.on(signal, listener);
    listeners.set(signal, listener);
  }

  return (): void => {
    for (const [signal, listener] of listeners) {
      process.off(signal, listener);
    }
    listeners.clear();
  };
}

export async function bootstrap(): Promise<INestApplication> {
  // `bufferLogs`: κρατά τα μηνύματα του boot μέχρι να είναι έτοιμος ο pino,
  // ώστε καμία γραμμή να μη βγει χωρίς redaction ή σε λάθος μορφή.
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = app.get(Logger);
  app.useLogger(logger);

  // Χωρίς αυτό τα `onModuleDestroy` (worker.close(), Redis quit, Mongo close)
  // δεν τρέχουν ποτέ σε SIGTERM — τα jobs κόβονται στη μέση.
  app.enableShutdownHooks();

  armShutdownWatchdog(SHUTDOWN_TIMEOUT_MS, (signal) => {
    logger.error(
      `Το graceful shutdown δεν ολοκληρώθηκε σε ${SHUTDOWN_TIMEOUT_MS}ms μετά το ${signal} — βίαιος τερματισμός.`,
    );
    process.exit(1);
  });

  // Η θύρα έρχεται από το validated config, ΟΧΙ από `process.env.PORT`.
  const config = app.get(AppConfigService);
  await app.listen(config.port);

  return app;
}

// Μόνο όταν το αρχείο τρέχει ως entrypoint (`node dist/main`). Χωρίς αυτόν τον
// έλεγχο, οποιοδήποτε test κάνει import τις εξαγωγές του αρχείου θα σήκωνε
// ολόκληρη την εφαρμογή ως παρενέργεια.
if (require.main === module) {
  void bootstrap();
}
