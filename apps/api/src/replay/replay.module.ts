import { Injectable, Logger, Module } from '@nestjs/common';

import { ConfigModule } from '../config/config.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { QueueModule } from '../queue/queue.module';
import { REPLAY_EXECUTOR } from './replay-executor.token';
import type {
  ReplayExecution,
  ReplayExecutionRequest,
  ReplayExecutor,
} from './replay-executor.token';
import {
  REPLAY_WORKER_OPTIONS,
  ReplayProcessor,
  ReplayWorkerOptions,
} from './replay.processor';
import { ReplayService } from './replay.service';

/** Παραγωγικές ρυθμίσεις: default prefix του BullMQ, κανένα override. */
const defaultWorkerOptions: ReplayWorkerOptions = {};

/**
 * **Προσωρινός executor (T87) — τον αντικαθιστά το T88.**
 *
 * Δεν καλεί κανένα μοντέλο και δεν προσποιείται ότι έκρινε: επιστρέφει
 * αποτέλεσμα με κωδικό σφάλματος, οπότε κάθε μήνυμα μετριέται `failed` και ο
 * χειριστής βλέπει «το πείραμα δεν έτρεξε» αντί για ένα run γεμάτο ψεύτικα
 * «καμία αλλαγή». Ένα stub που επέστρεφε `changed: false` θα ήταν ακριβώς η
 * σιωπηλή αναλήθεια που απαγορεύει το D34.
 */
@Injectable()
export class NotImplementedReplayExecutor implements ReplayExecutor {
  static readonly ERROR_CODE = 'EXECUTOR_NOT_IMPLEMENTED';

  private readonly logger = new Logger(NotImplementedReplayExecutor.name);

  execute(request: ReplayExecutionRequest): Promise<ReplayExecution> {
    this.logger.warn(
      `replay executor stub (T88 δεν έχει υλοποιηθεί) runId=${request.runId} ` +
        `zohoMessageId=${request.entry.zohoMessageId}`,
    );

    return Promise.resolve({
      newDecision: null,
      changed: false,
      changedFields: [],
      usage: null,
      error: NotImplementedReplayExecutor.ERROR_CODE,
    });
  }
}

/**
 * Το replay lab (D34): ο `ReplayService` (preview/create) και ο worker της
 * ουράς `replay`.
 *
 * Δεν κάνει import το `SettingsModule` — είναι global (D17). Κάνει import το
 * `QueueModule` επειδή είναι **producer** της ουράς `replay`· ο worker
 * φτιάχνει δικό του connection, όπως ο `TriageProcessor`.
 */
@Module({
  imports: [ConfigModule, PersistenceModule, QueueModule],
  providers: [
    ReplayService,
    ReplayProcessor,
    { provide: REPLAY_WORKER_OPTIONS, useValue: defaultWorkerOptions },
    { provide: REPLAY_EXECUTOR, useClass: NotImplementedReplayExecutor },
  ],
  exports: [ReplayService],
})
export class ReplayModule {}
