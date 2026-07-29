import { Test } from '@nestjs/testing';

import type { SettingsSnapshot } from '../../config/settings.types';
import { ThreadTicketMapRepository } from '../../persistence/repositories/thread-ticket-map.repository';
import { ThreadTicketMap } from '../../persistence/schemas/thread-ticket-map.schema';
import {
  Decision,
  MailMessageSummary,
  PipelineContext,
} from '../../processing/pipeline.types';
import { parseHeaderBlock } from './auto-submitted.rule';
import { RuleEngineService, RuleOutcome } from './rule-engine.service';

describe('parseHeaderBlock', () => {
  it('παρσάρει headers με κλειδιά σε πεζά', () => {
    expect(parseHeaderBlock('Subject: Γεια\r\nX-Autoreply: yes\r\n')).toEqual({
      subject: 'Γεια',
      'x-autoreply': 'yes',
    });
  });

  it('σταματά στην πρώτη κενή γραμμή και δεν διαβάζει το σώμα', () => {
    const raw = ['Subject: Γεια', '', 'Precedence: bulk', 'κείμενο'].join(
      '\r\n',
    );

    expect(parseHeaderBlock(raw)).toEqual({ subject: 'Γεια' });
  });

  it('ενώνει folded header που συνεχίζει με tab', () => {
    expect(parseHeaderBlock('Precedence:\r\n\tbulk\r\n\r\nσώμα')).toEqual({
      precedence: 'bulk',
    });
  });

  it('ενώνει folded header που συνεχίζει με κενό', () => {
    expect(parseHeaderBlock('Subject: πρώτο\n μέρος\n\nσώμα')).toEqual({
      subject: 'πρώτο μέρος',
    });
  });

  it('κρατά την πρώτη εμφάνιση όταν το header επαναλαμβάνεται', () => {
    expect(parseHeaderBlock('Received: a\nReceived: b\n')).toEqual({
      received: 'a',
    });
  });

  it('επιστρέφει κενό αντικείμενο όταν το μήνυμα ξεκινά με κενή γραμμή', () => {
    expect(parseHeaderBlock('\r\nSubject: δεν είναι header')).toEqual({});
  });

  it('επιστρέφει κενό αντικείμενο για κενό input', () => {
    expect(parseHeaderBlock('')).toEqual({});
  });

  it('αγνοεί γραμμές χωρίς άνω-κάτω τελεία', () => {
    expect(parseHeaderBlock('σκουπίδι\nSubject: Γεια\n')).toEqual({
      subject: 'Γεια',
    });
  });
});

