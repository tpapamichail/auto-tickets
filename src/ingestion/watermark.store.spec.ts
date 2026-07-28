import { randomUUID } from 'node:crypto';
import { Test, TestingModule } from '@nestjs/testing';
import Redis from 'ioredis';
import { ConfigModule } from '../config/config.module';
import { AppConfigService } from '../config/app-config.service';
import { createTriageRedisConnection } from '../queue/queue.module';
import {
  WATERMARK_KEY,
  WATERMARK_LOCK_KEY,
  WatermarkStore,
} from './watermark.store';

describe('WatermarkStore (integration — πραγματικό Redis)', () => {
  let moduleRef: TestingModule;
  let store: WatermarkStore;
  // Ξεχωριστό, «admin» connection μόνο για setup/cleanup των tests — δεν
  // περνά ποτέ από τη λογική του store.
  let adminConnection: Redis;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule],
      providers: [WatermarkStore],
    }).compile();

    store = moduleRef.get(WatermarkStore);
    adminConnection = createTriageRedisConnection(
      moduleRef.get(AppConfigService),
    );
  }, 30_000);

  afterEach(async () => {
    await adminConnection.del(WATERMARK_LOCK_KEY, WATERMARK_KEY);
  });

  afterAll(async () => {
    await adminConnection.quit();
    // Κλείνει το module → WatermarkStore.onModuleDestroy() → redis.quit().
    await moduleRef.close();
  }, 30_000);

  describe('acquireLock / releaseLock', () => {
    it('δεύτερο acquireLock πριν το release επιστρέφει null', async () => {
      const first = await store.acquireLock(5_000);
      expect(first).not.toBeNull();

      const second = await store.acquireLock(5_000);
      expect(second).toBeNull();

      await store.releaseLock(first as string);
    });

    it('releaseLock με λάθος token δεν σβήνει το lock — ο νόμιμος κάτοχος μπορεί ακόμη να το απελευθερώσει', async () => {
      const token = await store.acquireLock(5_000);
      expect(token).not.toBeNull();

      await store.releaseLock(`wrong-${randomUUID()}`);

      // Το lock πρέπει να υπάρχει ΑΚΟΜΑ — απόδειξη: ένα νέο acquireLock
      // αποτυγχάνει, όχι απλά ότι το releaseLock δεν πέταξε σφάλμα.
      const stillLocked = await adminConnection.get(WATERMARK_LOCK_KEY);
      expect(stillLocked).toBe(token);
      const attemptWhileHeld = await store.acquireLock(5_000);
      expect(attemptWhileHeld).toBeNull();

      // Ο νόμιμος κάτοχος (σωστό token) το απελευθερώνει κανονικά.
      await store.releaseLock(token as string);
      const afterRelease = await adminConnection.get(WATERMARK_LOCK_KEY);
      expect(afterRelease).toBeNull();
    });

    it('μετά τη λήξη του TTL το lock ξανα-αποκτάται', async () => {
      const token = await store.acquireLock(150);
      expect(token).not.toBeNull();

      await new Promise((resolve) => setTimeout(resolve, 300));

      const second = await store.acquireLock(5_000);
      expect(second).not.toBeNull();
      expect(second).not.toBe(token);

      await store.releaseLock(second as string);
    });

    it('παράγει κρυπτογραφικά τυχαία tokens σε μορφή UUID, όχι Math.random()', async () => {
      const token1 = await store.acquireLock(1_000);
      await store.releaseLock(token1 as string);
      const token2 = await store.acquireLock(1_000);
      await store.releaseLock(token2 as string);

      expect(token1).not.toBe(token2);
      expect(token1).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
    });
  });

  describe('getWatermark / setWatermark', () => {
    it('επιστρέφει null όταν δεν έχει οριστεί ακόμα watermark', async () => {
      const result = await store.getWatermark();
      expect(result).toBeNull();
    });

    it('κάνει round-trip το watermark (Date → Redis → Date) χωρίς απώλεια ακρίβειας', async () => {
      const original = new Date('2026-07-27T12:34:56.789Z');
      await store.setWatermark(original);

      const roundTripped = await store.getWatermark();

      expect(roundTripped).not.toBeNull();
      expect((roundTripped as Date).getTime()).toBe(original.getTime());
    });
  });
});
