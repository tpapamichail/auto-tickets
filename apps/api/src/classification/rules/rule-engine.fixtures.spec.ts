import { Test } from '@nestjs/testing';

import {
  EmailFixture,
  FIXTURE_CONFIG,
  FIXTURE_MAX_CONTENT_CHARS,
  emailFixtures,
  fixtureBody,
} from '../../../test/fixtures/emails';
import { normalize } from '../../common/text/normalizer';
import { redact } from '../../common/text/redactor';
import type { RedactionResult } from '../../common/text/redactor';
import type { SettingsSnapshot } from '../../config/settings.types';
import { ThreadTicketMapRepository } from '../../persistence/repositories/thread-ticket-map.repository';
import { ThreadTicketMap } from '../../persistence/schemas/thread-ticket-map.schema';
import type { RuleEngineSettings } from './rule-engine.service';
import { PipelineContext } from '../../processing/pipeline.types';
import { parseHeaderBlock } from './auto-submitted.rule';
import { RuleEngineService, RuleOutcome } from './rule-engine.service';

/**
 * Table-driven έλεγχος ολόκληρου του corpus (T17): για κάθε fixture τρέχει η
 * αλυσίδα `normalize → redact → rules` όπως θα την έτρεχε η pipeline, και
 * ελέγχονται και τα δύο επίπεδα — η απόφαση του rule engine **και** το
 * αποτέλεσμα των text stages.
 *
 * Καμία εξάρτηση από Mongo/Redis/env: το `thread_ticket_map` και το
 * `AppConfigService` είναι stubs.
 */

interface FixtureRun {
  readonly outcome: RuleOutcome | null;
  readonly normalizedText: string;
  readonly wasTruncated: boolean;
  /** `null` όταν ο redactor έκρινε fail-closed — κανένα fixture δεν το κάνει. */
  readonly redactedText: string | null;
  readonly verdict: RedactionResult['verdict'];
  readonly hitTypes: string[];
}

async function runFixture(fixture: EmailFixture): Promise<FixtureRun> {
  const findByThreadId = jest.fn<Promise<ThreadTicketMap | null>, [string]>();
  findByThreadId.mockResolvedValue(
    fixture.threadTicketId === undefined
      ? null
      : {
          zohoThreadId: fixture.threadId ?? 'thread-1',
          deskTicketId: fixture.threadTicketId,
          contactId: null,
        },
  );

  const settings: RuleEngineSettings = {
    blockedDomains: [
      ...(fixture.config?.blockedDomains ?? FIXTURE_CONFIG.blockedDomains),
    ],
    dropSenders: [
      ...(fixture.config?.dropSenders ?? FIXTURE_CONFIG.dropSenders),
    ],
  };

  const moduleRef = await Test.createTestingModule({
    providers: [
      RuleEngineService,
      { provide: ThreadTicketMapRepository, useValue: { findByThreadId } },
    ],
  }).compile();

  const service = moduleRef.get(RuleEngineService);

  const normalized = normalize(fixtureBody(fixture), FIXTURE_MAX_CONTENT_CHARS);
  const redacted = redact(normalized.text);

  const ctx: PipelineContext = {
    zohoMessageId: fixture.file,
    summary: {
      messageId: fixture.file,
      folderId: 'folder-inbox',
      fromAddress: fixture.from,
      subject: fixture.subject,
      receivedTime: new Date('2026-07-27T10:00:00.000Z'),
    },
    threadId: fixture.threadId ?? 'thread-1',
    rawHeaders: parseHeaderBlock(fixture.headers),
    bodyText: normalized.text,
    redactedText: redacted.text ?? undefined,
    redactedSubject: redact(fixture.subject).text ?? undefined,
    redactionHits: redacted.hits,
    // Ο rule engine δεν διαβάζει ποτέ το `ctx.settings` — τα `blockedDomains`
    // / `dropSenders` του περνάνε ως ξεχωριστή δεύτερη παράμετρος στο
    // `evaluate()`. Το `settings` του context υπάρχει μόνο επειδή το T30 το
    // έκανε υποχρεωτικό πεδίο· ο ίδιος πίνακας του `RuleEngineSettings` αρκεί
    // ως στενό cast.
    settings: settings as unknown as SettingsSnapshot,
  };

  return {
    outcome: await service.evaluate(ctx, settings),
    normalizedText: normalized.text,
    wasTruncated: normalized.wasTruncated,
    redactedText: redacted.text,
    verdict: redacted.verdict,
    hitTypes: redacted.hits.map((hit) => hit.type),
  };
}

describe('corpus από emails — normalize → redact → rules', () => {
  it('περιέχει τουλάχιστον 15 fixtures', () => {
    expect(emailFixtures.length).toBeGreaterThanOrEqual(15);
  });

  it('κάθε fixture έχει μοναδικό όνομα', () => {
    const names = emailFixtures.map((fixture) => fixture.name);

    expect(new Set(names).size).toBe(names.length);
  });

  it('κανένα fixture δεν περιέχει διεύθυνση εκτός των example domains', () => {
    const offenders = emailFixtures.filter(
      (fixture) => !/@[\w.-]*(example\.com|\.example)$/i.test(fixture.from),
    );

    expect(offenders.map((fixture) => fixture.name)).toEqual([]);
  });

  describe.each(emailFixtures.map((fixture) => [fixture.name, fixture]))(
    '%s',
    (_name, fixture: EmailFixture) => {
      let run: FixtureRun;

      beforeAll(async () => {
        run = await runFixture(fixture);
      });

      it('παράγει την αναμενόμενη απόφαση του rule engine', () => {
        expect(run.outcome).toEqual(fixture.expected.outcome);
      });

      it('παράγει το αναμενόμενο κανονικοποιημένο κείμενο', () => {
        const expectation = fixture.expected.normalized;
        if (expectation === undefined) {
          return;
        }

        if (expectation.text !== undefined) {
          expect(run.normalizedText).toBe(expectation.text);
        }
        for (const needle of expectation.contains ?? []) {
          expect(run.normalizedText).toContain(needle);
        }
        for (const needle of expectation.notContains ?? []) {
          expect(run.normalizedText).not.toContain(needle);
        }
        if (expectation.wasTruncated !== undefined) {
          expect(run.wasTruncated).toBe(expectation.wasTruncated);
        }
      });

      it('παράγει τα αναμενόμενα redaction hits', () => {
        const expectation = fixture.expected.redaction;
        if (expectation === undefined) {
          return;
        }

        // Κανένα fixture του corpus δεν είναι fail-closed: αν κάποιο γίνει,
        // πρέπει να φαίνεται εδώ και όχι ως άσχετο σφάλμα τύπου.
        expect(run.verdict).not.toBe('blocked');
        expect(run.redactedText).not.toBeNull();
        expect(run.hitTypes).toEqual([...expectation.hitTypes]);
        for (const needle of expectation.textNotContains ?? []) {
          expect(run.redactedText).not.toContain(needle);
        }
        for (const needle of expectation.textContains ?? []) {
          expect(run.redactedText).toContain(needle);
        }
      });
    },
  );
});
