import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Logger,
  Put,
  Query,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import type {
  SettingsConflictBody,
  SettingsHistoryEntry,
  SettingsUnprocessableBody,
  SettingsValidationErrorBody,
  SettingsView,
} from '@auto-tickets/shared';

import { OpenRouterClient } from '../classification/llm/openrouter.client';
import { SettingsVersionConflictError } from '../common/errors/domain-errors';
import { ReadinessService } from '../config/readiness.service';
import type { ReadinessProblem } from '../config/readiness.service';
import { SETTINGS_FORM_SCHEMA, SETTING_KEYS } from '../config/settings.schema';
import type {
  DepartmentMapping,
  PriorityMapping,
  SettingKey,
  SettingsFormSchema,
} from '../config/settings.schema';
import { SettingsService } from '../config/settings.service';
import {
  DISPOSITION_OUTCOMES,
  DISPOSITION_TARGETS,
  describeMissingDispositionTarget,
  dispositionOf,
  dispositionUsesFolder,
  missingDispositionTargets,
} from '../config/settings.types';
import type {
  DispositionOutcome,
  SettingsSnapshot,
  SettingsValues,
} from '../config/settings.types';
import { SettingsRepository } from '../persistence/repositories/settings.repository';
import { ZohoDeskClient } from '../zoho/desk/zoho-desk.client';
import {
  MAIL_FOLDER_SETTING_KEYS,
  ZohoMailClient,
} from '../zoho/mail/zoho-mail.client';
import type { MailFolderSettings } from '../zoho/mail/zoho-mail.client';
import { parseUpdateSettings } from './dto/update-settings.dto';
import { BearerGuard } from './bearer.guard';

/** Πόσες εγγραφές ιστορικού επιστρέφει το `GET .../history` χωρίς `?limit=`. */
const DEFAULT_HISTORY_LIMIT = 20;
const MAX_HISTORY_LIMIT = 200;

/**
 * Ποιος έκανε την αλλαγή. Το API έχει **ένα** static bearer token (T23), οπότε
 * δεν υπάρχει ταυτότητα χρήστη να καταγραφεί — και το token δεν γράφεται
 * πουθενά, ούτε σε hash: το ιστορικό διαβάζεται από το ίδιο API.
 */
const CHANGED_BY = 'admin-api';

/**
 * Οι ρυθμίσεις που καθορίζουν **πού καταλήγει** ένα μήνυμα: λογαριασμός,
 * φάκελοι, και —μετά το D24— τα disposition και οι ετικέτες των τριών
 * εκβάσεων. Αν αγγιχτεί οποιαδήποτε, το PUT ξαναελέγχει προορισμούς και
 * φακέλους: αλλαγή disposition χωρίς επανέλεγχο θα άφηνε να περάσει ένα
 * `label` χωρίς ετικέτα.
 */
const OUTCOME_RELATED_KEYS: readonly SettingKey[] = [
  'zohoMailAccountId',
  ...MAIL_FOLDER_SETTING_KEYS,
  ...DISPOSITION_OUTCOMES.flatMap((outcome) => [
    DISPOSITION_TARGETS[outcome].disposition,
    DISPOSITION_TARGETS[outcome].label,
  ]),
];

const DEPARTMENT_RELATED_KEYS: readonly SettingKey[] = [
  'zohoDeskOrgId',
  'zohoDeskDefaultDepartmentId',
  'zohoDeskDepartments',
];

/**
 * Το org μπαίνει και εδώ (D31/T76): το picklist `priority` ανήκει στο org, οπότε
 * αλλαγή οργανισμού πρέπει να ξαναελέγξει τις **ήδη αποθηκευμένες** γραμμές —
 * η μετάβαση demo → production (D14) είναι ακριβώς αυτή η στιγμή.
 */
const PRIORITY_RELATED_KEYS: readonly SettingKey[] = [
  'zohoDeskOrgId',
  'zohoDeskPriorities',
];

/**
 * Ό,τι επιστρέφουν το `GET` και το `PUT` — ένα σχήμα, μία ανάγνωση στο UI. Ο
 * τύπος ζει στο `@auto-tickets/shared` (T41).
 */
export type { SettingsView };

/**
 * Η server-side όψη του ιστορικού: **ίδια** με το `SettingsHistoryEntry` του
 * shared, με τη μόνη διαφορά ότι το `changedAt` είναι ακόμη `Date` — γίνεται
 * ISO string μόλις το Nest το σειριοποιήσει, και έτσι το βλέπει το UI. Ο
 * τύπος γράφεται πάνω στον shared ώστε ένα νέο πεδίο να μην μπορεί να μπει
 * μόνο στη μία πλευρά.
 */
