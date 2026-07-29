import { Injectable } from '@nestjs/common';
import {
  HealthIndicatorResult,
  HealthIndicatorService,
} from '@nestjs/terminus';

import { TriageProcessor } from '../processing/triage.processor';

/**
 * Health indicator για τον BullMQ worker του triage.
 *
 * Η διάκριση liveness/readiness εδώ είναι ουσιαστική: το Mongo και το Redis
 * μπορεί να απαντούν κανονικά ενώ ο worker έχει τερματίσει — τότε η ουρά
 * γεμίζει σιωπηλά και κανένα μήνυμα δεν επεξεργάζεται. Γι' αυτό ο έλεγχος
 * μπαίνει στο `/health/ready` (να βγει το instance από το load balancing) και
 * όχι στο `/health` (να μην γίνει restart loop σε στιγμιαίο shutdown).
 */
@Injectable()
export class TriageWorkerHealthIndicator {
  constructor(
    private readonly healthIndicatorService: HealthIndicatorService,
    private readonly triageProcessor: TriageProcessor,
  ) {}

  isRunning<Key extends string>(key: Key): HealthIndicatorResult<Key> {
    const session = this.healthIndicatorService.check(key);
    const worker = this.triageProcessor.getWorker();

    if (worker === null) {
      return session.down(
        'Ο BullMQ worker του triage δεν έχει δημιουργηθεί (πριν το init ή μετά το shutdown).',
      );
    }

    if (!worker.isRunning()) {
      return session.down('Ο BullMQ worker του triage έχει σταματήσει.');
    }

    return session.up();
  }
}
