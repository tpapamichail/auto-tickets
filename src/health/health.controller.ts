import { Controller, Get } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckResult,
  HealthCheckService,
  MongooseHealthIndicator,
} from '@nestjs/terminus';

import { RedisHealthIndicator } from './redis.health';
import { TriageWorkerHealthIndicator } from './worker.health';

/** Όριο για το `PING` της Mongo — ίδια λογική με το Redis. */
const MONGO_PING_TIMEOUT_MS = 1_500;

/**
 * Health endpoints.
 *
 * - `GET /health` — **liveness**: απαντούν οι εξαρτήσεις αποθήκευσης;
 * - `GET /health/ready` — **readiness**: τα παραπάνω **και** ένας ζωντανός
 *   worker, δηλαδή «μπορεί αυτό το instance να δουλέψει μηνύματα;».
 *
 * Σε κάθε αποτυχία το Terminus απαντά 503 με σώμα που περιέχει `error.<key>`
 * — το `key` **ονομάζει** το component που έπεσε (`mongodb`, `redis`,
 * `triage_worker`), όπως απαιτεί το acceptance του T24.
 */
@Controller('health')
export class HealthController {
  constructor(
    private readonly healthCheckService: HealthCheckService,
    private readonly mongooseHealthIndicator: MongooseHealthIndicator,
    private readonly redisHealthIndicator: RedisHealthIndicator,
    private readonly triageWorkerHealthIndicator: TriageWorkerHealthIndicator,
  ) {}

  @Get()
  @HealthCheck()
  check(): Promise<HealthCheckResult> {
    return this.healthCheckService.check([
      () =>
        this.mongooseHealthIndicator.pingCheck('mongodb', {
          timeout: MONGO_PING_TIMEOUT_MS,
        }),
      () => this.redisHealthIndicator.pingCheck('redis'),
    ]);
  }

  @Get('ready')
  @HealthCheck()
  ready(): Promise<HealthCheckResult> {
    return this.healthCheckService.check([
      () =>
        this.mongooseHealthIndicator.pingCheck('mongodb', {
          timeout: MONGO_PING_TIMEOUT_MS,
        }),
      () => this.redisHealthIndicator.pingCheck('redis'),
      () => this.triageWorkerHealthIndicator.isRunning('triage_worker'),
    ]);
  }
}