export interface SettingsHistoryView {
  readonly entries: readonly (Omit<SettingsHistoryEntry, 'changedAt'> & {
    readonly changedAt: Date;
  })[];
}

/**
 * Το REST συμβόλαιο των ρυθμίσεων (T31) — η βάση πάνω στην οποία χτίζεται το
 * UI της επόμενης φάσης.
 *
 * ── Τα τρία βήματα του `PUT`, με αυτή τη σειρά ───────────────────────
 * 1. **zod** (`update-settings.dto.ts`) → `400` με λάθος ανά πεδίο.
 * 2. **σημασιολογικοί έλεγχοι** πάνω στο **υποψήφιο** snapshot → `422` με
 *    `problems`. Το «υποψήφιο» είναι κρίσιμο: ένα PUT που αλλάζει ταυτόχρονα
 *    org και department πρέπει να ελέγξει το department ως προς το **νέο**
 *    org, αλλιώς περνά ρύθμιση που σκάει στο πρώτο ticket.
 * 3. **`expectedVersion`** (optimistic locking του T27) → `409`.
 *
 * Γράψιμο γίνεται **μόνο** αν περάσουν και τα τρία (D18).
 *
 * ── Τι δεν εκτίθεται ποτέ ────────────────────────────────────────────
 * Κανένα bootstrap secret (D17): τα `values` και το `resolvedFrom` χτίζονται
 * από το `SETTING_KEYS` ως **whitelist**, όχι από ό,τι έτυχε να υπάρχει στο
 * snapshot ή στη βάση, και το ίδιο ισχύει για τις αλλαγές του ιστορικού. Τα
 * secrets δεν είναι καν στη βάση — αλλά η απάντηση δεν στηρίζεται σε αυτό.
 */
@UseGuards(BearerGuard)
@Controller('admin/settings')
export class SettingsController {
  private readonly logger = new Logger(SettingsController.name);

  constructor(
    private readonly settings: SettingsService,
    private readonly readiness: ReadinessService,
    private readonly repository: SettingsRepository,
    private readonly mail: ZohoMailClient,
    private readonly desk: ZohoDeskClient,
    private readonly openRouter: OpenRouterClient,
  ) {}

  /**
   * Τιμές **και** κατάσταση readiness σε μία κλήση: το UI δείχνει τι λείπει
   * χωρίς δεύτερο round-trip.
   */
  @Get()
  async read(): Promise<SettingsView> {
    return this.view(await this.settings.snapshot());
  }

  /** Το schema της φόρμας (T26) — από αυτό χτίζεται όλο το UI. */
  @Get('schema')
  schema(): SettingsFormSchema {
    return SETTINGS_FORM_SCHEMA;
  }

  @Get('history')
  async history(@Query('limit') limit?: string): Promise<SettingsHistoryView> {
    const entries = await this.repository.history(parseLimit(limit));

    return {
      entries: entries.map((entry) => ({
        version: entry.version,
        // Whitelist και εδώ: ό,τι δεν είναι γνωστή ρύθμιση δεν επιστρέφεται.
        changes: entry.changes.filter((change) => isSettingKey(change.key)),
        changedAt: entry.changedAt,
        changedBy: entry.changedBy,
      })),
    };
  }