describe('RuleEngineService', () => {
  let service: RuleEngineService;
  let findByThreadId: jest.Mock<Promise<ThreadTicketMap | null>, [string]>;
  let settings: { blockedDomains: string[]; dropSenders: string[] };

  const summary = (
    overrides: Partial<MailMessageSummary> = {},
  ): MailMessageSummary => ({
    messageId: 'msg-1',
    folderId: 'folder-1',
    fromAddress: 'buyer@example.com',
    subject: 'Ενδιαφέρομαι για φιλοξενία',
    receivedTime: new Date('2026-07-27T10:00:00.000Z'),
    ...overrides,
  });

  const context = (
    overrides: Partial<PipelineContext> = {},
  ): PipelineContext => ({
    zohoMessageId: 'msg-1',
    summary: summary(),
    // Το βάζει το fetch-content stage από τα headers, όχι το Zoho.
    threadId: 'thread-1',
    rawHeaders: {},
    // Ο engine εδώ παίρνει τα `blockedDomains`/`dropSenders` ως ρητή
    // δεύτερη παράμετρος στο `evaluate()` (ίδιο με το `settings` local
    // παρακάτω) — το `ctx.settings` δεν διαβάζεται από το `RuleEngineService`
    // ποτέ, υπάρχει μόνο επειδή το T30 το έκανε υποχρεωτικό πεδίο.
    settings: settings as unknown as SettingsSnapshot,
    ...overrides,
  });

  const mapping = (deskTicketId: string): ThreadTicketMap => ({
    zohoThreadId: 'thread-1',
    deskTicketId,
    contactId: null,
  });

  beforeEach(async () => {
    findByThreadId = jest.fn<Promise<ThreadTicketMap | null>, [string]>();
    findByThreadId.mockResolvedValue(null);
    settings = {
      blockedDomains: ['mailchimp.com', 'sendgrid.net'],
      dropSenders: ['noreply@', 'no-reply@', 'mailer-daemon@'],
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        RuleEngineService,
        { provide: ThreadTicketMapRepository, useValue: { findByThreadId } },
      ],
    }).compile();

    // Οι λίστες φτάνουν ως ρητή δεύτερη παράμετρος στο `evaluate()` (D17 —
    // ένα snapshot ανά job) — κάθε test περνά το τοπικό `settings` μαζί με
    // το context, ίδια υπογραφή με αυτή που καλεί το πραγματικό `RuleStage`.
    service = moduleRef.get(RuleEngineService);
  });

  describe('κανόνας #1 — αυτόματα μηνύματα', () => {
    it('κάνει SKIP όταν το Auto-Submitted έχει τιμή διαφορετική του no', async () => {
      const outcome = await service.evaluate(
        context({ rawHeaders: { 'auto-submitted': 'auto-replied' } }),
        settings,
      );

      expect(outcome).toEqual({
        kind: 'SKIP',
        reason: 'AUTO_SUBMITTED',
        detail: 'auto-submitted',
      });
    });

    it('αγνοεί τις παραμέτρους μετά το ερωτηματικό στο Auto-Submitted', async () => {
      const outcome = await service.evaluate(
        context({
          rawHeaders: { 'auto-submitted': 'auto-generated; owner-token=abc' },
        }),
        settings,
      );

      expect(outcome?.kind).toBe('SKIP');
    });

    it('ΔΕΝ κάνει SKIP όταν το Auto-Submitted είναι no', async () => {
      const outcome = await service.evaluate(
        context({ rawHeaders: { 'auto-submitted': 'No' } }),
        settings,
      );

      expect(outcome).toBeNull();
    });

    it('ΔΕΝ κάνει SKIP όταν το Auto-Submitted απουσιάζει — η απουσία δεν είναι «≠ no»', async () => {
      const outcome = await service.evaluate(
        context({ rawHeaders: { subject: 'Γεια' } }),
        settings,
      );

      expect(outcome).toBeNull();
    });

    it.each(['bulk', 'list', 'junk', 'BULK'])(
      'κάνει SKIP όταν το Precedence είναι %s',
      async (value) => {
        const outcome = await service.evaluate(
          context({ rawHeaders: { precedence: value } }),
          settings,
        );

        expect(outcome).toEqual({
          kind: 'SKIP',
          reason: 'AUTO_SUBMITTED',
          detail: 'precedence',
        });
      },
    );

    it('ΔΕΝ κάνει SKIP όταν το Precedence είναι normal', async () => {
      const outcome = await service.evaluate(
        context({ rawHeaders: { precedence: 'normal' } }),
        settings,
      );

      expect(outcome).toBeNull();
    });

    it.each(['x-autoreply', 'x-autorespond', 'list-id'])(
      'κάνει SKIP όταν υπάρχει το header %s',
      async (header) => {
        const outcome = await service.evaluate(
          context({ rawHeaders: { [header]: 'yes' } }),
          settings,
        );

        expect(outcome).toEqual({
          kind: 'SKIP',
          reason: 'AUTO_SUBMITTED',
          detail: header,
        });
      },
    );

    it('πιάνει folded Precedence όταν τα headers παρσαριστούν από το raw RFC822', async () => {
      const raw = 'From: a@b.com\r\nPrecedence:\r\n\tbulk\r\n\r\nσώμα';

      const outcome = await service.evaluate(
        context({ rawHeaders: parseHeaderBlock(raw) }),
        settings,
      );

      expect(outcome).toEqual({
        kind: 'SKIP',
        reason: 'AUTO_SUBMITTED',
        detail: 'precedence',
      });
    });

    it('ΔΕΝ κάνει SKIP όταν τα rawHeaders είναι κενά', async () => {
      const outcome = await service.evaluate(
        context({ rawHeaders: {} }),
        settings,
      );

      expect(outcome).toBeNull();
    });
  });

  describe('κανόνας #2 — DROP_SENDERS', () => {
    it('κάνει SKIP όταν ο αποστολέας ταιριάζει με prefix της λίστας', async () => {
      const outcome = await service.evaluate(
        context({ summary: summary({ fromAddress: 'noreply@shop.example' }) }),
        settings,
      );

      expect(outcome).toEqual({
        kind: 'SKIP',
        reason: 'DROP_SENDER',
        detail: 'noreply@',
      });
    });

    it('αγνοεί πεζά/κεφαλαία στον αποστολέα', async () => {
      const outcome = await service.evaluate(
        context({
          summary: summary({ fromAddress: 'Mailer-Daemon@Shop.Example' }),
        }),
        settings,
      );

      expect(outcome?.kind).toBe('SKIP');
    });

    it('ΔΕΝ κάνει SKIP για noreply-team@ — το @ του pattern κλείνει το local part', async () => {
      const outcome = await service.evaluate(
        context({
          summary: summary({ fromAddress: 'noreply-team@shop.example' }),
        }),
        settings,
      );

      expect(outcome).toBeNull();
    });

    it('ταιριάζει ως prefix του local part όταν το pattern δεν έχει @', async () => {
      settings.dropSenders = ['bounce'];

      const outcome = await service.evaluate(
        context({
          summary: summary({ fromAddress: 'bounces+123@shop.example' }),
        }),
        settings,
      );

      expect(outcome).toEqual({
        kind: 'SKIP',
        reason: 'DROP_SENDER',
        detail: 'bounce',
      });
    });

    it('ΔΕΝ κάνει SKIP κανέναν αποστολέα όταν η λίστα είναι κενή', async () => {
      settings.dropSenders = [];

      const outcome = await service.evaluate(
        context({ summary: summary({ fromAddress: 'noreply@shop.example' }) }),
        settings,
      );

      expect(outcome).toBeNull();
    });
  });

  describe('κανόνας #3 — thread που ήδη έχει ticket', () => {
    it('επιστρέφει APPEND_TO_TICKET με το ticket id του thread', async () => {
      findByThreadId.mockResolvedValue(mapping('ticket-42'));

      const outcome = await service.evaluate(context(), settings);

      expect(findByThreadId).toHaveBeenCalledWith('thread-1');
      expect(outcome).toEqual({
        kind: 'APPEND_TO_TICKET',
        deskTicketId: 'ticket-42',
      });
    });

    it('συνεχίζει όταν το thread δεν έχει αντιστοίχιση', async () => {
      findByThreadId.mockResolvedValue(null);

      expect(await service.evaluate(context(), settings)).toBeNull();
    });
  });

  describe('κανόνας #4 — BLOCKED_DOMAINS', () => {
    it('κάνει SKIP για subdomain μπλοκαρισμένου domain', async () => {
      const outcome = await service.evaluate(
        context({
          summary: summary({ fromAddress: 'news@bounce.mailchimp.com' }),
        }),
        settings,
      );

      expect(outcome).toEqual({
        kind: 'SKIP',
        reason: 'BLOCKED_DOMAIN',
        detail: 'mailchimp.com',
      });
    });

    it('ΔΕΝ μπλοκάρει το notmailchimp.com', async () => {
      const outcome = await service.evaluate(
        context({
          summary: summary({ fromAddress: 'sales@notmailchimp.com' }),
        }),
        settings,
      );

      expect(outcome).toBeNull();
    });

    it('ΔΕΝ μπλοκάρει κανένα μήνυμα όταν τα BLOCKED_DOMAINS είναι κενά', async () => {
      settings.blockedDomains = [];

      const outcome = await service.evaluate(
        context({
          summary: summary({ fromAddress: 'news@bounce.mailchimp.com' }),
        }),
        settings,
      );

      expect(outcome).toBeNull();
    });
  });

  describe('σειρά εκτέλεσης — πρώτο match κερδίζει', () => {
    it('όταν ταιριάζουν #1 και #3 κερδίζει το #1 και το thread δεν αναζητείται καν', async () => {
      findByThreadId.mockResolvedValue(mapping('ticket-42'));

      const outcome = await service.evaluate(
        context({ rawHeaders: { precedence: 'bulk' } }),
        settings,
      );

      expect(outcome).toEqual({
        kind: 'SKIP',
        reason: 'AUTO_SUBMITTED',
        detail: 'precedence',
      });
      expect(findByThreadId).not.toHaveBeenCalled();
    });

    it('όταν ταιριάζουν #2 και #3 κερδίζει το #2', async () => {
      findByThreadId.mockResolvedValue(mapping('ticket-42'));

      const outcome = await service.evaluate(
        context({ summary: summary({ fromAddress: 'noreply@shop.example' }) }),
        settings,
      );

      expect(outcome?.kind).toBe('SKIP');
      expect(findByThreadId).not.toHaveBeenCalled();
    });

    it('όταν ταιριάζουν #3 και #4 κερδίζει το #3 — η συνέχεια θρεντ δεν χάνεται', async () => {
      findByThreadId.mockResolvedValue(mapping('ticket-7'));

      const outcome = await service.evaluate(
        context({
          summary: summary({ fromAddress: 'news@bounce.mailchimp.com' }),
        }),
        settings,
      );

      expect(outcome).toEqual({
        kind: 'APPEND_TO_TICKET',
        deskTicketId: 'ticket-7',
      });
    });
  });

  describe('πτώση στο LLM', () => {
    it('επιστρέφει null για κανονικό μήνυμα πελάτη', async () => {
      expect(await service.evaluate(context(), settings)).toBeNull();
    });

    it('επιστρέφει null όταν το getOriginalMessage απέτυχε (χωρίς rawHeaders) — ποτέ SKIP από άγνοια', async () => {
      const outcome = await service.evaluate(
        context({ rawHeaders: undefined }),
        settings,
      );

      expect(outcome).toBeNull();
    });

    it('εφαρμόζει κανονικά τους υπόλοιπους κανόνες όταν λείπουν τα headers', async () => {
      findByThreadId.mockResolvedValue(mapping('ticket-9'));

      const outcome = await service.evaluate(
        context({ rawHeaders: undefined }),
        settings,
      );

      expect(outcome).toEqual({
        kind: 'APPEND_TO_TICKET',
        deskTicketId: 'ticket-9',
      });
    });
  });

  it('το RuleOutcome είναι υποσύνολο του Decision και δεν περιέχει CREATE_TICKET', async () => {
    const outcome = await service.evaluate(
      context({ rawHeaders: { 'x-autoreply': 'yes' } }),
      settings,
    );

    // Compile-time: κάθε RuleOutcome είναι έγκυρο Decision…
    const decision: Decision | null = outcome;
    // …και το CREATE_TICKET δεν υπάρχει καν ως επιλογή (D5). Αν κάποτε μπει
    // στον τύπο, αυτή η ανάθεση σταματά το build — όχι το review.
    type CreateTicketExcluded = [
      Extract<RuleOutcome, { kind: 'CREATE_TICKET' }>,
    ] extends [never]
      ? true
      : false;
    const createTicketExcluded: CreateTicketExcluded = true;

    expect(decision).not.toBeNull();
    expect(createTicketExcluded).toBe(true);
  });
});
