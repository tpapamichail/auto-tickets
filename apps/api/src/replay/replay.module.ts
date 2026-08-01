import { Module } from '@nestjs/common';

import { ClassificationModule } from '../classification/classification.module';
import { ConfigModule } from '../config/config.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { QueueModule } from '../queue/queue.module';
import { ReplayExecutorService } from './replay-executor.service';
import { REPLAY_EXECUTOR } from './replay-executor.token';
import {
  REPLAY_WORKER_OPTIONS,
  ReplayProcessor,
  ReplayWorkerOptions,
} from './replay.processor';
import { ReplayService } from './replay.service';

/** Παραγωγικές ρυθμίσεις: default prefix του BullMQ, κανένα override. */
const defaultWorkerOptions: ReplayWorkerOptions = {};

/**
 * Το replay lab (D34): ο `ReplayService` (preview/create) και ο worker της
 * ουράς `replay`.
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
    { provide: REPLAY_WORKER_OPTIONS, useValue: defaultWorkerOptions },
    { provide: REPLAY_EXECUTOR, useClass: ReplayExecutorService },
  ],
  exports: [ReplayService],
})
export class ReplayModule {}
