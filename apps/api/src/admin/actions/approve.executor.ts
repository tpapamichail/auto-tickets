import { Injectable, Logger } from '@nestjs/common';
import type {
  ApproveActionRequest,
  OperatorAction,
  OperatorActionBlockedReason,
  OperatorActionField,
  OperatorActionOutcome,
  OperatorActionResponse,
  OperatorActionUpstreamReason,
} from '@auto-tickets/shared';

import { extractAttachments } from '../../common/mime/extract-attachments';
import { sanitizeSubject, sanitizeSummary } from '../../common/text/sanitizer';
import { normalize } from '../../common/text/normalizer';
import { textToHtml } from '../../common/text/text-to-html';
import type { SettingsSnapshot } from '../../config/settings.types';
import { ClassificationAuditRepository } from '../../persistence/repositories/classification-audit.repository';
import { ProcessedMessageRepository } from '../../persistence/repositories/processed-message.repository';
import { toOperatorActions } from '../../persistence/repositories/processed-message.repository';
import { ThreadTicketMapRepository } from '../../persistence/repositories/thread-ticket-map.repository';
import type { ProcessedMessage } from '../../persistence/schemas/processed-message.schema';
import {
  AcceptedAttachment,
  RejectedAttachment,
  applyAttachmentPolicy,
  buildAttachmentNotice,
  buildUploadFailureNotice,
} from '../../processing/attachment-policy';
import {
  applyDisposition,
  dispositionPlanFor,
} from '../../processing/disposition-applier';
import type {
  DispositionResult,
  DispositionSettings,
} from '../../processing/disposition-applier';
import {
  ATTACHMENT_TAG,
  CREDENTIALS_TAG,
  DESCRIPTION_FALLBACK,
  DepartmentMismatchError,
  PriorityMismatchError,
  resolveDepartmentId,
  resolvePriority,
} from '../../processing/stages/act.stage';
import type {
  ActWarning,
  DepartmentResolverSettings,
  PriorityResolverSettings,
} from '../../processing/stages/act.stage';
import { ZohoDeskClient } from '../../zoho/desk/zoho-desk.client';
import { ZohoMailClient } from '../../zoho/mail/zoho-mail.client';

/**
 * Ό,τι διαβάζει το approve από τις ρυθμίσεις — και τίποτα άλλο. Ο guard
 * λειτουργίας (D29/D33) έχει ήδη κριθεί πιο πάνω, στο `ActionsService`.
 */
export type ApproveSettings = DispositionSettings &
  DepartmentResolverSettings &
  PriorityResolverSettings &
  Pick<SettingsSnapshot, 'maxContentChars' | 'zohoMailReviewFolderId'>;

/** Το status από το οποίο — και μόνο από το οποίο — ξεκινά το approve (D33). */
const REQUIRED_STATUS = 'NEEDS_REVIEW';

/** Όριο μήκους για ονόματα επαφής· ό,τι έρχεται από header είναι untrusted. */
const CONTACT_NAME_MAX_LENGTH = 80;

/**
 * Η ενέργεια δεν εκτελείται γιατί κάτι στο **αίτημα** δεν στέκει: λείπει η
 * κρίση του μοντέλου και δεν τη συμπλήρωσε ο χειριστής, ή ένα `key` δεν
 * υπάρχει στις ρυθμίσεις.
 *
 * Δεν είναι HTTP εξαίρεση επίτηδες: ο executor δεν ξέρει από HTTP (δες το
 * συμβόλαιο στο `actions.module.ts`) — ο `ActionsService` τη μεταφράζει σε
 * `422` με το ίδιο σχήμα σώματος που χρησιμοποιούν και οι guards του D29.
 */
export class ApproveBlockedError extends Error {
  constructor(
    readonly reason: OperatorActionBlockedReason,
    message: string,
    readonly missing?: readonly OperatorActionField[],
  ) {
    super(message);
    this.name = 'ApproveBlockedError';
  }
}

/**
 * Η ενέργεια σταμάτησε σε **εξωτερικό** σύστημα πριν δημιουργηθεί ticket. Τη
 * στιγμή που πετιέται, η μετάβαση status έχει ήδη αναιρεθεί: το μήνυμα είναι
 * ξανά `NEEDS_REVIEW` και το ίχνος κρατά την αποτυχία (D33).
 */