  @Put()
  async update(@Body() body: unknown): Promise<SettingsView> {
    // ── Βήμα 1: τύποι και εύρη ────────────────────────────────────
    const parsed = parseUpdateSettings(body);
    if (!parsed.ok) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Οι ρυθμίσεις που στάλθηκαν δεν είναι έγκυρες.',
        errors: parsed.errors,
      } satisfies SettingsValidationErrorBody);
    }

    // ── Βήμα 2: σημασιολογικοί έλεγχοι στο **υποψήφιο** snapshot ──
    const current = await this.settings.snapshot();
    const candidate = { ...valuesOf(current), ...parsed.values };
    const touched = Object.keys(parsed.values) as SettingKey[];

    const problems = await this.validate(candidate, touched);
    if (problems.length > 0) {
      throw new UnprocessableEntityException({
        statusCode: 422,
        problems,
      } satisfies SettingsUnprocessableBody);
    }

    // ── Βήμα 3: expectedVersion ───────────────────────────────────
    let snapshot: SettingsSnapshot;
    try {
      snapshot = await this.settings.update(parsed.values, {
        expectedVersion: parsed.expectedVersion,
        changedBy: CHANGED_BY,
      });
    } catch (error) {
      if (error instanceof SettingsVersionConflictError) {
        throw new ConflictException({
          statusCode: 409,
          message: error.message,
          expectedVersion: error.expectedVersion,
          currentVersion: error.actualVersion,
        } satisfies SettingsConflictBody);
      }
      throw error;
    }

    // Το gate του D18 αίρεται στην αμέσως επόμενη κλήση, χωρίς αναμονή TTL.
    this.readiness.invalidate();

    return this.view(snapshot);
  }

  /**
   * Οι έλεγχοι που πριν το D18 έτρεχαν στο boot, τώρα **πριν την αποθήκευση**.
   *
   * Δύο κανόνες που τους ορίζουν:
   *
   * 1. **Τρέχουν μόνο όταν το PUT αγγίζει τη σχετική ομάδα ρυθμίσεων.** Μια
   *    αλλαγή στο `shadowMode` δεν έχει λόγο να χτυπήσει το Zoho, και ένα
   *    σύστημα που ρυθμίζεται σταδιακά (D18) δεν πρέπει να μπλοκάρεται επειδή
   *    λείπει ακόμη μια ρύθμιση άλλης ομάδας.
   * 2. **Μπλοκάρει μόνο το βέβαιο «όχι».** Ένας έλεγχος που δεν μπόρεσε να
   *    τρέξει (Zoho/OpenRouter απροσπέλαστα) δεν είναι αποτυχημένος έλεγχος:
   *    το μπλοκάρισμα θα ξαναέφτιαχνε το αδιέξοδο του D18 — με λάθος
   *    accountId κάθε κλήση Mail αποτυγχάνει, άρα ο διορθωμένος λογαριασμός
   *    δεν θα μπορούσε ποτέ να σωθεί. Το `/health/ready` το αναφέρει ούτως ή
   *    άλλως, με ρητή αιτία.
   */
  private async validate(
    candidate: Record<string, unknown>,
    touched: readonly SettingKey[],
  ): Promise<ReadinessProblem[]> {
    const problems: ReadinessProblem[] = [];
    const touches = (keys: readonly SettingKey[]): boolean =>
      keys.some((key) => touched.includes(key));

    if (touches(OUTCOME_RELATED_KEYS)) {
      // Τοπικός έλεγχος πρώτα: όταν η έκβαση δεν έχει καν προορισμό, δεν
      // υπάρχει λόγος να ρωτηθεί το Zoho για φακέλους.
      const targets = this.checkDispositionTargets(candidate, touched);
      problems.push(...targets);

      if (targets.length === 0) {
        problems.push(...(await this.checkFolders(candidate)));
      }
    }

    if (touched.includes('openRouterModel')) {
      problems.push(...(await this.checkModel(candidate)));
    }

    if (touches(DEPARTMENT_RELATED_KEYS)) {
      problems.push(...(await this.checkDepartment(candidate)));
    }

    if (touches(PRIORITY_RELATED_KEYS)) {
      problems.push(...(await this.checkPriorities(candidate)));
    }

    return problems;
  }

  /**
   * «Έχει κάθε έκβαση ό,τι ζητά το disposition της;» (D24) — τοπικός έλεγχος,
   * καμία κλήση. Το «λείπει τιμή» είναι **βέβαιο** όχι, άρα μπλοκάρει (D19).
   *
   * Ελέγχονται μόνο οι εκβάσεις που **αγγίζει** το PUT: ένα σύστημα που
   * ρυθμίζεται σταδιακά (D18) πρέπει να μπορεί να αποθηκεύσει τον λογαριασμό
   * του ενώ λείπει ακόμη ο φάκελος μιας άλλης έκβασης. Ό,τι μένει ελλιπές το
   * αναφέρει το `/health/ready` και κρατά το gate κλειστό.
   */
  private checkDispositionTargets(
    candidate: Record<string, unknown>,
    touched: readonly SettingKey[],
  ): ReadinessProblem[] {
    const values = candidate as Partial<SettingsValues>;

    return missingDispositionTargets(values)
      .filter((target) => touchesOutcome(touched, target.outcome))
      .map((target) => ({
        code: 'DISPOSITION_TARGET_MISSING' as const,
        setting: target.key,
        detail: describeMissingDispositionTarget(values, target),
      }));
  }

  private async checkFolders(
    candidate: Record<string, unknown>,
  ): Promise<ReadinessProblem[]> {
    const accountId = stringOf(candidate.zohoMailAccountId);
    // Μόνο οι φάκελοι που χρησιμοποιούνται (D24): το inbox πάντα, οι
    // προορισμοί μόνο όσων εκβάσεων είναι σε `move` ή `both`.
    const folders = [
      'zohoMailInboxFolderId' as SettingKey,
      ...DISPOSITION_OUTCOMES.filter((outcome) =>
        dispositionUsesFolder(
          dispositionOf(candidate as Partial<SettingsValues>, outcome),
        ),
      ).map((outcome) => DISPOSITION_TARGETS[outcome].folder),
    ].map((key) => ({ key, value: stringOf(candidate[key]) }));

    // Ημιτελής ρύθμιση: ο έλεγχος θα ρωτούσε το Zoho με κενό id και θα
    // παρήγαγε παραπλανητικό σφάλμα. Το `MISSING_SETTING` το λέει το readiness.
    if (accountId === null || folders.some((folder) => folder.value === null)) {
      return [];
    }

    const settings = {
      zohoMailAccountId: accountId,
      ...Object.fromEntries(
        folders.map((folder) => [folder.key, folder.value]),
      ),
    } as MailFolderSettings;

    const verification = await this.mail.verifyFolders(settings);

    if (verification.ok) {
      return [];
    }

    if (verification.reason === 'unreachable') {
      this.logger.warn(
        `Ο έλεγχος φακέλων δεν ολοκληρώθηκε πριν την αποθήκευση: ${verification.detail}`,
      );
      return [];
    }

    return verification.missing.map((key) => ({
      code: 'FOLDER_NOT_FOUND' as const,
      setting: key,
      detail: verification.detail,
    }));
  }

  private async checkModel(
    candidate: Record<string, unknown>,
  ): Promise<ReadinessProblem[]> {
    const model = stringOf(candidate.openRouterModel);
    if (model === null) {
      return [];
    }

    const verification =
      await this.openRouter.verifyModelSupportsStructuredOutputs(model);

    if (verification.supported) {
      return [];
    }

    if (verification.reason === 'unreachable') {
      this.logger.warn(
        `Ο έλεγχος μοντέλου δεν ολοκληρώθηκε πριν την αποθήκευση: ${verification.detail}`,
      );
      return [];
    }

    return [
      {
        code: 'MODEL_UNSUPPORTED',
        setting: 'openRouterModel',
        detail: verification.detail,
      },
    ];
  }

  /**
   * «Ανήκουν τα τμήματα στον οργανισμό;» — ο μόνος από τους τρεις ελέγχους που
   * ζει **μόνο** εδώ: το readiness δεν τον κάνει, γιατί έχει νόημα τη στιγμή
   * που υπάρχει υποψήφια τιμή και χρήστης να τη διορθώσει (T29).
   *
   * Ελέγχονται μαζί το προεπιλεγμένο τμήμα **και κάθε γραμμή** της
   * αντιστοίχισης (T37), με την **ίδια μία** κλήση `listDepartments`: μία
   * κλήση ανά γραμμή θα έκανε ένα PUT με 8 τμήματα οκτώ φορές πιο αργό και
   * οκτώ φορές πιο εύθραυστο, για την ίδια ακριβώς πληροφορία.
   *
   * Αναφέρονται **όλα** τα άκυρα, με το `key` τους: ένα σκέτο «το τμήμα δεν
   * ανήκει στο org» πάνω σε λίστα οκτώ γραμμών δεν λέει ποια να διορθωθεί.
   */
  private async checkDepartment(
    candidate: Record<string, unknown>,
  ): Promise<ReadinessProblem[]> {
    const orgId = stringOf(candidate.zohoDeskOrgId);
    const departmentId = stringOf(candidate.zohoDeskDefaultDepartmentId);
    const mappings = departmentMappingsOf(candidate.zohoDeskDepartments);

    // Ημιτελής ρύθμιση (D19): χωρίς org δεν υπάρχει ερώτηση να γίνει, και
    // χωρίς τίποτα να ελεγχθεί δεν υπάρχει λόγος να χτυπηθεί το Zoho.
    if (orgId === null || (departmentId === null && mappings.length === 0)) {
      return [];
    }

    let departments: { id: string; name: string }[];
    try {
      departments = await this.desk.listDepartments(orgId);
    } catch (error) {
      this.logger.warn(
        `Ο έλεγχος τμήματος δεν ολοκληρώθηκε πριν την αποθήκευση: το Zoho Desk ` +
          `δεν απάντησε (${describe(error)}).`,
      );
      return [];
    }

    const known = new Set(departments.map((department) => department.id));
    const available = describeDepartments(departments);
    const problems: ReadinessProblem[] = [];

    if (departmentId !== null && !known.has(departmentId)) {
      problems.push({
        code: 'DEPARTMENT_NOT_IN_ORG',
        setting: 'zohoDeskDefaultDepartmentId',
        detail:
          `Το τμήμα "${departmentId}" δεν ανήκει στον οργανισμό "${orgId}". ` +
          available,
      });
    }

    for (const mapping of mappings) {
      if (known.has(mapping.zohoDepartmentId)) {
        continue;
      }
      problems.push({
        code: 'DEPARTMENT_NOT_IN_ORG',
        setting: 'zohoDeskDepartments',
        detail:
          `Το τμήμα "${mapping.key}" δείχνει στο department ` +
          `"${mapping.zohoDepartmentId}", που δεν ανήκει στον οργανισμό ` +
          `"${orgId}". ` +
          available,
      });
    }

    return problems;
  }

  /**
   * «Ανήκει κάθε `zohoPriority` στο picklist του org;» (D31, αναθεώρηση του
   * D13). Ο μόνος έλεγχος που, όπως και ο προηγούμενος, ζει **μόνο** στο PUT:
   * το readiness δεν ρωτά ζωντανά το Desk (D18).
   *
   * Γιατί επικυρώνεται ζωντανά, σε αντίθεση με τους στόχους των κανόνων του
   * D28: λάθος τιμή εδώ δεν χαλάει τη σήμανση ενός μηνύματος — **απορρίπτει
   * κάθε `createTicket`**, μέχρι να το προσέξει άνθρωπος. Η πηγή αλήθειας
   * υπάρχει ήδη και είναι μία φθηνή κλήση.
   *
   * Ίδιοι δύο κανόνες με το `checkDepartment`: **μία** κλήση για ολόκληρη τη
   * λίστα, και **όλα** τα άκυρα αναφέρονται με το `key` τους και με τις τιμές
   * που δέχεται το org — ένα σκέτο «invalid priority» πάνω σε πέντε γραμμές
   * αφήνει τον χειριστή να μαντεύει και ποια γραμμή και ποια τιμή.
   */
  private async checkPriorities(
    candidate: Record<string, unknown>,
  ): Promise<ReadinessProblem[]> {
    const orgId = stringOf(candidate.zohoDeskOrgId);
    const mappings = priorityMappingsOf(candidate.zohoDeskPriorities);

    // Ημιτελής ρύθμιση (D19): χωρίς org δεν υπάρχει picklist να ρωτηθεί, και
    // κενή λίστα σημαίνει «όπως πριν» — τίποτα να ελεγχθεί, καμία κλήση.
    if (orgId === null || mappings.length === 0) {
      return [];
    }

    let allowed: string[];
    try {
      allowed = await this.desk.listTicketPriorities(orgId);
    } catch (error) {
      this.logger.warn(
        `Ο έλεγχος προτεραιοτήτων δεν ολοκληρώθηκε πριν την αποθήκευση: το ` +
          `Zoho Desk δεν απάντησε (${describe(error)}).`,
      );
      return [];
    }

    // «Δεν ξέρω» δεν είναι «όχι» (D19): κενό picklist σημαίνει ότι το org δεν
    // το εκθέτει (απόν πεδίο, scope που λείπει) — μπλοκάρει μόνο το βέβαιο όχι.
    if (allowed.length === 0) {
      this.logger.warn(
        `Ο έλεγχος προτεραιοτήτων δεν ολοκληρώθηκε πριν την αποθήκευση: ο ` +
          `οργανισμός "${orgId}" δεν εξέθεσε τιμές για το picklist "priority".`,
      );
      return [];
    }

    const known = new Set(allowed);

    return mappings
      .filter((mapping) => !known.has(mapping.zohoPriority))
      .map((mapping) => ({
        code: 'PRIORITY_NOT_IN_ORG' as const,
        setting: 'zohoDeskPriorities',
        detail:
          `Η προτεραιότητα "${mapping.key}" δείχνει στην τιμή ` +
          `"${mapping.zohoPriority}", που δεν ανήκει στο picklist "priority" ` +
          `του οργανισμού "${orgId}". Επιτρεπτές τιμές: ${allowed.join(', ')}.`,
      }));
  }

  private async view(snapshot: SettingsSnapshot): Promise<SettingsView> {
    const readiness = await this.readiness.check();

    return {
      values: valuesOf(snapshot),
      version: snapshot.version,
      resolvedFrom: Object.fromEntries(
        SETTING_KEYS.map((key) => [key, snapshot.resolvedFrom[key]]),
      ),
      ready: readiness.ready,
      problems: readiness.problems,
    };
  }
}

