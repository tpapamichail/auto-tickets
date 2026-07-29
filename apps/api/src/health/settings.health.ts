import { Injectable } from '@nestjs/common';
import {
  HealthIndicatorResult,
  HealthIndicatorService,
} from '@nestjs/terminus';

import { ReadinessService } from '../config/readiness.service';

/**
 * Health indicator για τις **ρυθμίσεις** (D18).
 *
 * Μπαίνει μόνο στο `/health/ready`, ποτέ στο `/health`: ένα αρύθμιστο instance
 * είναι ζωντανό — απαντά, σερβίρει τα `/admin/*` που θα το διορθώσουν και
 * εκθέτει μετρικές. Αν το liveness εξαρτιόταν από τις ρυθμίσεις, ο
 * orchestrator θα το ανακύκλωνε σε βρόχο και δεν θα υπήρχε ποτέ ζωντανή
 * διεργασία για να δεχτεί τη διόρθωση — δηλαδή το ίδιο ακριβώς deadlock που
 * το D18 υπάρχει για να λύσει.
 */
@Injectable()
export class SettingsHealthIndicator {
  constructor(
    private readonly healthIndicatorService: HealthIndicatorService,
    private readonly readiness: ReadinessService,
  ) {}

  async isConfigured<Key extends string>(
    key: Key,
  ): Promise<HealthIndicatorResult<Key>> {
    const session = this.healthIndicatorService.check(key);
    const { ready, problems } = await this.readiness.check();

    if (ready) {
      return session.up();
    }

    // Η **λίστα** μπαίνει στο σώμα, όχι ένα μήνυμα: το 503 πρέπει να λέει τι
    // ακριβώς να διορθώσεις, αλλιώς αντικαθιστά το stack trace του παλιού
    // crash με κάτι χειρότερο — σιωπή.
    return session.down({ problems: [...problems] });
  }
}
