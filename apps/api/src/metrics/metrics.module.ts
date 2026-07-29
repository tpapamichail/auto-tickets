import { Module } from '@nestjs/common';

import { BearerGuard } from '../admin/bearer.guard';
import { ConfigModule } from '../config/config.module';
import { QueueModule } from '../queue/queue.module';
import { MetricsAuthGuard } from './metrics-auth.guard';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';

/**
 * Prometheus metrics (T24).
 *
 * Το `MetricsService` εξάγεται ώστε classifier, worker και poller να γράφουν
 * στο **ίδιο** instance — το registry ζει μέσα στο service, οπότε δεύτερο
 * instance θα σήμαινε δεύτερο σύνολο μετρικών που δεν φτάνει ποτέ στο scrape.
 *
 * Το `QueueModule` εισάγεται για το `TriageQueueMetrics.getQueueDepth()`.
 * Ο `BearerGuard` δηλώνεται εδώ ως provider (δεν εξάγεται από το
 * `AdminModule`)· είναι stateless και διαβάζει το ίδιο `ADMIN_BEARER_TOKEN`
 * από το config, άρα το δεύτερο instance δεν αλλάζει συμπεριφορά.
 */
@Module({
  imports: [ConfigModule, QueueModule],
  controllers: [MetricsController],
  providers: [MetricsService, MetricsAuthGuard, BearerGuard],
  exports: [MetricsService],
})
export class MetricsModule {}