export class ApproveUpstreamError extends Error {
  constructor(
    readonly reason: OperatorActionUpstreamReason,
    message: string,
  ) {
    super(message);
    this.name = 'ApproveUpstreamError';
  }
}

/** Τα πεδία που ίσχυσαν τελικά — αυτά γράφονται στο ίχνος ως `params`. */
interface ApprovedFields {
  readonly category: string;
  readonly departmentKey?: string;
  readonly priorityKey: string;
  readonly subject: string;
  /** Η περίληψη του μοντέλου, αν υπάρχει — εφεδρικό σώμα, όπως στο act. */
  readonly summary?: string;
  readonly containsCredentials: boolean;
}

/** Ό,τι ξέρουμε για τα αρχεία πριν γραφτεί οτιδήποτε στο Desk. */
interface PreparedAttachments {
  readonly accepted: readonly AcceptedAttachment[];
  readonly rejected: readonly RejectedAttachment[];
  readonly fetchFailed: boolean;
  readonly notice: string;
}

/**
 * **Approve** (D33): ο χειριστής δίνει σε ένα `NEEDS_REVIEW` το ticket που το
 * σύστημα δεν τόλμησε να φτιάξει μόνο του — με τα πεδία της κρίσης του LLM ως
 * αφετηρία και τις διορθώσεις του ως υπερίσχυση.
 *
 * Τρία πράγματα ορίζουν αυτό το αρχείο:
 *
 * 1. **Μία ζωντανή ανάγνωση από το Mail** — η δεύτερη ρητή εξαίρεση στο
 *    read-only του D23. Το σώμα του email δεν αποθηκεύεται πουθενά (D23/D30),
 *    αλλά το ticket χρειάζεται σώμα: διαβάζεται τη στιγμή της ενέργειας,
 *    χρησιμοποιείται και πετιέται. Ποτέ στη Mongo, ποτέ στο ίχνος, ποτέ σε log.
 * 2. **Καμία κλήση στο LLM.** Το approve είναι ανθρώπινη απόφαση, όχι νέα
 *    κρίση — γι' αυτό ο executor δεν έχει καν classifier στα dependencies του.
 * 3. **Η σειρά του act/finalize αυτούσια** (D33): μετάβαση status (το
 *    κλείδωμα) → Mail → Desk → Mongo → **τελευταία** η έκβαση του email, της
 *    οποίας η αποτυχία δεν αναιρεί τίποτα.
 *
 * Στόχος ισοδυναμίας: το ticket είναι απαράλλακτο από αυτό που θα παρήγαγε το
 * act stage — ίδιο σώμα (ίδιο `normalize`), ίδια tags (D4/D6), ίδια πολιτική
 * συνημμένων, ίδιοι resolvers (D20/D31). Η μόνη γνωστή απόκλιση είναι το όνομα
 * μιας **νέας** επαφής: το `processed_messages` δεν κρατά `fromName`, οπότε
 * χρησιμοποιείται το local part της διεύθυνσης — ό,τι κάνει και το act όταν το
 * header δεν έδινε όνομα.
 */
@Injectable()
export class ApproveExecutor {
  private readonly logger = new Logger(ApproveExecutor.name);

  constructor(
    private readonly messages: ProcessedMessageRepository,
    private readonly audits: ClassificationAuditRepository,
    private readonly mail: ZohoMailClient,
    private readonly desk: ZohoDeskClient,
    private readonly threadTicketMap: ThreadTicketMapRepository,
  ) {}

