import { HealthIndicatorService } from '@nestjs/terminus';
import { Queue } from 'bullmq';

import { TriageJobData } from '../queue/queue.constants';
import { RedisHealthIndicator } from './redis.health';

type PingResult = Record<string, { status: string; message?: string }>;

/**
 * Φτιάχνει ένα ελάχιστο διπλό του BullMQ `Queue` που εκθέτει μόνο το
 * `client` — ό,τι ακριβώς χρειάζεται ο indicator για να κάνει `PING`.
 */
function queueWithPing(ping: () => Promise<string>): Queue<TriageJobData> {
  return {
    client: Promise.resolve({ ping }),
  } as unknown as Queue<TriageJobData>;
}

describe('RedisHealthIndicator', () => {
  let healthIndicatorService: HealthIndicatorService;

  beforeEach(() => {
    healthIndicatorService = new HealthIndicatorService();
  });

  it('γίνεται up όταν το Redis απαντά PONG', async () => {
    const indicator = new RedisHealthIndicator(
      healthIndicatorService,
      queueWithPing(() => Promise.resolve('PONG')),
    );

    const result = (await indicator.pingCheck('redis')) as PingResult;

    expect(result.redis.status).toBe('up');
  });

  it('γίνεται down όταν το ping πετάει σφάλμα και ονομάζει το component', async () => {
    const indicator = new RedisHealthIndicator(
      healthIndicatorService,
      queueWithPing(() => Promise.reject(new Error('ECONNREFUSED'))),
    );

    const result = (await indicator.pingCheck('redis')) as PingResult;

    expect(result.redis.status).toBe('down');
    expect(result.redis.message).toContain('ECONNREFUSED');
  });

  it('γίνεται down όταν η απάντηση δεν είναι PONG', async () => {
    const indicator = new RedisHealthIndicator(
      healthIndicatorService,
      queueWithPing(() => Promise.resolve('LOADING')),
    );

    const result = (await indicator.pingCheck('redis')) as PingResult;

    expect(result.redis.status).toBe('down');
  });

  it('γίνεται down αντί να κρεμάσει όταν το Redis δεν απαντά μέσα στο όριο χρόνου', async () => {
    // Το `maxRetriesPerRequest: null` του BullMQ σημαίνει ότι το ioredis
    // βάζει τις εντολές σε ουρά επ' άπειρον όταν η σύνδεση είναι πεσμένη —
    // χωρίς ρητό timeout το `/health` θα κρεμούσε αντί να απαντήσει 503.
    const indicator = new RedisHealthIndicator(
      healthIndicatorService,
      queueWithPing(() => new Promise<string>(() => {})),
    );

    const result = (await indicator.pingCheck('redis', 25)) as PingResult;

    expect(result.redis.status).toBe('down');
    expect(result.redis.message).toContain('25');
  });
});
