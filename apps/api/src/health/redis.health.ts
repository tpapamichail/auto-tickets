import { Inject, Injectable } from '@nestjs/common';
import {
  HealthIndicatorResult,
  HealthIndicatorService,
} from '@nestjs/terminus';
import { Queue } from 'bullmq';

import { TRIAGE_QUEUE, TriageJobData } from '../queue/queue.constants';

/** Πόσο περιμένουμε ένα `PING` πριν θεωρήσουμε το Redis πεσμένο. */
export const REDIS_PING_TIMEOUT_MS = 1_500;

const PONG = 'PONG';

/** Ό,τι ακριβώς χρειάζεται ο indicator από το Redis client. */
interface PingableClient {
  ping(): Promise<string>;
}

/**
 * Health indicator για το Redis. Δεν ανοίγει δικό του connection: κάνει
 * `PING` πάνω στο **ίδιο** connection που χρησιμοποιεί το BullMQ
 * (`Queue.client`). Ένα ξεχωριστό connection θα μπορούσε να είναι υγιές ενώ
 * αυτό της ουράς είναι πεσμένο — το health check θα έλεγε ψέματα.
 */
@Injectable()
export class RedisHealthIndicator {
  constructor(
    private readonly healthIndicatorService: HealthIndicatorService,
    @Inject(TRIAGE_QUEUE) private readonly queue: Queue<TriageJobData>,
  ) {}

  async pingCheck<Key extends string>(
    key: Key,
    timeoutMs: number = REDIS_PING_TIMEOUT_MS,
  ): Promise<HealthIndicatorResult<Key>> {
    const session = this.healthIndicatorService.check(key);

    try {
      // Το `RedisClient` του BullMQ είναι ένωση τύπων (Redis | Cluster) που
      // δεν εκθέτει το `ping()` με κοινή υπογραφή· στενεύουμε σε ό,τι
      // πραγματικά χρησιμοποιούμε.
      const client = (await this.queue.client) as unknown as PingableClient;
      const response = await withTimeout(client.ping(), timeoutMs);

      if (response !== PONG) {
        return session.down(
          `Το Redis απάντησε '${response}' αντί για '${PONG}'.`,
        );
      }

      return session.up();
    } catch (error) {
      return session.down(
        error instanceof Error ? error.message : 'άγνωστο σφάλμα Redis',
      );
    }
  }
}

/**
 * Το `maxRetriesPerRequest: null` που απαιτεί το BullMQ κάνει το ioredis να
 * βάζει εντολές σε ουρά επ' άπειρον όσο η σύνδεση είναι πεσμένη — χωρίς ρητό
 * όριο το `/health` θα κρεμούσε αντί να απαντήσει 503.
 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Το Redis δεν απάντησε σε ${timeoutMs}ms.`));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
