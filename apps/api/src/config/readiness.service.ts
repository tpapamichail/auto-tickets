import { Injectable, Logger } from '@nestjs/common';
import type {
  ReadinessProblem,
  ReadinessProblemCode,
} from '@auto-tickets/shared';

import { OpenRouterClient } from '../classification/llm/openrouter.client';
import { MetricsService } from '../metrics/metrics.service';
import { ZohoMailClient } from '../zoho/mail/zoho-mail.client';
import type { MailFolderSettings } from '../zoho/mail/zoho-mail.client';
import { SETTINGS_DEFINITION } from './settings.schema';
import type { SettingKey } from './settings.schema';
import { SettingsService } from './settings.service';
import {
  DISPOSITION_OUTCOMES,
  DISPOSITION_TARGETS,
  describeMissingDispositionTarget,
  dispositionOf,
  dispositionUsesFolder,
  isConfigured,
  missingDispositionTargets,
  missingRequiredKeys,
} from './settings.types';
import type {
  ConfiguredSettingsSnapshot,
  SettingsSnapshot,
} from './settings.types';

/**
 * Το `ReadinessProblem` και ο κωδικός του ζουν στο `@auto-tickets/shared` (T41)
 * — ταξιδεύουν στο `problems` του `GET /admin/settings` και στο
 * `/health/ready`, άρα τα διαβάζει και το UI.
 *
 * Το `DEPARTMENT_NOT_IN_ORG` δηλώνεται εκεί αλλά **δεν παράγεται από το
 * readiness**: ο έλεγχος «ανήκει το τμήμα στον οργανισμό;» γίνεται πριν την
 * αποθήκευση (T31), όπου υπάρχει η υποψήφια τιμή και ο χρήστης που μπορεί να
 * τη διορθώσει. Ο τύπος είναι κοινός ώστε το UI να μιλά μία γλώσσα.
 */
export type { ReadinessProblem, ReadinessProblemCode };

export interface ReadinessResult {
  readonly ready: boolean;
  readonly problems: readonly ReadinessProblem[];
}

/**
 * Όσο ζει και το snapshot των ρυθμίσεων (D17). Οι έλεγχοι 2 και 3 είναι
 * δικτυακές κλήσεις: χωρίς cache ο poller θα τις έκανε κάθε 90'' και ο worker
 * μία φορά ανά job, για μια απάντηση που αλλάζει μόνο όταν αλλάξουν οι
 * ρυθμίσεις.
 */
export const READINESS_CACHE_TTL_MS = 30_000;

interface CachedReadiness {
  readonly result: ReadinessResult;
  readonly expiresAt: number;
  /** Το version των ρυθμίσεων πάνω στο οποίο βγήκε αυτό το αποτέλεσμα. */
  readonly version: number;
}

/**
 * Το ένα σημείο που ξέρει αν το σύστημα είναι ρυθμισμένο (D18).
 *
 * ── Γιατί υπάρχει ───────────────────────────────────────────────────
 * Μέχρι το D18 οι έλεγχοι του D10 (μοντέλο με `structured_outputs`) και του
 * D15 (υπαρκτά folder IDs) κρασάριζαν το boot. Με τις ρυθμίσεις στη βάση αυτό
 * γίνεται deadlock: η εφαρμογή δεν σηκώνεται για να σερβίρει το API που θα
 * διόρθωνε τη ρύθμιση που την εμποδίζει να σηκωθεί. Οι έλεγχοι **δεν
 * καταργήθηκαν** — ζουν ως μέθοδοι στους clients και καλούνται από εδώ (και,
 * στο T31, πριν την αποθήκευση). Ένας έλεγχος, τρεις καταναλωτές.
 *
 * ── Σειρά και πρόωρος τερματισμός ───────────────────────────────────
 * 1. Υποχρεωτικές ρυθμίσεις → `MISSING_SETTING`.
 * 2. Προορισμοί ανά έκβαση (D24) → `DISPOSITION_TARGET_MISSING`.
 * 3. Φάκελοι (αν `zohoVerifyFoldersOnBoot`) → `FOLDER_NOT_FOUND`.
 * 4. Μοντέλο (αν `openRouterVerifyModelOnBoot`) → `MODEL_UNSUPPORTED`.
 *
 * Σταματά στην **πρώτη ομάδα** που αποτυγχάνει: χωρίς αυτό θα χτυπούσαμε το
 * Zoho με κενό accountId, δηλαδή θα παράγαμε ένα δεύτερο, παραπλανητικό
 * σφάλμα για την ίδια αιτία.
 *
 * ── Δεν πετά ποτέ ───────────────────────────────────────────────────
 * Κάθε αποτυχία —δικτύου, ρυθμίσεων ή απρόβλεπτη— γίνεται `problem`. Ένα
 * exception εδώ θα έκανε το `/health/ready` να απαντήσει 500 («η υπηρεσία
 * έσπασε») αντί για 503 με ρητή αιτία («λείπει αυτή η ρύθμιση»), δηλαδή θα
 * κατέστρεφε ακριβώς το αντίμετρο που το D18 βάζει απέναντι στην απώλεια του
 * fail-fast.
 */
