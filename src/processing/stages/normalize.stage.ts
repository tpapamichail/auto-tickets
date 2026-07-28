import { Injectable, Logger } from '@nestjs/common';

import { normalize } from '../../common/text/normalizer';
import { redact } from '../../common/text/redactor';
import type { SettingsSnapshot } from '../../config/settings.types';
import { PipelineContext } from '../pipeline.types';

/** Το υποσύνολο των ρυθμίσεων που χρειάζεται το stage — τίποτα άλλο. */
export type NormalizeStageSettings = Pick<SettingsSnapshot, 'maxContentChars'>;

/**
 * `normalize` **και** `redact` σε ένα stage, με ένα πέρασμα πάνω στο κείμενο.
 *
 * Η κρίσιμη γραμμή αυτού του αρχείου είναι ότι κρατά **δύο** κείμενα:
 *
 * - `bodyText` — το πλήρες, κανονικοποιημένο. Πάει στο **Desk**, γιατί ο agent
 *   υποστήριξης πρέπει να δει τα πάντα (και τον κωδικό που έστειλε ο πελάτης).
 * - `redactedText` — το λογοκριμένο. Είναι το **μόνο** που φεύγει προς το LLM.
 *
 * Ποτέ το ανάποδο. Το να παραχθούν και τα δύο εδώ, μία φορά, σημαίνει ότι
 * κανένα επόμενο stage δεν χρειάζεται να «θυμηθεί» να λογοκρίνει.
 *
 * Καμία εξαίρεση δεν πετιέται: κενό κείμενο είναι **έγκυρη** έκβαση και την
 * κρίνει ο classifier (`CONTENT_EMPTY` → `NEEDS_REVIEW`), όχι αυτό το stage.
 */
@Injectable()
export class NormalizeStage {
  private readonly logger = new Logger(NormalizeStage.name);

  /**
   * Οι ρυθμίσεις έρχονται ως **παράμετρος**, όχι από injected service: η
   * pipeline παίρνει ένα immutable snapshot στην αρχή κάθε job και το περνά
   * σε όλα τα stages (D17). Αλλιώς ένα μήνυμα θα μπορούσε να περάσει από δύο
   * διαφορετικές εκδόσεις ρυθμίσεων μέσα στην ίδια επεξεργασία.
   */
  execute(
    ctx: PipelineContext,
    rawContent: string,
    settings: NormalizeStageSettings,
  ): void {
    const normalized = normalize(rawContent, settings.maxContentChars);
    const redacted = redact(normalized.text);

    ctx.bodyText = normalized.text;
    ctx.redactedText = redacted.text;
    ctx.redactionHits = redacted.hits;

    // Μόνο μεγέθη και πλήθη — ποτέ το ίδιο το κείμενο ή δείγμα του.
    this.logger.log(
      `[${ctx.zohoMessageId}] normalize: chars=${normalized.text.length} ` +
        `truncated=${normalized.wasTruncated} redactions=${redacted.hits.length}`,
    );
  }
}