  /**
   * `null` σημαίνει «η μετάβαση δεν έγινε δεκτή» — το μήνυμα δεν υπάρχει ή δεν
   * είναι (πια) `NEEDS_REVIEW`. Ο καλών το μεταφράζει σε `409`/`404`.
   */
  async execute(
    zohoMessageId: string,
    settings: ApproveSettings,
    request: ApproveActionRequest = {},
  ): Promise<OperatorActionResponse | null> {
    // Ανάγνωση **πριν** τη μετάβαση, και δεν είναι το κλείδωμα: το κλείδωμα
    // μένει το conditional update πιο κάτω. Υπάρχει για δύο λόγους — ένα
    // ανύπαρκτο μήνυμα πρέπει να απαντά `404` και όχι `422` για πεδία που δεν
    // θα χρησίμευαν πουθενά, και ένα μήνυμα που άλλαξε κατάσταση στο μεταξύ
    // πρέπει να ακούει «η κατάσταση άλλαξε» (409) αντί για κριτική στο σώμα.
    const current = await this.messages.findByMessageId(zohoMessageId);

    if (current === null || current.status !== REQUIRED_STATUS) {
      return null;
    }

    // ── Guards πάνω στο αίτημα: ό,τι δεν στέκει, το λέμε **τώρα** ──
    const fields = await this.resolveFields(
      zohoMessageId,
      current,
      settings,
      request,
    );
    const departmentId = this.departmentIdFor(settings, fields.departmentKey);
    const priority = this.priorityFor(settings, fields.priorityKey);

    // ── Η μετάβαση: το κλείδωμα της ενέργειας (D33) ──
    const message = await this.messages.applyOperatorAction({
      zohoMessageId,
      from: REQUIRED_STATUS,
      to: 'TICKETED',
      action: 'APPROVE',
      params: paramsOf(fields),
      patch: { lastError: null },
    });

    if (message === null) {
      return null;
    }

    const trace = toOperatorActions(message.operatorActions);
    // Append-only ίχνος: η γραμμή που μόλις γράφτηκε είναι πάντα η τελευταία.
    const index = trace.length - 1;

    const warnings = await this.createTicket(
      zohoMessageId,
      message,
      settings,
      { ...fields, departmentId, priority },
      index,
    );

    return this.respond(message, trace, index, warnings);
  }

  /**
   * Τα πεδία του ticket: ό,τι έδωσε ο χειριστής, αλλιώς ό,τι έκρινε το μοντέλο.
   *
   * Η κρίση διαβάζεται από την **τελευταία** εγγραφή του `classification_audit`
   * που έχει `parsedResult` — μια αποτυχημένη κλήση (breaker ανοιχτός, timeout,
   * schema-miss) γράφει κι αυτή εγγραφή, αλλά δεν είναι κρίση και δεν
   * επιτρέπεται να «σβήσει» την προηγούμενη έγκυρη.
   *
   * Χωρίς καμία κρίση (π.χ. `CONTENT_BLOCKED_SENSITIVE`) τα υποχρεωτικά πεδία
   * πρέπει να έρθουν από τον χειριστή: `422` που λέει **ποια** λείπουν, ποτέ
   * μαντεψιά. Το `departmentKey` ζητείται μόνο όταν υπάρχει λίστα τμημάτων —
   * με κενή λίστα ισχύει το προεπιλεγμένο τμήμα (D3). Το `priorityKey`
   * ζητείται πάντα: το `POST /tickets` απαιτεί προτεραιότητα και δεν υπάρχει
   * «προεπιλεγμένη» ρύθμιση να πέσουμε πάνω της (D31 — ποτέ fallback).
   */
  private async resolveFields(
    zohoMessageId: string,
    current: ProcessedMessage,
    settings: ApproveSettings,
    request: ApproveActionRequest,
  ): Promise<ApprovedFields> {
    const judgment = await this.latestClassification(zohoMessageId);

    const category = pick(request.category, judgment.category);
    const departmentKey = pick(request.departmentKey, judgment.department);
    const priorityKey = pick(request.priorityKey, judgment.priority);

    const missing: OperatorActionField[] = [];

    if (category === undefined) {
      missing.push('category');
    }
    if (departmentKey === undefined && usesDepartmentList(settings)) {
      missing.push('departmentKey');
    }
    if (priorityKey === undefined) {
      missing.push('priorityKey');
    }

    if (missing.length > 0) {
      throw new ApproveBlockedError(
        'CLASSIFICATION_REQUIRED',
        'Το μήνυμα δεν έχει κρίση του μοντέλου για όλα τα πεδία του ticket — ' +
          `συμπλήρωσε: ${missing.join(', ')}.`,
        missing,
      );
    }

    return {
      // Τα non-null assertions θα ήταν ψέμα· ο έλεγχος από πάνω τα έχει ήδη
      // αποκλείσει, και το `?? ''` κρατά τον compiler ειλικρινή.
      category: category ?? '',
      ...(departmentKey !== undefined ? { departmentKey } : {}),
      priorityKey: priorityKey ?? '',
      // Το θέμα δεν είναι ποτέ υποχρεωτικό: όταν λείπουν και η διόρθωση και η
      // πρόταση του μοντέλου, ισχύει το θέμα του ίδιου του email.
      subject:
        pick(
          request.subjectOverride,
          judgment.suggestedSubject,
          current.subject,
        ) ?? current.subject,
      ...(typeof judgment.summary === 'string'
        ? { summary: judgment.summary }
        : {}),
      containsCredentials: judgment.containsCredentials === true,
    };
  }

