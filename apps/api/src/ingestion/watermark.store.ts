import { randomUUID } from 'node:crypto';
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { AppConfigService } from '../config/app-config.service';
import { createTriageRedisConnection } from '../queue/queue.module';

/** Redis key του distributed lock που εμποδίζει ταυτόχρονο poll. */
export const WATERMARK_LOCK_KEY = 'poller:lock';

/** Redis key του watermark (τελευταίο `receivedTime` που είδαμε), ISO string. */
export const WATERMARK_KEY = 'poller:watermark';

/**
 * Ατομικό release: σβήνει το lock **μόνο** αν η τιμή του ταιριάζει με το
 * token που κατέχει ο καλών. Χωρίς αυτό, ένα αργό instance (π.χ. μετά από
 * GC pause ή αργό network) θα μπορούσε να σβήσει το lock που έχει πλέον
 * αποκτήσει ένα άλλο instance μετά τη λήξη του TTL του πρώτου.
 */
const RELEASE_LOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

/**
 * Redis-backed watermark + distributed lock για τον poller (T13).
 *
 * Το store είναι σκόπιμα «χαζό»: δεν εφαρμόζει το overlap του
 * `POLL_OVERLAP_MINUTES` ούτε αποφασίζει TTL — αυτά τα κάνει ο caller.
 * Επιστρέφει/αποθηκεύει ωμές τιμές.
 */
@Injectable()
export class WatermarkStore implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(config: AppConfigService) {
    // Ίδιο connection factory με το BullMQ queue (T11) — καμία δική μας
    // ανάγνωση από `process.env`.
    this.redis = createTriageRedisConnection(config);
  }

  /**
   * `SET poller:lock <randomToken> NX PX <ttlMs>`.
   * Επιστρέφει το token αν αποκτήθηκε το lock, `null` αν το κατέχει ήδη
   * κάποιος άλλος. Το token είναι κρυπτογραφικά τυχαίο (`randomUUID`) —
   * δύο instances δεν παράγουν ποτέ το ίδιο, άρα το release-by-token δεν
   * σπάει ποτέ κατά λάθος το lock άλλου instance.
   */
  async acquireLock(ttlMs: number): Promise<string | null> {
    const token = randomUUID();
    const result = await this.redis.set(
      WATERMARK_LOCK_KEY,
      token,
      'PX',
      ttlMs,
      'NX',
    );
    return result === 'OK' ? token : null;
  }

  /**
   * Απελευθερώνει το lock **μόνο** αν το token ταιριάζει (Lua script,
   * ατομικά ως προς Redis). Λάθος token → no-op, το lock μένει άθικτο.
   */
  async releaseLock(token: string): Promise<void> {
    await this.redis.eval(RELEASE_LOCK_SCRIPT, 1, WATERMARK_LOCK_KEY, token);
  }

  /** `null` αν δεν έχει οριστεί ποτέ watermark. */
  async getWatermark(): Promise<Date | null> {
    const value = await this.redis.get(WATERMARK_KEY);
    return value === null ? null : new Date(value);
  }

  /** Αποθηκεύει το watermark ως ISO string (χιλιοστά included). */
  async setWatermark(date: Date): Promise<void> {
    await this.redis.set(WATERMARK_KEY, date.toISOString());
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }
}
