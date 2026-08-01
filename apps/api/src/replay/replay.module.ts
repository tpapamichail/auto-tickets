import { Module } from '@nestjs/common';

import { ClassificationModule } from '../classification/classification.module';
import { ConfigModule } from '../config/config.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { QueueModule } from '../queue/queue.module';
import { ReplayExecutorService } from './replay-executor.service';
import { REPLAY_EXECUTOR } from './replay-executor.token';
import { ReplayReaperService } from './replay-reaper.service';
import {
  REPLAY_WORKER_OPTIONS,
  ReplayProcessor,
  ReplayWorkerOptions,
} from './replay.processor';
import { ReplayService } from './replay.service';

/** Παραγωγικές ρυθμίσεις: default prefix του BullMQ, κανένα override. */
const defaultWorkerOptions: ReplayWorkerOptions = {};

/**
 * Το replay lab (D34): ο `ReplayService` (preview/create), ο worker της ουράς
 * `replay` και ο reaper των κολλημένων run (D35, T92).
 *
 * Ο `ReplayReaperService` έχει `@Cron` αλλά **δεν** φέρνει
 * `ScheduleModule.forRoot()`: καλείται μία φορά ανά εφαρμογή, στο
 * `IngestionModule`, και είναι global — ο explorer σαρώνει όλους τους
 * providers του container. Δεύτερο `forRoot()` εδώ θα ήταν διπλή εγγραφή.
 *
 * Δεν κάνει import το `SettingsModule` — είναι global (D17). Κάνει import το
 * `QueueModule` επειδή είναι **producer** της ουράς `replay`· ο worker
 * φτιάχνει δικό του connection, όπως ο `TriageProcessor`.
 *
 * Το `ClassificationModule` μπαίνει για **έναν** provider: τον
 * `OpenRouterClient`. Ό,τι άλλο χρειάζεται το πείραμα από την ταξινόμηση
 * (system prompt, schema, pure decide) είναι καθαρές συναρτήσεις — ο
 * `LlmClassifierService` **δεν** εισάγεται πουθενά, γιατί εκείνος γράφει
 * `classification_audit` (D34: το replay store της παραγωγής μένει ανέγγιχτο).
 */
@Module({
  imports: [ConfigModule, PersistenceModule, QueueModule, ClassificationModule],
  providers: [
    ReplayService,
    ReplayProcessor,
    ReplayReaperService,
    { provide: REPLAY_WORKER_OPTIONS, useValue: defaultWorkerOptions },
    { provide: REPLAY_EXECUTOR, useClass: ReplayExecutorService },
  ],
  exports: [ReplayService],
})
export class ReplayModule {}