  /**
   * Η τελευταία **κρίση** του μοντέλου, ως απλά πεδία. Ποτέ εξαίρεση: ένα
   * φθαρμένο `parsedResult` διαβάζεται ως «καμία κρίση», που οδηγεί στο `422`
   * με τα πεδία που λείπουν αντί σε 500.
   */
  private async latestClassification(
    zohoMessageId: string,
  ): Promise<Record<string, unknown>> {
    const audits = await this.audits.findByZohoMessageId(zohoMessageId);
    const latest = audits.find(
      (entry) =>
        entry.parsedResult !== null && entry.parsedResult !== undefined,
    );

    return latest?.parsedResult ?? {};
  }

  private departmentIdFor(
    settings: DepartmentResolverSettings,
    departmentKey: string | undefined,
  ): string {
    try {
      return resolveDepartmentId(settings, departmentKey);
    } catch (error) {
      if (error instanceof DepartmentMismatchError) {
        throw new ApproveBlockedError(
          'UNKNOWN_DEPARTMENT',
          `Το τμήμα "${departmentKey ?? '(κενό)'}" δεν υπάρχει στη λίστα ` +
            'τμημάτων των ρυθμίσεων — διάλεξε ένα από τα ρυθμισμένα τμήματα.',
        );
      }
      throw error;
    }
  }

  private priorityFor(
    settings: PriorityResolverSettings,
    priorityKey: string,
  ): string {
    try {
      return resolvePriority(settings, priorityKey);
    } catch (error) {
      if (error instanceof PriorityMismatchError) {
        throw new ApproveBlockedError(
          'UNKNOWN_PRIORITY',
          `Η προτεραιότητα "${priorityKey}" δεν υπάρχει στη λίστα ` +
            'προτεραιοτήτων των ρυθμίσεων — διάλεξε μία από τις ρυθμισμένες.',
        );
      }
      throw error;
    }
  }

  /**
   * Η εκτέλεση με τη σειρά του act/finalize. Επιστρέφει τα warnings — ό,τι
   * πήγε στραβά **χωρίς** να ακυρώσει το ticket.
   *
   * Ό,τι αποτυγχάνει **πριν** υπάρξει ticket αναιρεί τη μετάβαση: το μήνυμα
   * ξαναγίνεται `NEEDS_REVIEW` και ο χειριστής βλέπει σφάλμα, όχι μια σιωπηλή
   * μισοτελειωμένη κατάσταση. Ό,τι αποτυγχάνει **μετά**, δεν την αναιρεί ποτέ:
   * το ticket υπάρχει, και ένα `NEEDS_REVIEW` με ζωντανό ticket στο Desk θα
   * οδηγούσε σε δεύτερο ticket με το επόμενο κλικ.
   */
  private async createTicket(
    zohoMessageId: string,
    message: ProcessedMessage,
    settings: ApproveSettings,
    fields: ApprovedFields & { departmentId: string; priority: string },
    index: number,
  ): Promise<ActWarning[]> {
    const bodyText = await this.readBody(
      zohoMessageId,
      message,
      settings,
      index,
    );
    const attachments = await this.prepareAttachments(zohoMessageId);
    const contactId = await this.resolveContactId(
      zohoMessageId,
      message,
      index,
    );

    const ticket = await this.withRollback(zohoMessageId, index, () =>
      this.desk.createTicket({
        departmentId: fields.departmentId,
        contactId,
        subject: sanitizeSubject(fields.subject),
        description: buildDescription(
          bodyText,
          fields.summary,
          attachments.notice,
        ),
        priority: fields.priority,
      }),
    );

    this.logger.log(
      `[${zohoMessageId}] approve: δημιουργήθηκε ticket ` +
        `deskTicketId=${ticket.id} contactId=${contactId}`,
    );

    // ── Από εδώ και κάτω το ticket υπάρχει: τίποτα δεν το αναιρεί ──
    const warnings: ActWarning[] = [
      ...(await this.associateTags(
        zohoMessageId,
        ticket.id,
        buildTags(fields, attachments),
      )),
      ...(await this.uploadAttachments(zohoMessageId, ticket.id, attachments)),
      ...(await this.rememberThread(
        zohoMessageId,
        message,
        ticket.id,
        contactId,
      )),
    ];

    await this.messages.markStatus(zohoMessageId, {
      status: 'TICKETED',
      // D33 — η απόφαση είναι ανθρώπινη και πρέπει να ξεχωρίζει για πάντα από
      // ό,τι έκρινε το μοντέλο. Γράφεται **εδώ** και όχι στη μετάβαση, ώστε
      // μια αποτυχία πριν το ticket να μπορεί να επαναφέρει το μήνυμα χωρίς να
      // αφήσει πίσω της μονοπάτι απόφασης που δεν πάρθηκε ποτέ.
      decisionPath: 'OPERATOR',
      deskTicketId: ticket.id,
      // Το ticket υπάρχει: ό,τι κι αν λέει τώρα το snapshot, αυτά ίσχυαν.
      shadowMode: false,
      deskWritesEnabled: true,
      lastError: null,
    });

    // ── Τελευταία η έκβαση: η αποτυχία της δεν αναιρεί τίποτα ──
    const disposition = await this.disposeOf(zohoMessageId, settings);

    return [...warnings, ...(disposition.warnings ?? [])];
  }

