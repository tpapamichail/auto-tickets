import { Module } from '@nestjs/common';

import { ConfigModule } from '../config/config.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { MetricsModule } from '../metrics/metrics.module';
import { RuleEngineService } from './rules/rule-engine.service';
import { LlmClassifierService } from './llm/classifier.service';
import { OpenRouterClient } from './llm/openrouter.client';

/**
 * Ταξινόμηση μηνυμάτων: ο ντετερμινιστικός rule engine (T16) και ο
 * classifier του LLM (T20) με τον client του (T18).
 *
 * Ο `OpenRouterClient` δηλώνεται εδώ επειδή ο boot check του (`OnModuleInit`,
 * D10) τρέχει μόνο αν είναι registered provider — αλλιώς θα ανακαλύπταμε ένα
 * μοντέλο χωρίς structured outputs μόνο όταν κάθε email κατέληγε σε review.
 *
 * Το `PersistenceModule` χρειάζεται για το `ThreadTicketMapRepository` (rule
 * #3) και το `ClassificationAuditRepository` (audit του T20).
 */
@Module({
  imports: [ConfigModule, PersistenceModule, MetricsModule],
  providers: [RuleEngineService, OpenRouterClient, LlmClassifierService],
  exports: [RuleEngineService, LlmClassifierService],
})
export class ClassificationModule {}