@Injectable()
export class ReadinessService {
  private readonly logger = new Logger(ReadinessService.name);

  private cached: CachedReadiness | null = null;

  /** Ο έλεγχος που τρέχει τώρα — ένα mutex, όπως στον `SettingsService`. */
  private inFlight: Promise<ReadinessResult> | null = null;

  /** Η τελευταία κατάσταση που λογαρίστηκε — τα logs γράφουν σε μεταβάσεις. */
  private lastReported: boolean | null = null;

  constructor(
    private readonly settings: SettingsService,
    private readonly mail: ZohoMailClient,
    private readonly openRouter: OpenRouterClient,
    private readonly metrics: MetricsService,
  ) {}

  /**
   * Η πλήρης εικόνα: είμαστε ρυθμισμένοι, και αν όχι, τι λείπει ακριβώς.
   *
   * Το αποτέλεσμα είναι cached για `READINESS_CACHE_TTL_MS` **και** δεμένο με
   * το version των ρυθμίσεων: μια εγγραφή από το API αλλάζει το version, οπότε
   * το gate αίρεται στην αμέσως επόμενη κλήση — χωρίς αναμονή TTL και χωρίς
   * restart, όπως απαιτεί το D18.
   */
  async check(): Promise<ReadinessResult> {
    let snapshot: SettingsSnapshot;

    try {
      snapshot = await this.settings.snapshot();
    } catch (error) {
      // Ο `SettingsService` επιστρέφει το τελευταίο γνωστό snapshot ακόμη κι
      // όταν η Mongo δεν απαντά· αν παρ' όλα αυτά φτάσουμε εδώ, δεν ξέρουμε
      // **καμία** ρύθμιση — και αυτό δεν επιτρέπεται να γίνει exception.
      return this.publish({
        ready: false,
        problems: [
          {
            code: 'MISSING_SETTING',
            setting: '(άγνωστη)',
            detail:
              'Οι ρυθμίσεις δεν διαβάστηκαν καθόλου ' +
              `(${describe(error)}) — το σύστημα δεν μπορεί να θεωρηθεί ρυθμισμένο.`,
          },
        ],
      });
    }

    const cached = this.cached;
    if (
      cached !== null &&
      cached.version === snapshot.version &&
      cached.expiresAt > Date.now()
    ) {
      return cached.result;
    }

    // Ο έλεγχος και η ανάθεση γίνονται **σύγχρονα**, χωρίς ενδιάμεσο `await`:
    // αλλιώς ένα burst από jobs θα έκανε τις ίδιες δικτυακές κλήσεις παράλληλα.
    if (this.inFlight !== null) {
      return this.inFlight;
    }

    const inFlight = this.run(snapshot).finally(() => {
      if (this.inFlight === inFlight) {
        this.inFlight = null;
      }
    });

    this.inFlight = inFlight;
    return inFlight;
  }