  /**
   * Η **ζωντανή ανάγνωση** του σώματος (D33) — μία, τη στιγμή της ενέργειας.
   *
   * Δοκιμάζονται δύο φάκελοι, και ο δεύτερος δεν είναι πολυτέλεια: το
   * `getContent` απαιτεί folderId στο path (η παραλλαγή χωρίς αυτό απαντά 404),
   * ενώ το `processed_messages` κρατά τον φάκελο **του claim**. Ένα μήνυμα που
   * πήγε σε `NEEDS_REVIEW` έχει συνήθως ήδη μετακινηθεί στον φάκελο review
   * (D24), οπότε η αποθηκευμένη τιμή είναι παλιά.
   *
   * Το κείμενο περνά από το **ίδιο** `normalize` με το normalize stage, ώστε το
   * σώμα του ticket να είναι απαράλλακτο από αυτό που θα έγραφε το act.
   */
  private async readBody(
    zohoMessageId: string,
    message: ProcessedMessage,
    settings: ApproveSettings,
    index: number,
  ): Promise<string> {
    const folders = [message.folderId, settings.zohoMailReviewFolderId].filter(
      (folderId, position, all): folderId is string =>
        typeof folderId === 'string' &&
        folderId.trim() !== '' &&
        all.indexOf(folderId) === position,
    );

    for (const folderId of folders) {
      try {
        const raw = await this.mail.getContent(zohoMessageId, folderId);
        return normalize(raw, settings.maxContentChars).text;
      } catch (error) {
        this.logger.warn(
          `[${zohoMessageId}] Το περιεχόμενο δεν διαβάστηκε από τον φάκελο ` +
            `${folderId} (${describe(error)}).`,
        );
      }
    }

    await this.rollback(zohoMessageId, index, 'MAIL_UNAVAILABLE');

    throw new ApproveUpstreamError(
      'MAIL_UNAVAILABLE',
      'Το μήνυμα δεν διαβάστηκε από το Zoho Mail — δεν δημιουργήθηκε ticket ' +
        'χωρίς περιεχόμενο και το μήνυμα παραμένει σε NEEDS_REVIEW.',
    );
  }

  /**
   * **Ποτέ δεν πετάει** — ίδιο συμβόλαιο με το act stage: αποτυχία της κλήσης ή
   * του parsing σημαίνει ticket χωρίς συνημμένα και ρητή αναφορά μέσα στο
   * ticket. Χαμένο συνημμένο είναι ανεκτό, χαμένο ticket όχι.
   */
  private async prepareAttachments(
    zohoMessageId: string,
  ): Promise<PreparedAttachments> {
    try {
      const raw = await this.mail.getOriginalMessage(zohoMessageId);
      const policy = applyAttachmentPolicy(extractAttachments(raw));

      return {
        accepted: policy.accepted,
        rejected: policy.rejected,
        fetchFailed: false,
        notice: buildAttachmentNotice({
          attaching: policy.accepted.length,
          rejected: policy.rejected,
          fetchFailed: false,
        }),
      };
    } catch (error) {
      this.logger.warn(
        `[${zohoMessageId}] Τα συνημμένα δεν ανακτήθηκαν (${describe(error)}) — ` +
          'το ticket γράφεται χωρίς αρχεία και το αναφέρει ρητά.',
      );

      return {
        accepted: [],
        rejected: [],
        fetchFailed: true,
        notice: buildAttachmentNotice({
          attaching: 0,
          rejected: [],
          fetchFailed: true,
        }),
      };
    }
  }

