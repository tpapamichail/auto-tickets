import type {
  DeskDepartmentOption,
  DeskOrganizationOption,
  DeskPriorityOption,
  LlmModelOption,
  LlmModelPricing,
  MailAccountOption,
  MailFolderOption,
  MailLabelOption,
  SettingControlType,
} from '@auto-tickets/shared';
import { defineStore } from 'pinia';
import { ref } from 'vue';

/**
 * Οι επτά λίστες που ανακαλύπτονται ζωντανά (T31, T52, T79) — η **μοναδική**
 * εξαίρεση του D23: εδώ ο άνθρωπος ζητά ρητά φρέσκια λίστα από το
 * Zoho/OpenRouter, μέσα από τη φόρμα ρυθμίσεων.
 */
export type DiscoverySource =
  | 'mailAccounts'
  | 'mailFolders'
  | 'mailLabels'
  | 'deskOrganizations'
  | 'deskDepartments'
  | 'deskPriorities'
  | 'llmModels';

/** Μια επιλογή του select, ανεξάρτητη από το ποια πηγή τη γέννησε. */
export interface DiscoveryOption {
  value: string;
  label: string;
  /** Δευτερεύον κείμενο: email, path, ή ο λόγος που δεν επιλέγεται. */
  hint?: string;
  /** Μόνο για το **βέβαιο** «όχι» — ποτέ για άγνωστη κατάσταση (D19). */
  disabled?: boolean;
}

export type DiscoveryStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface DiscoveryEntry {
  status: DiscoveryStatus;
  options: DiscoveryOption[];
  /** Το μήνυμα του api· η φόρμα το δείχνει και πέφτει σε ελεύθερη εισαγωγή. */
  error: string | null;
}

const IDLE: DiscoveryEntry = { status: 'idle', options: [], error: null };

/** Ό,τι μπαίνει στο ίδιο hint χωρίζεται έτσι — μία σειρά, δύο πληροφορίες. */
const HINT_SEPARATOR = ' · ';

/**
 * Το κόστος ενός μοντέλου σε μία γραμμή, ή `null` όταν δεν το ξέρουμε.
 *
 * ── Τρεις κανόνες ────────────────────────────────────────────────────
 * 1. **Άγνωστο σημαίνει σιωπή.** `pricing: null` δεν γράφει τίποτα: ούτε
 *    «άγνωστο κόστος» (θόρυβος σε κάθε γραμμή), ούτε `$0.00` — που θα ήταν
 *    ψέμα, αφού το μηδέν σημαίνει δωρεάν.
 * 2. **Δωρεάν λέγεται δωρεάν.** Δύο μηδενικά είναι η πιο χρήσιμη πληροφορία
 *    της λίστας· δεν αξίζει να κρύβεται πίσω από `$0.00/M in · $0.00/M out`.
 * 3. **Τρία δεκαδικά κάτω από το δολάριο.** Τα φθηνά μοντέλα κοστίζουν
 *    κλάσματα, και το `$0.06` στρογγυλεμένο σε δύο δεκαδικά εξισώνει το
 *    `0.055` με το `0.06` — ακριβώς εκεί που γίνεται η σύγκριση.
 */
export function formatModelPricing(
  pricing: LlmModelPricing | null,
): string | null {
  if (pricing === null) {
    return null;
  }

  const { promptPerMillionUsd, completionPerMillionUsd } = pricing;

  if (promptPerMillionUsd === 0 && completionPerMillionUsd === 0) {
    return 'δωρεάν';
  }

  return [
    `${usd(promptPerMillionUsd)}/M in`,
    `${usd(completionPerMillionUsd)}/M out`,
  ].join(HINT_SEPARATOR);
}

function usd(value: number): string {
  // Το `< 1` και όχι `<= 0`: το μηδέν γράφεται `$0.00` — δεν έχει κλάσμα να
  // κρύψει, και τρία δεκαδικά μηδενικά μόνο θόρυβο προσθέτουν.
  const decimals = value !== 0 && value < 1 ? 3 : 2;
  return `$${value.toFixed(decimals)}`;
}

interface SourceDefinition {
  path: string;
  /** Το όνομα του query param, όταν η λίστα εξαρτάται από άλλη ρύθμιση. */
  param?: 'accountId' | 'orgId';
  map: (raw: unknown) => DiscoveryOption[];
}