  /** Φθηνή απάντηση για τα gates του poller και του worker. */
  async isReady(): Promise<boolean> {
    return (await this.check()).ready;
  }

  /**
   * Πετά το cached αποτέλεσμα. Το καλεί όποιος **ξέρει** ότι κάτι άλλαξε (T31,
   * μετά την αποθήκευση ρυθμίσεων) — η αυτόματη ακύρωση με το version καλύπτει
   * ούτως ή άλλως την περίπτωση, αλλά χωρίς να απαιτεί ένα ακόμη TTL παράθυρο
   * όταν αλλάζει κάτι εκτός βάσης (π.χ. δημιουργήθηκε ο φάκελος στο Zoho).
   */
  invalidate(): void {
    this.cached = null;
  }

  private async run(snapshot: SettingsSnapshot): Promise<ReadinessResult> {
    const problems = await this.collect(snapshot);
    const result: ReadinessResult = {
      ready: problems.length === 0,
      problems,
    };

    this.cached = {
      result,
      expiresAt: Date.now() + READINESS_CACHE_TTL_MS,
      version: snapshot.version,
    };

    return this.publish(result);
  }

  private async collect(
    snapshot: SettingsSnapshot,
  ): Promise<ReadinessProblem[]> {
    // 1. Ρυθμίσεις που λείπουν. Ο type guard δίνει ταυτόχρονα την εγγύηση στον
    //    compiler ότι από εδώ και κάτω κάθε υποχρεωτική τιμή υπάρχει.
    if (!isConfigured(snapshot)) {
      return missingRequiredKeys(snapshot).map((key) => ({
        code: 'MISSING_SETTING' as const,
        setting: key,
        detail:
          `Η υποχρεωτική ρύθμιση "${key}" (${envOf(key)}) δεν έχει οριστεί — ` +
          'όρισέ την από το API ρυθμίσεων ή στο .env.',
      }));
    }

    // 2. Προορισμοί ανά έκβαση (D24): χωρίς προορισμό δεν έχει νόημα να
    //    ρωτήσουμε το Zoho αν υπάρχει ο φάκελος.
    const targetProblems = this.checkDispositionTargets(snapshot);
    if (targetProblems.length > 0) {
      return targetProblems;
    }

    // 3. Φάκελοι (D15/D16).
    const folderProblems = await this.checkFolders(snapshot);
    if (folderProblems.length > 0) {
      return folderProblems;
    }

    // 4. Μοντέλο (D10).
    return this.checkModel(snapshot);
  }

  /**
   * «Έχει κάθε έκβαση ό,τι ζητά το disposition της;» (D24).
   *
   * Τοπικός έλεγχος, καμία κλήση: αυτό που αντικατέστησε το `required: true`
   * των τριών φακέλων-προορισμών. Η ύπαρξη της **ετικέτας** δεν ελέγχεται —
   * λείπει το scope ανάγνωσης (D24), και ένα gate που κλείνει επειδή δεν
   * μπορούμε να ρωτήσουμε είναι χειρότερο από κανένα gate.
   */
  private checkDispositionTargets(
    snapshot: ConfiguredSettingsSnapshot,
  ): ReadinessProblem[] {
    return missingDispositionTargets(snapshot).map((target) => ({
      code: 'DISPOSITION_TARGET_MISSING' as const,
      setting: target.key,
      detail: describeMissingDispositionTarget(snapshot, target),
    }));
  }

  private async checkFolders(
    snapshot: ConfiguredSettingsSnapshot,
  ): Promise<ReadinessProblem[]> {
    if (!snapshot.zohoVerifyFoldersOnBoot) {
      return [];
    }

    const verification = await this.attempt(
      () => this.mail.verifyFolders(foldersInUse(snapshot)),
      (detail) => ({
        ok: false as const,
        reason: 'unreachable' as const,
        detail,
      }),
      'Ο έλεγχος φακέλων',
    );

    if (verification.ok) {
      return [];
    }

    const keys: readonly SettingKey[] =
      verification.reason === 'missing'
        ? verification.missing
        : // Δεν ξέρουμε ποιο id φταίει — φταίει η πρόσβαση στον λογαριασμό.
          ['zohoMailAccountId'];

    return keys.map((key) => ({
      code: 'FOLDER_NOT_FOUND' as const,
      setting: key,
      detail: verification.detail,
    }));
  }

