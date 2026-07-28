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
 * Ο `OpenRouterClient` **εξάγεται** από το T29 και μετά: ο έλεγχος του D10
 * (υποστηρίζει το μοντέλο structured outputs;) δεν τρέχει πια στο boot του
 * client αλλά τον καλεί ο `ReadinessService` του `config/` — και, στο T31, το
 * validation πριν την αποθήκευση. Ένας έλεγχος, τρεις καταναλωτές (D18).
 *
 * Το `PersistenceModule` χρειάζεται για το `ThreadTicketMapRepository` (rule
 * #3) και το `ClassificationAuditRepository` (audit του T20).
 */
@Module({
  imports: [ConfigModule, PersistenceModule, MetricsModule],
  providers: [RuleEngineService, OpenRouterClient, LlmClassifierService],
  exports: [RuleEngineService, LlmClassifierService, OpenRouterClient],
})
export class ClassificationModule {}