/**
 * Οι **γνωστές** ρυθμίσεις ενός snapshot, χωρίς τα `version`/`resolvedFrom`
 * και χωρίς ό,τι άλλο τυχόν κουβαλά. Whitelist, όχι αφαίρεση: μια μελλοντική
 * προσθήκη πεδίου στο snapshot δεν μπορεί να διαρρεύσει από εδώ.
 */
function valuesOf(snapshot: SettingsSnapshot): Record<string, unknown> {
  const source = snapshot as unknown as Record<string, unknown>;
  const values: Record<string, unknown> = {};

  for (const key of SETTING_KEYS) {
    if (source[key] !== undefined) {
      values[key] = source[key];
    }
  }

  return values;
}

/** Αγγίζει το PUT κάποια από τις τρεις ρυθμίσεις αυτής της έκβασης; */
function touchesOutcome(
  touched: readonly SettingKey[],
  outcome: DispositionOutcome,
): boolean {
  const targets = DISPOSITION_TARGETS[outcome];
  return (
    touched.includes(targets.disposition) ||
    touched.includes(targets.folder) ||
    touched.includes(targets.label)
  );
}

function isSettingKey(key: string): key is SettingKey {
  return (SETTING_KEYS as readonly string[]).includes(key);
}

/** Κενό string = απούσα τιμή (ίδιος κανόνας με το `requireSetting`, T28). */
function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * Οι γραμμές της αντιστοίχισης τμημάτων του υποψήφιου snapshot. Η τιμή έχει
 * ήδη περάσει από το zod (είτε ως input του PUT είτε ως αποθηκευμένη τιμή),
 * αλλά ο έλεγχος επαναλαμβάνεται εδώ: ένα snapshot που γράφτηκε από παλιότερη
 * έκδοση δεν επιτρέπεται να ρίξει το PUT με TypeError.
 */