  /** Βρες ή δημιούργησε — η απόφαση ανήκει εδώ, όχι στον client (T10). */
  private async resolveContactId(
    zohoMessageId: string,
    message: ProcessedMessage,
    index: number,
  ): Promise<string> {
    return this.withRollback(zohoMessageId, index, async () => {
      const existing = await this.desk.findContactByEmail(message.fromAddress);

      if (existing !== null) {
        return existing.id;
      }

      const created = await this.desk.createContact({
        email: message.fromAddress,
        lastName: localPart(message.fromAddress).slice(
          0,
          CONTACT_NAME_MAX_LENGTH,
        ),
      });

      return created.id;
    });
  }

  /**
   * Δεύτερη κλήση, μετά τη δημιουργία (το `POST /tickets` δεν δέχεται `tags`) —
   * και δεν επιτρέπεται να την ακυρώσει: το ticket υπάρχει ήδη.
   */
  private async associateTags(
    zohoMessageId: string,
    deskTicketId: string,
    tags: readonly string[],
  ): Promise<ActWarning[]> {
    try {
      await this.desk.associateTags(deskTicketId, tags);
      return [];
    } catch (error) {
      this.logger.error(
        `[${zohoMessageId}] Η ανάθεση tags απέτυχε (${describe(error)}) — ` +
          `το ticket ${deskTicketId} υπάρχει ήδη, τα tags λείπουν.`,
      );
      return ['TAG_ASSOCIATE_FAILED'];
    }
  }

  /** Ένα-ένα και σειριακά, όπως στο act — αποτυχία ενός δεν σταματά τα άλλα. */
  private async uploadAttachments(
    zohoMessageId: string,
    deskTicketId: string,
    attachments: PreparedAttachments,
  ): Promise<ActWarning[]> {
    if (attachments.fetchFailed) {
      return ['ATTACHMENT_FETCH_FAILED'];
    }

    if (attachments.accepted.length === 0) {
      return [];
    }

    const failed: string[] = [];

    for (const file of attachments.accepted) {
      try {
        await this.desk.uploadAttachment(deskTicketId, file);
      } catch (error) {
        failed.push(file.filename);
        this.logger.error(
          `[${zohoMessageId}] Το ανέβασμα συνημμένου απέτυχε ` +
            `(${describe(error)}, bytes=${file.bytes.length}) — το ticket ` +
            `${deskTicketId} υπάρχει ήδη.`,
        );
      }
    }

    if (failed.length === 0) {
      return [];
    }

    // Το description είχε ήδη γραφτεί λέγοντας ότι το αρχείο επισυνάπτεται·
    // χωρίς αυτή τη διόρθωση το ticket θα ισχυριζόταν κάτι ψευδές.
    try {
      await this.desk.addComment(
        deskTicketId,
        textToHtml(buildUploadFailureNotice(failed)),
      );
    } catch (error) {
      this.logger.error(
        `[${zohoMessageId}] Δεν γράφτηκε ούτε το σχόλιο για τα ` +
          `${failed.length} συνημμένα που δεν ανέβηκαν (${describe(error)}).`,
      );
    }

    return ['ATTACHMENT_UPLOAD_FAILED'];
  }

  /**
   * Το `thread_ticket_map` είναι αυτό που κάνει τις **συνέχειες** της
   * συζήτησης να προσαρτώνται στο ticket αντί να ανοίγουν δεύτερο. Χαμένο map
   * είναι ανεκτό false positive· χαμένο ticket όχι.
   */
  private async rememberThread(
    zohoMessageId: string,
    message: ProcessedMessage,
    deskTicketId: string,
    contactId: string,
  ): Promise<ActWarning[]> {
    try {
      await this.threadTicketMap.upsert({
        // Ποτέ κενό: κενό κλειδί θα ταίριαζε με κάθε άλλο μήνυμα χωρίς νήμα.
        zohoThreadId: message.zohoThreadId ?? zohoMessageId,
        deskTicketId,
        contactId,
      });
      return [];
    } catch (error) {
      this.logger.error(
        `[${zohoMessageId}] Η εγγραφή στο thread_ticket_map απέτυχε ` +
          `(${describe(error)}) — το ticket ${deskTicketId} υπάρχει ήδη, η ` +
          'επόμενη απάντηση στο thread θα ανοίξει δεύτερο ticket.',
      );
      return ['THREAD_MAP_WRITE_FAILED'];
    }
  }

