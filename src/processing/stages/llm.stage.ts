import { Injectable, Logger } from '@nestjs/common';

import { LlmClassifierService } from '../../classification/llm/classifier.service';
import { MetricsService } from '../../metrics/metrics.service';
import { Decision, PipelineContext } from '../pipeline.types';
import {
  DecisionOutcome,
  FALLBACK_REASONS,
  decideFromLlm,
} from './decide.stage';

/**
 * Το `detail` με το οποίο ο classifier (T20) σημειώνει ανοιχτό κύκλωμα.
 * Είναι το **μόνο** σήμα που έχει η pipeline για την κατάσταση του breaker:
 * το instance ζει ιδιωτικά μέσα στον classifier, και το να εκτεθεί θα σήμαινε
 * δημόσιο API για εσωτερική κατάσταση. Ο κωδικός είναι σταθερός και
 * κατοχυρωμένος με test και στις δύο πλευρές.
 */
const CIRCUIT_OPEN_DETAIL = 'circuit_open';

/**
 * Η κλήση στο μοντέλο — καλείται **μόνο** όταν ο rule engine επέστρεψε `null`.
 *
 * Το stage δεν χειρίζεται σφάλματα, γιατί δεν υπάρχουν: ο `classify()`
 * εγγυάται ότι δεν πετά ποτέ και μεταφράζει κάθε αστοχία σε `NEEDS_REVIEW` με
 * κωδικό (T20). Η δουλειά που μένει είναι δύο πράγματα που ο classifier δεν
 * μπορεί να ξέρει: ποιο `decisionPath` αντιστοιχεί στην έκβαση, και τι λέει η
 * έκβαση για την **υγεία** του LLM.
 */
@Injectable()
export class LlmStage {
  private readonly logger = new Logger(LlmStage.name);

  constructor(
    private readonly classifier: LlmClassifierService,
    private readonly metrics: MetricsService,
  ) {}

  async execute(ctx: PipelineContext): Promise<DecisionOutcome> {
    const decision = await this.classifier.classify(ctx);
    const outcome = decideFromLlm(decision);

    this.trackCircuitBreaker(decision);

    this.logger.log(
      `[${ctx.zohoMessageId}] llm → ${decision.kind} path=${outcome.decisionPath}`,
    );

    return outcome;
  }

  /**
   * Το gauge ενημερώνεται **μόνο** όταν η έκβαση λέει κάτι για το κύκλωμα:
   *
   * - ρητό `circuit_open` → ανοιχτό.
   * - πραγματική απάντηση του μοντέλου (ό,τι δεν είναι λόγος fallback,
   *   συμπεριλαμβανομένου του `LOW_CONFIDENCE`) → κλειστό.
   * - τα υπόλοιπα (π.χ. `CONTENT_EMPTY`: δεν έγινε ποτέ κλήση) → **καμία**
   *   αλλαγή. Να γράφαμε `false` εκεί, ένα άδειο email θα «έκλεινε» στο
   *   dashboard ένα κύκλωμα που είναι ακόμη ανοιχτό.
   */
  private trackCircuitBreaker(decision: Decision): void {
    if (decision.kind !== 'NEEDS_REVIEW') {
      this.metrics.setCircuitBreakerOpen(false);
      return;
    }

    if (
      decision.reason === 'LLM_UNAVAILABLE' &&
      decision.detail === CIRCUIT_OPEN_DETAIL
    ) {
      this.metrics.setCircuitBreakerOpen(true);
      return;
    }

    if (!FALLBACK_REASONS.includes(decision.reason)) {
      this.metrics.setCircuitBreakerOpen(false);
    }
  }
}