function departmentMappingsOf(value: unknown): DepartmentMapping[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return (value as unknown[]).filter(isDepartmentMapping);
}

function isDepartmentMapping(value: unknown): value is DepartmentMapping {
  const entry = value as Partial<DepartmentMapping> | null | undefined;
  return (
    typeof entry?.key === 'string' &&
    typeof entry.zohoDepartmentId === 'string' &&
    entry.zohoDepartmentId.trim() !== ''
  );
}

/** Οι γραμμές των προτεραιοτήτων — ίδιο μοτίβο με τα τμήματα (D31). */
function priorityMappingsOf(value: unknown): PriorityMapping[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return (value as unknown[]).filter(isPriorityMapping);
}

function isPriorityMapping(value: unknown): value is PriorityMapping {
  const entry = value as Partial<PriorityMapping> | null | undefined;
  return (
    typeof entry?.key === 'string' &&
    typeof entry.zohoPriority === 'string' &&
    entry.zohoPriority.trim() !== ''
  );
}

/** Τα διαθέσιμα τμήματα, όπως τα δείχνει το μήνυμα σφάλματος στη φόρμα. */
function describeDepartments(
  departments: readonly { id: string; name: string }[],
): string {
  if (departments.length === 0) {
    return 'Ο οργανισμός δεν έχει κανένα ενεργό τμήμα προσβάσιμο από το token.';
  }
  const known = departments
    .map((department) => `${department.name} (${department.id})`)
    .join(', ');
  return `Διαθέσιμα τμήματα: ${known}.`;
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined) {
    return DEFAULT_HISTORY_LIMIT;
  }

  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY_LIMIT) {
    throw new BadRequestException(
      `Η παράμετρος 'limit' πρέπει να είναι ακέραιος από 1 έως ${MAX_HISTORY_LIMIT}.`,
    );
  }

  return limit;
}

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά URL ή σώμα απάντησης. */
function describe(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}
