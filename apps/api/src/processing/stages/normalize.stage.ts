import { Injectable, Logger } from '@nestjs/common';

import { normalize } from '../../common/text/normalizer';
import { redact } from '../../common/text/redactor';
import type { RedactionResult } from '../../common/text/redactor';
import { PipelineContext } from '../pipeline.types';

/**
 * `normalize` **και** `redact` σε ένα stage, με ένα πέρασμα πάνω στο κείμενο.
 *
 * Η κρίσιμη γραμμή αυτού του αρχείου είναι ότι κρατά **τρία** κείμενα:
 *
 * - `bodyText` — το πλήρες, κανονικοποιημένο. Πάει στο **Desk**, γιατί ο agent
 *   υποστήριξης πρέπει να δει τα πάντα (και τον κωδικό που έστειλε ο πελάτης).
 *   Τίθεται **πάντα**, ακόμη και σε `blocked`.
 * - `redactedText` — το λογοκριμένο σώμα. Είναι το **μόνο** σώμα που φεύγει
 *   προς το LLM.
 * - `redactedSubject` — το λογοκριμένο θέμα. Το `summary.subject` είναι
 *   αυτούσιο header και **δεν** επιτρέπεται να φτάσει στο μοντέλο: ένα «Re:
 *   κωδικός cPanel: hunter2» στο θέμα θα έφευγε ολόκληρο και θα γραφτόταν στο
 *   `classification_audit`. Το θέμα **δεν** περνά από `normalize()` — είναι μία
 *   γραμμή από header, χωρίς HTML, quotes ή signature, και το truncate του
 *   σώματος δεν το αφορά.
 *
 * Ποτέ το ανάποδο. Το να παραχθούν όλα εδώ, μία φορά, σημαίνει ότι κανένα
 * επόμενο stage δεν χρειάζεται να «θυμηθεί» να λογοκρίνει.
 *
 * **Fail-closed**: αν **οποιοδήποτε** από τα δύο verdicts είναι `blocked`, όλο
 * το μήνυμα θεωρείται blocked — δεν στέλνουμε το μισό. Τότε τα δύο redacted
 * πεδία μένουν `undefined` και τίθεται το `ctx.redactionBlock`, που ο
 * classifier ελέγχει πρώτο.
 *
 * Καμία εξαίρεση δεν πετιέται: κενό κείμενο είναι **έγκυρη** έκβαση και την
 * κρίνει ο classifier (`CONTENT_EMPTY` → `NEEDS_REVIEW`), όχι αυτό το stage.
 */
@Injectable()
export class NormalizeStage {
  private readonly logger = new Logger(NormalizeStage.name);

  /**
   * Οι ρυθμίσεις διαβάζονται **μόνο** από `ctx.settings`, όχι από injected
   * service: η pipeline παίρνει ένα immutable snapshot στην αρχή κάθε job και
   * το κουβαλά το ίδιο το context (D17, T30). Αλλιώς ένα μήνυμα θα μπορούσε
   * να περάσει από δύο διαφορετικές εκδόσεις ρυθμίσεων μέσα στην ίδια
   * επεξεργασία.
   */
  execute(ctx: PipelineContext, rawContent: string): void {
    const normalized = normalize(rawContent, ctx.settings.maxContentChars);
    const body = redact(normalized.text);
    const subject = redact(ctx.summary.subject);

    // Το πλήρες κείμενο πάει στο Desk **πάντα** — αυτό δεν αλλάζει ποτέ.
    ctx.bodyText = normalized.text;
    ctx.redactionHits = body.hits;

    if (body.verdict === 'blocked') {
      ctx.redactionBlock = body.reason;
    } else if (subject.verdict === 'blocked') {
      ctx.redactionBlock = subject.reason;
    } else {
      ctx.redactedText = body.text;
      ctx.redactedSubject = subject.text;
    }

    // Μόνο μεγέθη, πλήθη και τιμές enum — ποτέ το ίδιο το κείμενο ή δείγμα του.
    this.logger.log(
      `[${ctx.zohoMessageId}] normalize: chars=${normalized.text.length} ` +
        `truncated=${normalized.wasTruncated} ` +
        `collapsedLogLines=${normalized.collapsedLogLines} ` +
        `redactions=${body.hits.length} subjectRedactions=${subject.hits.length} ` +
        `verdict=${combinedVerdict(body, subject)} ` +
        `blockReason=${ctx.redactionBlock ?? 'none'}`,
    );
  }
}

/** Η αυστηρότερη από τις δύο εκβάσεις — `blocked` κερδίζει πάντα. */
function combinedVerdict(
  body: RedactionResult,
  subject: RedactionResult,
): RedactionResult['verdict'] {
  if (body.verdict === 'blocked' || subject.verdict === 'blocked') {
    return 'blocked';
  }
  return body.verdict === 'degraded' || subject.verdict === 'degraded'
    ? 'degraded'
    : 'safe';
}
