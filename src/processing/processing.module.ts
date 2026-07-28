import { Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import {
  TRIAGE_WORKER_OPTIONS,
  TriageProcessor,
  TriageWorkerOptions,
} from './triage.processor';

/** Παραγωγικές ρυθμίσεις: default prefix του BullMQ, κανένα override. */
const defaultWorkerOptions: TriageWorkerOptions = {};

/**
 * Η ορχήστρωση του triage. Σήμερα περιέχει μόνο τον worker-σκελετό (T15)·
 * τα stages (`stages/`) και η σύνδεσή τους μπαίνουν στο T22.
 *
 * Δεν κάνει import το `QueueModule`: ο worker είναι **consumer** και φτιάχνει
 * δικό του connection (δες `TriageProcessor`). Το `QueueModule` είναι ο
 * producer, τον οποίο χρησιμοποιεί το `ingestion`.
 */
@Module({
  imports: [ConfigModule],
  providers: [
    { provide: TRIAGE_WORKER_OPTIONS, useValue: defaultWorkerOptions },
    TriageProcessor,
  ],
  exports: [TriageProcessor],
})
export class ProcessingModule {}