const SOURCES: Record<DiscoverySource, SourceDefinition> = {
  mailAccounts: {
    path: '/api/admin/discovery/mail/accounts',
    map: (raw) =>
      (raw as MailAccountOption[]).map((account) => ({
        value: account.id,
        label: account.name,
        hint: account.primaryEmail,
      })),
  },
  /**
   * Ετικέτα το `path` και όχι το `name`: ο λογαριασμός έχει 227 φακέλους (D15)
   * και δεκάδες από αυτούς λέγονται το ίδιο σε διαφορετικό γονέα.
   */
  mailFolders: {
    path: '/api/admin/discovery/mail/folders',
    param: 'accountId',
    map: (raw) =>
      (raw as MailFolderOption[]).map((folder) => ({
        value: folder.id,
        label: folder.path,
        hint: folder.name,
      })),
  },
  /**
   * Ετικέτες του Zoho Mail (D24). Χωρίς `hint`: η ετικέτα δεν έχει ιεραρχία
   * (`MailLabelOption` δεν κουβαλά `path`), το όνομα είναι όλη η ταυτότητα.
   */
  mailLabels: {
    path: '/api/admin/discovery/mail/labels',
    param: 'accountId',
    map: (raw) =>
      (raw as MailLabelOption[]).map((label) => ({
        value: label.id,
        label: label.name,
      })),
  },
  /**
   * Τα μη προσβάσιμα orgs **δεν** φιλτράρονται: ένα org που λείπει διαβάζεται
   * ως σφάλμα του συστήματος. Απενεργοποιείται μόνο το βέβαιο `403`· το
   * `null` («δεν απαντήσαμε») μένει επιλέξιμο με ένδειξη — D19, μπλοκάρει
   * μόνο το βέβαιο όχι.
   */
  deskOrganizations: {
    path: '/api/admin/discovery/desk/organizations',
    map: (raw) =>
      (raw as DeskOrganizationOption[]).map((organization) => {
        if (organization.accessible === false) {
          return {
            value: organization.id,
            label: organization.name,
            hint: 'το token δεν έχει πρόσβαση σε αυτόν τον οργανισμό',
            disabled: true,
          };
        }
        if (organization.accessible === null) {
          return {
            value: organization.id,
            label: organization.name,
            hint: 'άγνωστη προσβασιμότητα — δεν πήραμε απάντηση',
          };
        }
        return { value: organization.id, label: organization.name };
      }),
  },
  deskDepartments: {
    path: '/api/admin/discovery/desk/departments',
    param: 'orgId',
    map: (raw) =>
      (raw as DeskDepartmentOption[]).map((department) =>
        department.isDefault
          ? {
              value: department.id,
              label: department.name,
              hint: 'προεπιλογή του οργανισμού',
            }
          : { value: department.id, label: department.name },
      ),
  },
  /**
   * Οι επιτρεπτές τιμές του picklist `priority` του org (D31). Καμία `hint`
   * και κανένα ξεχωριστό `id`: το Desk δεν δίνει ταυτότητα στην επιλογή ενός
   * picklist — η ίδια η τιμή είναι και το κλειδί και η ετικέτα, και αυτή
   * ακριβώς η συμβολοσειρά αποθηκεύεται στο `zohoPriority`.
   */
  deskPriorities: {
    path: '/api/admin/discovery/desk/priorities',
    param: 'orgId',
    map: (raw) =>
      (raw as DeskPriorityOption[]).map((priority) => ({
        value: priority.value,
        label: priority.value,
      })),
  },
  /**
   * Ίδιο μοτίβο με τα orgs: όλα ορατά, το ασύμβατο απενεργοποιημένο (D10).
   *
   * Το κόστος **προστίθεται** στο hint — δεν αντικαθιστά την εξήγηση της
   * ασυμβατότητας — και ποτέ δεν απενεργοποιεί επιλογή: μπλοκάρει μόνο η
   * έλλειψη `structured_outputs`, γιατί μόνο αυτή στέλνει κάθε email σε
   * `NEEDS_REVIEW`. Ένα ακριβό μοντέλο είναι απόφαση του χειριστή.
   */
  llmModels: {
    path: '/api/admin/discovery/llm/models',
    map: (raw) =>
      (raw as LlmModelOption[]).map((model) => {
        const price = formatModelPricing(model.pricing);
        const parts = [
          model.supportsStructuredOutputs
            ? null
            : 'δεν υποστηρίζει structured_outputs',
          price,
        ].filter((part): part is string => part !== null);

        return {
          value: model.id,
          label: model.name,
          ...(parts.length > 0 ? { hint: parts.join(HINT_SEPARATOR) } : {}),
          ...(model.supportsStructuredOutputs ? {} : { disabled: true }),
        };
      }),
  },
};

/** Ποια πηγή τροφοδοτεί ποιο control του schema. `null` = δεν είναι select. */
export function discoverySourceOf(
  control: SettingControlType,
): DiscoverySource | null {
  switch (control) {
    case 'account-select':
      return 'mailAccounts';
    case 'folder-select':
      return 'mailFolders';
    case 'label-select':
      return 'mailLabels';
    case 'org-select':
      return 'deskOrganizations';
    case 'department-select':
      return 'deskDepartments';
    case 'model-select':
      return 'llmModels';
    default:
      return null;
  }
}

