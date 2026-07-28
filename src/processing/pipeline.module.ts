import { Module } from '@nestjs/common';

import { ClassificationModule } from '../classification/classification.module';
import { ConfigModule } from '../config/config.module';
import { MetricsModule } from '../metrics/metrics.module';
import { PersistenceModule } from '../persistence/persistence.module';
import { ZohoModule } from '../zoho/zoho.module';
import { ProcessingModule } from './processing.module';
import { ActStage } from './stages/act.stage';
import { FetchContentStage } from './stages/fetch-content.stage';
import { FinalizeStage } from './stages/finalize.stage';
import { LlmStage } from './stages/llm.stage';
import { NormalizeStage } from './stages/normalize.stage';
import { RuleStage } from './stages/rule.stage';
import { TriagePipeline } from './triage.pipeline';

/**
 * Η pipeline του triage: τα stages και η σύνδεσή τους με τον worker (T22).
 *
 * **Γιατί ξεχωριστό module από το `ProcessingModule`** (το οποίο το
 * `ARCHITECTURE.md` περιγράφει ως ένα): τα stages χρειάζονται Mongo, Zoho και
 * LLM. Αν δηλώνονταν στο `ProcessingModule`, ο BullMQ worker —που δεν
 * χρειάζεται τίποτα από αυτά— δεν θα μπορούσε να σηκωθεί χωρίς ολόκληρη την
 * υποδομή, και τα integration tests του (T15) και του graceful shutdown (T24)
 * θα απαιτούσαν Mongo και δίκτυο για να ελέγξουν ένα `Worker.close()`. Ο
 * διαχωρισμός κρατά τη μεταφορά (worker) ανεξάρτητη από την επιχειρησιακή
 * λογική (stages), με μία μόνο κατεύθυνση εξάρτησης: pipeline → worker.
 *
 * Το `ActStage` δηλώνεται **εδώ** και όχι στο `ZohoModule`: είναι stage της
 * pipeline (T21), απλώς μιλά σε δύο Zoho clients.
 */
@Module({
  imports: [
    ConfigModule,
    PersistenceModule,
    ZohoModule,
    ClassificationModule,
    MetricsModule,
    ProcessingModule,
  ],
  providers: [
    FetchContentStage,
    NormalizeStage,
    RuleStage,
    LlmStage,
    ActStage,
    FinalizeStage,
    TriagePipeline,
  ],
  exports: [ProcessingModule, ActStage],
})
export class PipelineModule {}
