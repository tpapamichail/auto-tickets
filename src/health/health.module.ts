import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';

import { ConfigModule } from '../config/config.module';
import { ProcessingModule } from '../processing/processing.module';
import { QueueModule } from '../queue/queue.module';
import { HealthController } from './health.controller';
import { RedisHealthIndicator } from './redis.health';
import { TriageWorkerHealthIndicator } from './worker.health';

/**
 * Health checks (T24).
 *
 * Οι τρεις εξαρτήσεις δεν είναι αυθαίρετες — είναι ακριβώς ό,τι ελέγχουν τα
 * endpoints:
 * - `TerminusModule` → `HealthCheckService` + `MongooseHealthIndicator`
 *   (η ίδια η σύνδεση Mongo έρχεται από το `MongooseModule.forRootAsync` του
 *   `AppModule`· το `MongooseCoreModule` είναι global).
 * - `QueueModule` → το BullMQ `Queue`, πάνω στο connection του οποίου γίνεται
 *   το `PING` στο Redis.
 * - `ProcessingModule` → ο `TriageProcessor`, για να απαντηθεί το «τρέχει ο
 *   worker;» του `/health/ready`.
 */
@Module({
  imports: [TerminusModule, ConfigModule, QueueModule, ProcessingModule],
  controllers: [HealthController],
  providers: [RedisHealthIndicator, TriageWorkerHealthIndicator],
})
export class HealthModule {}
