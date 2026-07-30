import { Injectable } from '@nestjs/common';
import {
  DECISION_PATHS,
  PROCESSED_MESSAGE_STATUSES,
  type DecisionPath,
  type ProcessedMessageStatus,
  type StatsView,
} from '@auto-tickets/shared';

import { ProcessedMessageRepository } from '../persistence/repositories/processed-message.repository';

const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * Συμπληρώνει με μηδενικά **όλα** τα κλειδιά του enum και πετά ό,τι δεν του
 * ανήκει. Δύο λόγοι, και οι δύο ίδιοι με τα `values` των ρυθμίσεων:
 *
 * - Κλειδί που λείπει διαβάζεται ως «δεν ξέρω», όχι ως «κανένα» — το UI
 *   χτίζει σταθερές κάρτες πάνω σε σταθερό σχήμα.
 * - Whitelist, όχι αντιγραφή: τιμή που γράφτηκε από παλιότερη έκδοση ή
 *   χειροκίνητα στη βάση δεν γίνεται σιωπηλά μέρος του συμβολαίου.
 */
function zeroFilled<Key extends string>(
  keys: readonly Key[],
  counts: Record<string, number>,
): Record<Key, number> {
  return Object.fromEntries(
    keys.map((key) => [key, counts[key] ?? 0]),
  ) as Record<Key, number>;
}

/**
 * Τα aggregates του `GET /admin/stats` (T42) — read-only, καμία κλήση Zoho.
 *
 * Το μέτρημα γίνεται **στη Mongo** (`$facet` + `$group`, δες
 * `ProcessedMessageRepository.countsSince`): ένα παράθυρο 30 ημερών μπορεί να
 * έχει δεκάδες χιλιάδες εγγραφές και το UI το ζητά κάθε 30 δευτερόλεπτα
 * (T46).
 */
@Injectable()
export class StatsService {
  constructor(private readonly repository: ProcessedMessageRepository) {}

  async generate(hours: number): Promise<StatsView> {
    const from = new Date(Date.now() - hours * ONE_HOUR_MS);
    const counts = await this.repository.countsSince(from);

    return {
      total: counts.total,
      byStatus: zeroFilled<ProcessedMessageStatus>(
        PROCESSED_MESSAGE_STATUSES,
        counts.byStatus,
      ),
      byDecisionPath: zeroFilled<DecisionPath>(
        DECISION_PATHS,
        counts.byDecisionPath,
      ),
      shadow: counts.shadow,
    };
  }
}