  /**
   * Η έκβαση των TICKETED (D24), με τον **κοινό** εφαρμοστή της pipeline. Δεν
   * επιτρέπεται να ακυρώσει την ενέργεια με κανέναν τρόπο — ούτε με εξαίρεση.
   */
  private async disposeOf(
    zohoMessageId: string,
    settings: ApproveSettings,
  ): Promise<DispositionResult> {
    try {
      return await applyDisposition({
        mail: this.mail,
        messageId: zohoMessageId,
        plan: dispositionPlanFor('ticketed', settings, (message) =>
          this.logger.error(message),
        ),
        log: {
          info: (message) => this.logger.log(`[${zohoMessageId}] ${message}`),
          warn: (message) => this.logger.warn(`[${zohoMessageId}] ${message}`),
          error: (message) =>
            this.logger.error(`[${zohoMessageId}] ${message}`),
        },
      });
    } catch (error) {
      this.logger.warn(
        `[${zohoMessageId}] Η έκβαση του approve απέτυχε (${describe(error)}) — ` +
          'το status παραμένει TICKETED.',
      );
      return { applied: [], warnings: ['MOVE_FAILED'] };
    }
  }

  /**
   * Ό,τι τρέχει **πριν** υπάρξει ticket: η αποτυχία του επαναφέρει το μήνυμα
   * σε `NEEDS_REVIEW` και γίνεται `502`. Το Desk που δεν απαντά δεν αφήνει
   * πίσω του μήνυμα κλειδωμένο σε `TICKETED` χωρίς ticket.
   */
  private async withRollback<T>(
    zohoMessageId: string,
    index: number,
    step: () => Promise<T>,
  ): Promise<T> {
    try {
      return await step();
    } catch (error) {
      this.logger.error(
        `[${zohoMessageId}] Το Zoho Desk δεν ολοκλήρωσε τη δημιουργία του ` +
          `ticket (${describe(error)}) — το μήνυμα επιστρέφει σε NEEDS_REVIEW.`,
      );

      await this.rollback(zohoMessageId, index, 'DESK_UNAVAILABLE');

      throw new ApproveUpstreamError(
        'DESK_UNAVAILABLE',
        'Το Zoho Desk δεν απάντησε — δεν δημιουργήθηκε ticket και το μήνυμα ' +
          'παραμένει σε NEEDS_REVIEW.',
      );
    }
  }

  /**
   * Η επαναφορά της μετάβασης. Το ίχνος **δεν** σβήνεται: κρατά την αποτυχία
   * με τον κωδικό της, ώστε μια ενέργεια που δοκιμάστηκε και δεν πέτυχε να
   * φαίνεται — ορατή αποτυχία, ποτέ σιωπηλή επαναφορά.
   */
  private async rollback(
    zohoMessageId: string,
    index: number,
    code: OperatorActionUpstreamReason,
  ): Promise<void> {
    await this.messages.markStatus(zohoMessageId, {
      status: REQUIRED_STATUS,
      lastError: code,
    });
    await this.messages.completeOperatorAction(
      zohoMessageId,
      index,
      'FAILED',
      code,
    );
  }

  /** Κλείνει το ίχνος και χτίζει την απάντηση — ίδιο σχήμα με το dismiss. */
  private async respond(
    message: ProcessedMessage,
    trace: OperatorAction[],
    index: number,
    warnings: readonly ActWarning[],
  ): Promise<OperatorActionResponse> {
    const outcome: OperatorActionOutcome =
      warnings.length === 0 ? 'OK' : 'PARTIAL';
    const error = warnings.length > 0 ? warnings.join(',') : undefined;

    await (error === undefined
      ? this.messages.completeOperatorAction(
          message.zohoMessageId,
          index,
          outcome,
        )
      : this.messages.completeOperatorAction(
          message.zohoMessageId,
          index,
          outcome,
          error,
        ));

    const action = {
      ...trace[index],
      outcome,
      ...(error !== undefined ? { error } : {}),
    };

    return {
      zohoMessageId: message.zohoMessageId,
      status: message.status,
      // Γράφτηκε μαζί με το ticket, μία γραμμή πιο πάνω — η απάντηση λέει τι
      // ισχύει τώρα, όχι τι έλεγε το έγγραφο της μετάβασης.
      decisionPath: 'OPERATOR',
      action,
      operatorActions: [...trace.slice(0, index), action],
    };
  }
}