type Fetcher = (
  request: string,
  options?: { query?: Record<string, string> },
) => Promise<unknown>;

/**
 * Οι λίστες ανακάλυψης της φόρμας ρυθμίσεων (T44).
 *
 * ── Τρεις κανόνες ────────────────────────────────────────────────────
 * 1. **Lazy.** Καμία κλήση πριν χρειαστεί η λίστα. Πέντε endpoints προς Zoho
 *    και OpenRouter σε κάθε άνοιγμα της σελίδας θα ήταν φόρος σε rate limits
 *    για πληροφορία που ο χρήστης ίσως δεν κοιτάξει καθόλου.
 * 2. **Ανά παράμετρο.** Οι φάκελοι ανήκουν σε λογαριασμό και τα τμήματα σε
 *    οργανισμό· αλλαγή του γονέα είναι **άλλη** λίστα, όχι ανανέωση της ίδιας.
 * 3. **Η αποτυχία δεν κλειδώνει τίποτα.** Ούτε τη φόρμα (το πεδίο πέφτει σε
 *    ελεύθερη εισαγωγή με ορατή προειδοποίηση — πνεύμα D19: το `unreachable`
 *    δεν μπλοκάρει), ούτε την ίδια την πηγή: η επόμενη προσπάθεια ξαναρωτά,
 *    γιατί ο χρήστης που μόλις διόρθωσε credentials περιμένει να δουλέψει.
 */
export const useDiscoveryStore = defineStore('discovery', () => {
  const entries = ref<Record<string, DiscoveryEntry>>({});

  function keyOf(source: DiscoverySource, param?: string): string {
    return `${source}:${param ?? ''}`;
  }

  function entry(source: DiscoverySource, param?: string): DiscoveryEntry {
    return entries.value[keyOf(source, param)] ?? IDLE;
  }

  /** Φέρνει τη λίστα μόνο αν δεν την έχουμε ήδη. */
  async function load(
    source: DiscoverySource,
    param?: string,
  ): Promise<void> {
    const current = entry(source, param);
    if (current.status === 'ready' || current.status === 'loading') {
      return;
    }
    await fetchSource(source, param);
  }

  /** Ρητό αίτημα του χρήστη: αγνοεί ό,τι έχουμε και ξαναρωτά. */
  async function refresh(
    source: DiscoverySource,
    param?: string,
  ): Promise<void> {
    await fetchSource(source, param);
  }

  async function fetchSource(
    source: DiscoverySource,
    param?: string,
  ): Promise<void> {
    const definition = SOURCES[source];

    // Χωρίς τον γονέα δεν υπάρχει ερώτηση να γίνει: μια κλήση με κενό
    // `accountId` θα γύριζε άλλου λογαριασμού φακέλους ή σφάλμα — και τα δύο
    // παραπλανητικά. Το πεδίο μένει `idle` και το λέει.
    if (definition.param !== undefined && !param) {
      return;
    }

    const key = keyOf(source, param);
    write(key, { status: 'loading', options: entry(source, param).options, error: null });

    try {
      const raw = await fetcher()(definition.path, {
        query: definition.param !== undefined ? { [definition.param]: param as string } : {},
      });

      write(key, {
        status: 'ready',
        options: definition.map(raw ?? []),
        error: null,
      });
    } catch (error) {
      write(key, {
        status: 'error',
        options: [],
        error: describeError(error),
      });
    }
  }

  function write(key: string, value: DiscoveryEntry): void {
    entries.value = { ...entries.value, [key]: value };
  }

  return { entries, entry, load, refresh };
});

function fetcher(): Fetcher {
  const candidate = (globalThis as { $fetch?: Fetcher }).$fetch;

  if (typeof candidate !== 'function') {
    throw new Error('Το $fetch δεν είναι διαθέσιμο σε αυτό το περιβάλλον.');
  }

  return candidate;
}

/**
 * Το `502` του discovery controller κουβαλά ήδη ελληνικό μήνυμα που λέει ποιο
 * σύστημα δεν απάντησε και τι να ελέγξει ο χρήστης — δεν το ξαναγράφουμε.
 */
function describeError(error: unknown): string {
  const body = (error as { data?: unknown } | null)?.data as
    | { message?: unknown }
    | undefined;

  if (typeof body?.message === 'string' && body.message !== '') {
    return body.message;
  }

  return error instanceof Error ? error.message : 'άγνωστο σφάλμα';
}