  private async checkModel(
    snapshot: ConfiguredSettingsSnapshot,
  ): Promise<ReadinessProblem[]> {
    if (!snapshot.openRouterVerifyModelOnBoot) {
      return [];
    }

    const verification = await this.attempt(
      () =>
        this.openRouter.verifyModelSupportsStructuredOutputs(
          snapshot.openRouterModel,
        ),
      (detail) => ({
        supported: false as const,
        reason: 'unreachable' as const,
        detail,
      }),
      'Ο έλεγχος μοντέλου',
    );

    if (verification.supported) {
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
   * Οι clients υπόσχονται ότι δεν πετούν· αυτό είναι το δίχτυ για ό,τι δεν
   * προβλέψαμε (π.χ. σφάλμα σειριοποίησης). Το `check()` **δεν πετά ποτέ**.
   */
  private async attempt<T>(
    call: () => Promise<T>,
    onError: (detail: string) => T,
    label: string,
  ): Promise<T> {
    try {
      return await call();
    } catch (error) {
      return onError(
        `${label} απέτυχε απρόσμενα (${describe(error)}) — ` +
          'το σύστημα δεν μπορεί να θεωρηθεί ρυθμισμένο.',
      );
    }
  }

  /** Μετρικές πάντα, log μόνο σε **μετάβαση** κατάστασης. */
  private publish(result: ReadinessResult): ReadinessResult {
    this.metrics.setSettingsReady(result.ready);
    for (const problem of result.problems) {
      this.metrics.recordSettingsProblem(problem.code);
    }

    if (this.lastReported !== result.ready) {
      this.lastReported = result.ready;

      if (result.ready) {
        this.logger.log(
          'Οι ρυθμίσεις είναι πλήρεις — το σύστημα βγαίνει από την κατάσταση UNCONFIGURED.',
        );
      } else {
        this.logger.warn(
          'Κατάσταση UNCONFIGURED: ' +
            result.problems
              .map((problem) => `${problem.code}:${problem.setting}`)
              .join(', ') +
            '. Δες /health/ready για λεπτομέρειες.',
        );
      }
    }

    return result;
  }
}

/**
 * Οι φάκελοι που **χρησιμοποιούνται**: το inbox πάντα (ο poller δεν έχει τι
 * να σαρώσει χωρίς αυτόν) και οι προορισμοί μόνο όσων εκβάσεων τους ζητούν
 * (D24). Ένα ρυθμισμένο folder id που δεν χρησιμοποιείται δεν επιτρέπεται να
 * κρατά το gate κλειστό επειδή κάποιος έσβησε τον φάκελο.
 */
function foldersInUse(
  snapshot: ConfiguredSettingsSnapshot,
): MailFolderSettings {
  const values = snapshot as unknown as Record<string, unknown>;
  const folders: Record<string, string> = {
    zohoMailAccountId: snapshot.zohoMailAccountId,
    zohoMailInboxFolderId: snapshot.zohoMailInboxFolderId,
  };

  for (const outcome of DISPOSITION_OUTCOMES) {
    if (!dispositionUsesFolder(dispositionOf(snapshot, outcome))) {
      continue;
    }
    const key = DISPOSITION_TARGETS[outcome].folder;
    const value = values[key];
    if (typeof value === 'string' && value.trim() !== '') {
      folders[key] = value;
    }
  }

  return folders;
}

/** `ZOHO_MAIL_ACCOUNT_ID` για το `zohoMailAccountId` — και τα δύο ονόματα. */
function envOf(key: SettingKey): string {
  return SETTINGS_DEFINITION[key].env;
}

/** Ποτέ το μήνυμα του σφάλματος: μπορεί να κουβαλά connection string ή URL. */
function describe(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown_error';
}