/**
 * `[category]` (D4 — ποτέ ως πεδίο του ticket) + οι προαιρετικές σημάνσεις,
 * **ίδιες** με του act stage: το priority δεν επηρεάζεται από καμία (D6).
 *
 * Το `has-attachment` μπαίνει μόνο από ό,τι βρήκαμε εμείς στο RFC822: το
 * `hasAttachment` του Zoho δεν αποθηκεύεται στο `processed_messages`, και ούτως
 * ή άλλως δεν μετρά τις inline εικόνες (γι' αυτό το act έχει δύο πηγές).
 */
function buildTags(
  fields: ApprovedFields,
  attachments: PreparedAttachments,
): string[] {
  const tags: string[] = [fields.category];

  if (fields.containsCredentials) {
    tags.push(CREDENTIALS_TAG);
  }

  if (attachments.accepted.length > 0 || attachments.rejected.length > 0) {
    tags.push(ATTACHMENT_TAG);
  }

  return tags;
}

/**
 * Το **πλήρες, μη λογοκριμένο** κείμενο, όπως στο act: ο agent υποστήριξης
 * πρέπει να δει τα πάντα. Όταν λείπει, πέφτουμε στην περίληψη του μοντέλου —
 * που, ως output μοντέλου, περνά υποχρεωτικά από τον sanitizer.
 *
 * Το ενιαίο `textToHtml` στο τέλος δεν είναι καλλωπισμός: το Desk αποδίδει το
 * `description` ως HTML, οπότε χωρίς αυτό οι αλλαγές γραμμής θα χάνονταν και
 * ένα ωμό `<script>` του πελάτη θα περνούσε ως markup.
 */
function buildDescription(
  bodyText: string,
  summary: string | undefined,
  attachmentNotice: string,
): string {
  const base = bodyOrFallback(bodyText, summary);
  return textToHtml(
    attachmentNotice === '' ? base : `${base}\n\n\n${attachmentNotice}`,
  );
}

function bodyOrFallback(bodyText: string, summary: string | undefined): string {
  if (bodyText.trim() !== '') {
    return bodyText;
  }

  const fallback =
    typeof summary === 'string' ? sanitizeSummary(summary).trim() : '';
  return fallback !== '' ? fallback : DESCRIPTION_FALLBACK;
}

/**
 * Ό,τι πραγματικά ίσχυσε — **όχι** μόνο ό,τι στάλθηκε στο σώμα του αιτήματος:
 * το ίχνος πρέπει να απαντά «τι εγκρίθηκε», και ένα κενό `params` σε αίτημα
 * χωρίς σώμα θα έκρυβε ακριβώς αυτό.
 *
 * **Ποτέ σώμα email εδώ** (D23/D30): μόνο keys ρυθμίσεων, η κατηγορία και το
 * θέμα — που ούτως ή άλλως ζει ήδη στο `processed_messages`.
 */
function paramsOf(fields: ApprovedFields): Record<string, unknown> {
  return {
    category: fields.category,
    ...(fields.departmentKey !== undefined
      ? { departmentKey: fields.departmentKey }
      : {}),
    priorityKey: fields.priorityKey,
    subject: fields.subject,
  };
}

/** Η πρώτη μη κενή τιμή — `undefined` όταν δεν υπάρχει καμία. */
function pick(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim();
    }
  }

  return undefined;
}

/**
 * Υπάρχει λίστα τμημάτων (T37); Με κενή λίστα δεν υπάρχει `key` να ζητηθεί από
 * τον χειριστή: ισχύει το προεπιλεγμένο τμήμα (D3), όπως και στην pipeline.
 */
function usesDepartmentList(settings: DepartmentResolverSettings): boolean {
  const departments = settings.zohoDeskDepartments;
  return Array.isArray(departments) && departments.length > 0;
}

function localPart(email: string): string {
  const at = email.indexOf('@');
  const local = at > 0 ? email.slice(0, at) : email;
  return local !== '' ? local : email;
}

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά δεδομένα του μηνύματος. */
function describe(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;

  if (typeof status === 'number') {
    return `HTTP ${status}`;
  }

  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}
