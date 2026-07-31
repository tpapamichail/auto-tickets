import { envSchema } from './env.schema';
import {
  ENV_TO_SETTING,
  REQUIRED_SETTINGS,
  SETTINGS_DEFAULTS,
  SETTINGS_DEFINITION,
  SETTINGS_FORM_SCHEMA,
  SETTING_KEYS,
  readSettingsFromEnv,
  settingsSchema,
} from './settings.schema';
import type {
  DepartmentMapping,
  PriorityMapping,
  SkippedRule,
} from './settings.schema';

/** Πλήρες, έγκυρο σετ λειτουργικών ρυθμίσεων — η βάση κάθε test. */
function validSettings(): Record<string, unknown> {
  return {
    zohoMailAccountId: 'mail-account-id',
    zohoMailInboxFolderId: 'inbox-folder-id',
    zohoMailReviewFolderId: 'review-folder-id',
    zohoMailTicketedFolderId: 'ticketed-folder-id',
    zohoMailSkippedFolderId: 'skipped-folder-id',
    zohoDeskOrgId: 'desk-org-id',
    zohoDeskDefaultDepartmentId: 'default-department-id',
    openRouterModel: 'anthropic/claude-3.5-sonnet',
  };
}

function messagesFor(input: Record<string, unknown>, key: string): string[] {
  const result = settingsSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues
    .filter((issue) => issue.path[0] === key)
    .map((issue) => issue.message);
}

describe('settingsSchema', () => {
  it('δέχεται πλήρες σετ και συμπληρώνει τα defaults', () => {
    const result = settingsSchema.parse(validSettings());

    expect(result.pollPageSize).toBe(50);
    expect(result.pollIntervalSeconds).toBe(90);
    expect(result.shadowMode).toBe(true);
    expect(result.pollerEnabled).toBe(true);
    expect(result.llmSupportConfidenceThreshold).toBe(0.75);
    expect(result.llmNotSupportConfidenceThreshold).toBe(0.85);
    expect(result.openRouterAppTitle).toBe('zoho-triage');
    expect(result.openRouterAppUrl).toBeUndefined();
    expect(result.blockedDomains).toEqual([]);
    expect(result.dropSenders).toEqual([
      'noreply@',
      'no-reply@',
      'mailer-daemon@',
      'postmaster@',
      'bounce@',
    ]);
  });

  it('απορρίπτει με ελληνικό μήνυμα όταν λείπει υποχρεωτική ρύθμιση', () => {
    const input = validSettings();
    delete input.zohoMailInboxFolderId;

    expect(messagesFor(input, 'zohoMailInboxFolderId')).toEqual([
      'είναι υποχρεωτικό πεδίο',
    ]);
  });

  it('απορρίπτει με ελληνικό μήνυμα κενή υποχρεωτική ρύθμιση', () => {
    const input = { ...validSettings(), zohoDeskOrgId: '' };

    expect(messagesFor(input, 'zohoDeskOrgId')).toEqual([
      'είναι υποχρεωτικό πεδίο',
    ]);
  });

  it('απορρίπτει threshold εκτός του 0–1 με ελληνικό μήνυμα', () => {
    expect(
      messagesFor(
        { ...validSettings(), llmSupportConfidenceThreshold: 1.5 },
        'llmSupportConfidenceThreshold',
      ),
    ).toEqual(['πρέπει να είναι μεταξύ 0 και 1']);

    expect(
      messagesFor(
        { ...validSettings(), llmNotSupportConfidenceThreshold: -0.1 },
        'llmNotSupportConfidenceThreshold',
      ),
    ).toEqual(['πρέπει να είναι μεταξύ 0 και 1']);
  });

  it('απορρίπτει αρνητικό pollPageSize με ελληνικό μήνυμα', () => {
    expect(
      messagesFor({ ...validSettings(), pollPageSize: -5 }, 'pollPageSize'),
    ).toEqual(['πρέπει να είναι θετικός αριθμός']);
  });

  it('απορρίπτει μη ακέραιο pollPageSize', () => {
    expect(
      messagesFor({ ...validSettings(), pollPageSize: 12.5 }, 'pollPageSize'),
    ).toEqual(['πρέπει να είναι ακέραιος']);
  });

  it('δέχεται μηδέν στο pollOverlapMinutes αλλά όχι αρνητικό', () => {
    expect(
      settingsSchema.parse({ ...validSettings(), pollOverlapMinutes: 0 })
        .pollOverlapMinutes,
    ).toBe(0);
    expect(
      messagesFor(
        { ...validSettings(), pollOverlapMinutes: -1 },
        'pollOverlapMinutes',
      ),
    ).toEqual(['δεν μπορεί να είναι αρνητικός']);
  });

  it('απορρίπτει άκυρο openRouterAppUrl με ελληνικό μήνυμα', () => {
    expect(
      messagesFor(
        { ...validSettings(), openRouterAppUrl: 'not-a-url' },
        'openRouterAppUrl',
      ),
    ).toEqual(['πρέπει να είναι έγκυρο URL']);
  });

  it('απορρίπτει μη-boolean σε boolean ρύθμιση με ελληνικό μήνυμα', () => {
    expect(
      messagesFor({ ...validSettings(), shadowMode: 'yes' }, 'shadowMode'),
    ).toEqual(['πρέπει να είναι true ή false']);
  });

  it('δέχεται λίστες ως string[] και τις κανονικοποιεί', () => {
    const result = settingsSchema.parse({
      ...validSettings(),
      blockedDomains: [' Blocked-A.com ', '', 'BLOCKED-b.com'],
    });

    expect(result.blockedDomains).toEqual(['blocked-a.com', 'blocked-b.com']);
  });

  it('απορρίπτει comma-separated string σε λίστα — το API στέλνει array', () => {
    expect(
      messagesFor(
        { ...validSettings(), dropSenders: 'noreply@,bounce@' },
        'dropSenders',
      ),
    ).toEqual(['πρέπει να είναι λίστα από κείμενα']);
  });

  it('απαριθμεί όλα τα λάθη μαζί, όχι μόνο το πρώτο', () => {
    const input = validSettings();
    delete input.openRouterModel;
    const result = settingsSchema.safeParse({
      ...input,
      pollPageSize: 0,
      llmSupportConfidenceThreshold: 2,
    });

    expect(result.success).toBe(false);
    const paths = result.success
      ? []
      : result.error.issues.map((issue) => issue.path.join('.'));
    expect(paths).toEqual(
      expect.arrayContaining([
        'openRouterModel',
        'pollPageSize',
        'llmSupportConfidenceThreshold',
      ]),
    );
  });
});

/**
 * T37: η δυναμική λίστα τμημάτων. Είναι δεδομένα, όχι κώδικας — αλλάζει χωρίς
 * deploy — αλλά ταξιδεύει προς το μοντέλο (T38) και προς το Zoho (T39), οπότε
 * το σχήμα της είναι το μόνο σημείο που μπορεί να την κρατήσει συνεπή.
 */
describe('zohoDeskDepartments — αντιστοίχιση τμημάτων', () => {
  const SALES = {
    key: 'sales',
    label: 'Πωλήσεις',
    description: 'Ερωτήσεις για τιμές, πακέτα και νέες παραγγελίες.',
    zohoDepartmentId: 'DEP-1',
  };
  const TECH = {
    key: 'tech',
    label: 'Τεχνικό',
    description: 'Βλάβες, downtime, DNS και ό,τι απαιτεί τεχνική παρέμβαση.',
    zohoDepartmentId: 'DEP-2',
  };

  const withDepartments = (departments: unknown) => ({
    ...validSettings(),
    zohoDeskDepartments: departments,
  });

  const messages = (departments: unknown): string[] =>
    messagesFor(withDepartments(departments), 'zohoDeskDepartments');

  it('δέχεται λίστα δύο τμημάτων αυτούσια', () => {
    const result = settingsSchema.parse(withDepartments([SALES, TECH]));

    // Η ανάθεση είναι και έλεγχος τύπου: το `DepartmentMapping` που
    // καταναλώνουν τα T38/T39 δεν επιτρέπεται να αποκλίνει από το schema.
    const departments: DepartmentMapping[] = result.zohoDeskDepartments;

    expect(departments).toEqual([SALES, TECH]);
  });

  it('η απουσία του κλειδιού δίνει κενή λίστα, όχι undefined', () => {
    const result = settingsSchema.parse(validSettings());

    expect(result.zohoDeskDepartments).toEqual([]);
    expect(SETTINGS_DEFAULTS.zohoDeskDepartments).toEqual([]);
  });

  it('δέχεται ρητή κενή λίστα — «κανένα τμήμα» είναι έγκυρη επιλογή', () => {
    expect(
      settingsSchema.parse(withDepartments([])).zohoDeskDepartments,
    ).toEqual([]);
  });

  it('απορρίπτει διπλό key με ελληνικό μήνυμα', () => {
    expect(messages([SALES, { ...TECH, key: 'sales' }])).toEqual([
      'τα key των τμημάτων πρέπει να είναι μοναδικά',
    ]);
  });

  it('δέχεται δύο τμήματα που δείχνουν στο ίδιο Zoho department', () => {
    const result = settingsSchema.parse(
      withDepartments([SALES, { ...TECH, zohoDepartmentId: 'DEP-1' }]),
    );

    expect(result.zohoDeskDepartments).toHaveLength(2);
  });

  it('απορρίπτει κενή περιγραφή — χωρίς αυτήν το LLM δεν έχει βάση να επιλέξει', () => {
    expect(messages([{ ...SALES, description: '' }])).toEqual([
      'η περιγραφή του τμήματος είναι υποχρεωτική',
    ]);
    expect(
      messages([{ key: 'sales', label: 'Πωλήσεις', zohoDepartmentId: 'D' }]),
    ).toEqual(['η περιγραφή του τμήματος είναι υποχρεωτική']);
  });

  it.each([
    ['κεφαλαία', 'Sales'],
    ['κενά', 'sales team'],
    ['αρχικό ψηφίο', '2sales'],
    ['ελληνικά', 'πωλήσεις'],
    ['κενό', ''],
  ])('απορρίπτει άκυρη μορφή key (%s)', (_case, key) => {
    expect(messages([{ ...SALES, key }])).toEqual([
      'το key πρέπει να ξεκινά με πεζό λατινικό γράμμα και να περιέχει μόνο πεζά, ψηφία, - ή _',
    ]);
  });

  it('απορρίπτει key πάνω από 32 χαρακτήρες', () => {
    expect(messages([{ ...SALES, key: 'a'.repeat(33) }])).toEqual([
      'το key δεν μπορεί να ξεπερνά τους 32 χαρακτήρες',
    ]);
  });

  it('απορρίπτει κενό label και label πάνω από 60 χαρακτήρες', () => {
    expect(messages([{ ...SALES, label: '' }])).toEqual([
      'το όνομα του τμήματος είναι υποχρεωτικό',
    ]);
    expect(messages([{ ...SALES, label: 'α'.repeat(61) }])).toEqual([
      'το όνομα του τμήματος δεν μπορεί να ξεπερνά τους 60 χαρακτήρες',
    ]);
  });

  it('απορρίπτει περιγραφή πάνω από 200 χαρακτήρες', () => {
    expect(messages([{ ...SALES, description: 'α'.repeat(201) }])).toEqual([
      'η περιγραφή του τμήματος δεν μπορεί να ξεπερνά τους 200 χαρακτήρες',
    ]);
  });

  it('απορρίπτει κενό zohoDepartmentId', () => {
    expect(messages([{ ...SALES, zohoDepartmentId: '' }])).toEqual([
      'το id του τμήματος στο Zoho Desk είναι υποχρεωτικό',
    ]);
  });

  it('απορρίπτει πάνω από 20 τμήματα', () => {
    const many = Array.from({ length: 21 }, (_value, index) => ({
      ...SALES,
      key: `dept-${index}`,
    }));

    expect(messages(many)).toEqual([
      'δεν μπορούν να οριστούν πάνω από 20 τμήματα',
    ]);
  });

  it('απορρίπτει ό,τι δεν είναι λίστα', () => {
    expect(messages('sales,tech')).toEqual([
      'πρέπει να είναι λίστα από τμήματα',
    ]);
  });
});

/**
 * D31 (αναθεώρηση του D13): η δυναμική λίστα προτεραιοτήτων. Ίδιο μοτίβο
 * δεδομένων με το `zohoDeskDepartments` (D20) — το `zohoPriority` όμως είναι
 * **ελεύθερο κείμενο**, όχι enum: δεν ξέρουμε τι picklist έχει το org του
 * πελάτη. Το ζωντανό validation «ανήκει στο picklist» είναι δουλειά του T76.
 */
describe('zohoDeskPriorities — αντιστοίχιση προτεραιοτήτων (D31)', () => {
  const URGENT: PriorityMapping = {
    key: 'urgent',
    label: 'Επείγον',
    description: 'Πλήρης διακοπή υπηρεσίας ή απώλεια δεδομένων.',
    zohoPriority: 'High',
  };
  const ROUTINE: PriorityMapping = {
    key: 'routine',
    label: 'Συνήθης',
    description: 'Ερωτήσεις χωρίς επείγοντα χαρακτήρα.',
    zohoPriority: 'Normal',
  };
  const FOLLOW_UP: PriorityMapping = {
    key: 'follow-up',
    label: 'Παρακολούθηση',
    description: 'Χρειάζεται συνέχεια αλλά όχι άμεση ενέργεια.',
    zohoPriority: 'Medium',
  };

  const withPriorities = (priorities: unknown) => ({
    ...validSettings(),
    zohoDeskPriorities: priorities,
  });

  const messages = (priorities: unknown): string[] =>
    messagesFor(withPriorities(priorities), 'zohoDeskPriorities');

  it('δέχεται λίστα τριών προτεραιοτήτων αυτούσια', () => {
    const result = settingsSchema.parse(
      withPriorities([URGENT, ROUTINE, FOLLOW_UP]),
    );

    // Η ανάθεση είναι και έλεγχος τύπου: το `PriorityMapping` που θα
    // καταναλώσουν τα T77/T78 δεν επιτρέπεται να αποκλίνει από το schema.
    const priorities: PriorityMapping[] = result.zohoDeskPriorities;

    expect(priorities).toEqual([URGENT, ROUTINE, FOLLOW_UP]);
  });

  it('η απουσία του κλειδιού δίνει κενή λίστα, όχι undefined', () => {
    const result = settingsSchema.parse(validSettings());

    expect(result.zohoDeskPriorities).toEqual([]);
    expect(SETTINGS_DEFAULTS.zohoDeskPriorities).toEqual([]);
  });

  it('δέχεται ρητή κενή λίστα — «όπως πριν» (D13) είναι έγκυρη επιλογή', () => {
    expect(
      settingsSchema.parse(withPriorities([])).zohoDeskPriorities,
    ).toEqual([]);
  });

  it('απορρίπτει διπλό key με ελληνικό μήνυμα', () => {
    expect(messages([URGENT, { ...ROUTINE, key: 'urgent' }])).toEqual([
      'τα key των προτεραιοτήτων πρέπει να είναι μοναδικά',
    ]);
  });

  it('δέχεται δύο key που δείχνουν στην ίδια τιμή του Desk', () => {
    const result = settingsSchema.parse(
      withPriorities([URGENT, { ...ROUTINE, zohoPriority: 'High' }]),
    );

    expect(result.zohoDeskPriorities).toHaveLength(2);
  });

  it('απορρίπτει κενή περιγραφή — χωρίς αυτήν το LLM δεν έχει βάση να επιλέξει', () => {
    expect(messages([{ ...URGENT, description: '' }])).toEqual([
      'η περιγραφή της προτεραιότητας είναι υποχρεωτική',
    ]);
    expect(
      messages([{ key: 'urgent', label: 'Επείγον', zohoPriority: 'High' }]),
    ).toEqual(['η περιγραφή της προτεραιότητας είναι υποχρεωτική']);
  });

  it.each([
    ['κεφαλαία', 'Urgent'],
    ['κενά', 'urgent now'],
    ['αρχικό ψηφίο', '2urgent'],
    ['ελληνικά', 'επείγον'],
    ['κενό', ''],
  ])('απορρίπτει άκυρη μορφή key (%s)', (_case, key) => {
    expect(messages([{ ...URGENT, key }])).toEqual([
      'το key πρέπει να ξεκινά με πεζό λατινικό γράμμα και να περιέχει μόνο πεζά, ψηφία, - ή _',
    ]);
  });

  it('απορρίπτει key πάνω από 32 χαρακτήρες', () => {
    expect(messages([{ ...URGENT, key: 'a'.repeat(33) }])).toEqual([
      'το key δεν μπορεί να ξεπερνά τους 32 χαρακτήρες',
    ]);
  });

  it('απορρίπτει κενό label και label πάνω από 60 χαρακτήρες', () => {
    expect(messages([{ ...URGENT, label: '' }])).toEqual([
      'το όνομα της προτεραιότητας είναι υποχρεωτικό',
    ]);
    expect(messages([{ ...URGENT, label: 'α'.repeat(61) }])).toEqual([
      'το όνομα της προτεραιότητας δεν μπορεί να ξεπερνά τους 60 χαρακτήρες',
    ]);
  });

  it('απορρίπτει περιγραφή πάνω από 200 χαρακτήρες', () => {
    expect(messages([{ ...URGENT, description: 'α'.repeat(201) }])).toEqual([
      'η περιγραφή της προτεραιότητας δεν μπορεί να ξεπερνά τους 200 χαρακτήρες',
    ]);
  });

  it('απορρίπτει κενό zohoPriority', () => {
    expect(messages([{ ...URGENT, zohoPriority: '' }])).toEqual([
      'η τιμή της προτεραιότητας στο Zoho Desk είναι υποχρεωτική',
    ]);
  });

  it('δέχεται ελεύθερο κείμενο στο zohoPriority — δεν ξέρουμε το picklist του πελάτη (D31)', () => {
    const custom = { ...URGENT, zohoPriority: 'Κρίσιμο' };

    expect(settingsSchema.parse(withPriorities([custom])).zohoDeskPriorities).toEqual(
      [custom],
    );
  });

  it('απορρίπτει zohoPriority πάνω από 60 χαρακτήρες', () => {
    expect(messages([{ ...URGENT, zohoPriority: 'a'.repeat(61) }])).toEqual([
      'η τιμή της προτεραιότητας στο Zoho Desk δεν μπορεί να ξεπερνά τους 60 χαρακτήρες',
    ]);
  });

  it('απορρίπτει πάνω από 10 προτεραιότητες', () => {
    const many = Array.from({ length: 11 }, (_value, index) => ({
      ...URGENT,
      key: `priority-${index}`,
    }));

    expect(messages(many)).toEqual([
      'δεν μπορούν να οριστούν πάνω από 10 προτεραιότητες',
    ]);
  });

  it('απορρίπτει ό,τι δεν είναι λίστα', () => {
    expect(messages('urgent')).toEqual([
      'πρέπει να είναι λίστα από προτεραιότητες',
    ]);
  });

  it('δεν είναι υποχρεωτική ρύθμιση', () => {
    expect(REQUIRED_SETTINGS).not.toContain('zohoDeskPriorities');
    expect(SETTINGS_DEFINITION.zohoDeskPriorities.required).toBe(false);
  });

  it('διαβάζει έγκυρο JSON από το env (D17)', () => {
    const { values, issues } = readSettingsFromEnv({
      ZOHO_DESK_PRIORITIES: JSON.stringify([URGENT]),
    });

    expect(issues).toEqual([]);
    expect(values.zohoDeskPriorities).toEqual([URGENT]);
  });

  it('άκυρο JSON στο env γίνεται issue, όχι exception', () => {
    const { values, issues } = readSettingsFromEnv({
      ZOHO_DESK_PRIORITIES: '{όχι JSON',
      POLL_MAX_PAGES: '7',
    });

    expect(values).toEqual({ pollMaxPages: 7 });
    expect(issues).toEqual([
      {
        setting: 'zohoDeskPriorities',
        env: 'ZOHO_DESK_PRIORITIES',
        message: 'πρέπει να είναι λίστα από προτεραιότητες',
      },
    ]);
  });
});

/**
 * D24: η έκβαση δηλώνεται με φάκελο, ετικέτα ή και τα δύο. Το default `'move'`
 * είναι το κλειδί της μετάβασης — κανένα υπάρχον περιβάλλον δεν αλλάζει
 * συμπεριφορά χωρίς ρητή ενέργεια.
 */
describe('disposition ανά έκβαση (D24)', () => {
  const DISPOSITION_KEYS = [
    'zohoMailReviewDisposition',
    'zohoMailTicketedDisposition',
    'zohoMailSkippedDisposition',
  ] as const;

  const LABEL_KEYS = [
    'zohoMailReviewLabelId',
    'zohoMailTicketedLabelId',
    'zohoMailSkippedLabelId',
  ] as const;

  const DESTINATION_FOLDER_KEYS = [
    'zohoMailReviewFolderId',
    'zohoMailTicketedFolderId',
    'zohoMailSkippedFolderId',
  ] as const;

  it.each(DISPOSITION_KEYS)(
    'η απουσία του %s δίνει move, όχι undefined',
    (key) => {
      const parsed = settingsSchema.parse(validSettings()) as Record<
        string,
        unknown
      >;

      expect(parsed[key]).toBe('move');
      expect(SETTINGS_DEFAULTS[key]).toBe('move');
    },
  );

  it.each(DISPOSITION_KEYS)(
    'ρητό label στο %s δεν πέφτει στο default',
    (key) => {
      const parsed = settingsSchema.parse({
        ...validSettings(),
        [key]: 'label',
      }) as Record<string, unknown>;

      expect(parsed[key]).toBe('label');
    },
  );

  it('δέχεται και την τιμή both', () => {
    expect(
      settingsSchema.parse({
        ...validSettings(),
        zohoMailTicketedDisposition: 'both',
      }).zohoMailTicketedDisposition,
    ).toBe('both');
  });

  it.each(DISPOSITION_KEYS)(
    'απορρίπτει άκυρη τιμή του %s με ελληνικό μήνυμα',
    (key) => {
      expect(
        messagesFor({ ...validSettings(), [key]: 'αρχειοθέτηση' }, key),
      ).toEqual(['πρέπει να είναι μία από τις τιμές: move, label, both']);
    },
  );

  it.each(LABEL_KEYS)('το %s είναι προαιρετικό και χωρίς default', (key) => {
    const parsed = settingsSchema.parse(validSettings()) as Record<
      string,
      unknown
    >;

    expect(parsed[key]).toBeUndefined();
    expect(key in SETTINGS_DEFAULTS).toBe(false);
    expect(REQUIRED_SETTINGS).not.toContain(key);
  });

  it.each(LABEL_KEYS)('δέχεται ρητή ετικέτα στο %s', (key) => {
    const parsed = settingsSchema.parse({
      ...validSettings(),
      [key]: 'LBL-1',
    }) as Record<string, unknown>;

    expect(parsed[key]).toBe('LBL-1');
  });

  /**
   * Το `required` είναι type-level εγγύηση, όχι σημαία «υποχρεωτικό αν» (D24):
   * οι τρεις φάκελοι-προορισμοί βγαίνουν από τα `REQUIRED_SETTINGS` και ο
   * έλεγχός τους γίνεται σημασιολογικός.
   */
  it.each(DESTINATION_FOLDER_KEYS)(
    'το %s δεν είναι πια υποχρεωτική ρύθμιση',
    (key) => {
      expect(REQUIRED_SETTINGS).not.toContain(key);
      expect(SETTINGS_DEFINITION[key].required).toBe(false);
    },
  );

  it.each(DESTINATION_FOLDER_KEYS)(
    'το snapshot περνά χωρίς το %s — τον έλεγχο τον κάνει το readiness',
    (key) => {
      const input = validSettings();
      delete input[key];

      expect(settingsSchema.safeParse(input).success).toBe(true);
    },
  );

  /** Ο poller δεν έχει τι να σαρώσει χωρίς αυτόν — καμία disposition δεν τον αφορά. */
  it('ο φάκελος εισερχομένων μένει υποχρεωτικός', () => {
    expect(REQUIRED_SETTINGS).toContain('zohoMailInboxFolderId');

    const input = validSettings();
    delete input.zohoMailInboxFolderId;
    expect(settingsSchema.safeParse(input).success).toBe(false);
  });

  it('το help των φακέλων-προορισμών λέει πότε χρησιμοποιούνται', () => {
    for (const key of DESTINATION_FOLDER_KEYS) {
      expect(SETTINGS_DEFINITION[key].help).toMatch(/move.*both|both.*move/);
    }
  });

  it('δίνει στο UI control κλειστού συνόλου με τις τρεις επιλογές', () => {
    const control = SETTINGS_FORM_SCHEMA.fields.find(
      (field) => field.key === 'zohoMailReviewDisposition',
    )?.control;

    expect(control).toEqual({
      type: 'choice',
      options: [
        { value: 'move', label: expect.any(String) as string },
        { value: 'label', label: expect.any(String) as string },
        { value: 'both', label: expect.any(String) as string },
      ],
    });
  });

  it('δίνει στο UI control ετικέτας για τα label ids', () => {
    for (const key of LABEL_KEYS) {
      expect(
        SETTINGS_FORM_SCHEMA.fields.find((field) => field.key === key)?.control
          .type,
      ).toBe('label-select');
    }
  });

  it('διαβάζει τα νέα κλειδιά και από το env (D17)', () => {
    const { values, issues } = readSettingsFromEnv({
      ZOHO_MAIL_REVIEW_DISPOSITION: 'label',
      ZOHO_MAIL_REVIEW_LABEL_ID: 'LBL-7',
    });

    expect(issues).toEqual([]);
    expect(values.zohoMailReviewDisposition).toBe('label');
    expect(values.zohoMailReviewLabelId).toBe('LBL-7');
  });
});

/**
 * T63/D28: κανόνες τακτοποίησης των SKIPPED. Ίδιο μοτίβο με τα τμήματα (D20) —
 * δεδομένα, όχι κώδικας — αλλά με ένα επιπλέον σημασιολογικό refine ανά
 * κανόνα: η έκβασή του πρέπει να έχει ό,τι το δικό της disposition ζητά.
 */
describe('zohoMailSkippedRules — κανόνες τακτοποίησης SKIPPED (D28)', () => {
  const ADS: SkippedRule = {
    key: 'ads',
    label: 'Διαφημιστικά',
    description: 'Newsletters και προωθητικό υλικό χωρίς αίτημα υποστήριξης.',
    disposition: 'both',
    folderId: 'F-ads',
    labelId: 'LBL-ads',
    markAsRead: true,
  };
  const SCHEDULING: SkippedRule = {
    key: 'scheduling',
    label: 'Προγραμματισμός',
    description: 'Ενημερώσεις συντήρησης χωρίς ανάγκη απάντησης.',
    disposition: 'label',
    labelId: 'LBL-sched',
    markAsRead: false,
  };

  const withRules = (rules: unknown) => ({
    ...validSettings(),
    zohoMailSkippedRules: rules,
  });

  const messages = (rules: unknown): string[] =>
    messagesFor(withRules(rules), 'zohoMailSkippedRules');

  it('η απουσία του κλειδιού δίνει κενή λίστα, όχι undefined', () => {
    const result = settingsSchema.parse(validSettings());

    expect(result.zohoMailSkippedRules).toEqual([]);
    expect(SETTINGS_DEFAULTS.zohoMailSkippedRules).toEqual([]);
  });

  it('δέχεται ρητή κενή λίστα', () => {
    expect(settingsSchema.parse(withRules([])).zohoMailSkippedRules).toEqual(
      [],
    );
  });

  it('δέχεται κανόνα move με folderId', () => {
    const rule: SkippedRule = {
      key: 'ads',
      label: 'Διαφημιστικά',
      description: 'Newsletters.',
      disposition: 'move',
      folderId: 'F-ads',
      markAsRead: false,
    };

    expect(
      settingsSchema.parse(withRules([rule])).zohoMailSkippedRules,
    ).toEqual([rule]);
  });

  it('δέχεται κανόνα label με labelId', () => {
    expect(
      settingsSchema.parse(withRules([SCHEDULING])).zohoMailSkippedRules,
    ).toEqual([SCHEDULING]);
  });

  it('δέχεται κανόνα both με φάκελο και ετικέτα', () => {
    expect(settingsSchema.parse(withRules([ADS])).zohoMailSkippedRules).toEqual(
      [ADS],
    );
  });

  it('δέχεται markAsRead ρητά true και ρητά false', () => {
    const trueRule = settingsSchema.parse(withRules([ADS]))
      .zohoMailSkippedRules[0];
    expect(trueRule.markAsRead).toBe(true);

    const falseRule = settingsSchema.parse(withRules([SCHEDULING]))
      .zohoMailSkippedRules[0];
    expect(falseRule.markAsRead).toBe(false);
  });

  it('markAsRead απόν γίνεται false', () => {
    const rule: Record<string, unknown> = { ...SCHEDULING };
    delete rule.markAsRead;

    expect(
      settingsSchema.parse(withRules([rule])).zohoMailSkippedRules[0]
        .markAsRead,
    ).toBe(false);
  });

  it('move χωρίς folderId απορρίπτεται με μήνυμα που ονομάζει key και πεδίο', () => {
    const rule = {
      key: 'promo',
      label: 'Προωθητικά',
      description: 'desc',
      disposition: 'move',
    };

    const [message] = messages([rule]);
    expect(message).toContain('promo');
    expect(message).toContain('folderId');
  });

  it('label χωρίς labelId απορρίπτεται με μήνυμα που ονομάζει key και πεδίο', () => {
    const rule = {
      key: 'promo',
      label: 'Προωθητικά',
      description: 'desc',
      disposition: 'label',
    };

    const [message] = messages([rule]);
    expect(message).toContain('promo');
    expect(message).toContain('labelId');
  });

  it('both με μόνο folderId ζητά το labelId που λείπει', () => {
    const rule = {
      key: 'promo',
      label: 'Προωθητικά',
      description: 'desc',
      disposition: 'both',
      folderId: 'F-1',
    };

    expect(messages([rule])[0]).toContain('labelId');
  });

  it('both με μόνο labelId ζητά το folderId που λείπει', () => {
    const rule = {
      key: 'promo',
      label: 'Προωθητικά',
      description: 'desc',
      disposition: 'both',
      labelId: 'L-1',
    };

    expect(messages([rule])[0]).toContain('folderId');
  });

  it('whitespace-only folderId μετρά ως απόν', () => {
    const rule = {
      key: 'promo',
      label: 'Προωθητικά',
      description: 'desc',
      disposition: 'move',
      folderId: '   ',
    };

    expect(messages([rule])[0]).toContain('folderId');
  });

  it('whitespace-only labelId μετρά ως απόν', () => {
    const rule = {
      key: 'promo',
      label: 'Προωθητικά',
      description: 'desc',
      disposition: 'label',
      labelId: '   ',
    };

    expect(messages([rule])[0]).toContain('labelId');
  });

  it("απορρίπτει key: 'none' με ρητό μήνυμα", () => {
    const rule = { ...SCHEDULING, key: 'none' };

    expect(messages([rule])[0]).toMatch(/none/);
  });

  it('απορρίπτει διπλό key', () => {
    const duplicate = { ...SCHEDULING, key: 'ads' };

    expect(messages([ADS, duplicate])).toEqual([
      'τα key των κανόνων πρέπει να είναι μοναδικά',
    ]);
  });

  it('απορρίπτει πάνω από 20 κανόνες', () => {
    const many = Array.from({ length: 21 }, (_value, index) => ({
      ...SCHEDULING,
      key: `rule-${index}`,
    }));

    expect(messages(many)).toEqual([
      'δεν μπορούν να οριστούν πάνω από 20 κανόνες',
    ]);
  });

  it('δεν είναι υποχρεωτική ρύθμιση', () => {
    expect(REQUIRED_SETTINGS).not.toContain('zohoMailSkippedRules');
    expect(SETTINGS_DEFINITION.zohoMailSkippedRules.required).toBe(false);
  });

  it('διαβάζει έγκυρο JSON από το env (D17)', () => {
    const { values, issues } = readSettingsFromEnv({
      ZOHO_MAIL_SKIPPED_RULES: JSON.stringify([ADS]),
    });

    expect(issues).toEqual([]);
    expect(values.zohoMailSkippedRules).toEqual([ADS]);
  });

  it('άκυρο JSON στο env γίνεται issue, όχι exception', () => {
    const { values, issues } = readSettingsFromEnv({
      ZOHO_MAIL_SKIPPED_RULES: '{όχι JSON',
      POLL_MAX_PAGES: '7',
    });

    expect(values).toEqual({ pollMaxPages: 7 });
    expect(issues).toEqual([
      {
        setting: 'zohoMailSkippedRules',
        env: 'ZOHO_MAIL_SKIPPED_RULES',
        message: 'πρέπει να είναι λίστα από κανόνες τακτοποίησης',
      },
    ]);
  });
});

/** D28: το κατώφλι του ταιριάσματος κανόνα, ίδιο μοτίβο με τα υπάρχοντα. */
describe('llmSkippedRuleConfidenceThreshold (D28)', () => {
  it('έχει default 0.7', () => {
    expect(SETTINGS_DEFAULTS.llmSkippedRuleConfidenceThreshold).toBe(0.7);
    expect(
      settingsSchema.parse(validSettings()).llmSkippedRuleConfidenceThreshold,
    ).toBe(0.7);
  });

  it('απορρίπτει τιμή εκτός 0–1 με ελληνικό μήνυμα', () => {
    expect(
      messagesFor(
        { ...validSettings(), llmSkippedRuleConfidenceThreshold: 1.2 },
        'llmSkippedRuleConfidenceThreshold',
      ),
    ).toEqual(['πρέπει να είναι μεταξύ 0 και 1']);
  });

  it('δεν είναι υποχρεωτική ρύθμιση', () => {
    expect(REQUIRED_SETTINGS).not.toContain(
      'llmSkippedRuleConfidenceThreshold',
    );
  });
});

/**
 * T68/D29: διακόπτης των εγγραφών προς το Zoho Desk — τρίτο σκαλί ανάμεσα
 * στο shadow mode και την πλήρη λειτουργία. Default `true`: κενό σημαίνει
 * «όπως πριν», ίδιο μοτίβο μετάβασης με το D20/D28.
 */
describe('deskWritesEnabled (D29)', () => {
  it('έχει default true όταν λείπει το env', () => {
    expect(SETTINGS_DEFAULTS.deskWritesEnabled).toBe(true);
    expect(settingsSchema.parse(validSettings()).deskWritesEnabled).toBe(true);
  });

  it('διαβάζει DESK_WRITES_ENABLED=false από το env (D17)', () => {
    const { values, issues } = readSettingsFromEnv({
      DESK_WRITES_ENABLED: 'false',
    });

    expect(issues).toEqual([]);
    expect(values.deskWritesEnabled).toBe(false);
  });

  it('άκυρη τιμή env δεν πετά exception — γίνεται issue, πέφτει στο default true', () => {
    const { values, issues } = readSettingsFromEnv({
      DESK_WRITES_ENABLED: 'ναι',
    });

    expect(values).toEqual({});
    expect(issues).toEqual([
      {
        setting: 'deskWritesEnabled',
        env: 'DESK_WRITES_ENABLED',
        message: 'πρέπει να είναι true ή false',
      },
    ]);
    expect(settingsSchema.parse(validSettings()).deskWritesEnabled).toBe(true);
  });

  it('δεν είναι υποχρεωτική ρύθμιση', () => {
    expect(REQUIRED_SETTINGS).not.toContain('deskWritesEnabled');
  });
});

describe('SETTINGS_DEFINITION — παράγωγα', () => {
  it('καλύπτει τις λειτουργικές ρυθμίσεις του D17', () => {
    expect(SETTING_KEYS).toEqual(
      expect.arrayContaining([
        'zohoMailAccountId',
        'zohoVerifyFoldersOnBoot',
        'zohoDeskOrgId',
        'openRouterModel',
        'openRouterVerifyModelOnBoot',
        'openRouterEnablePromptCache',
        'llmCircuitBreakerFailures',
        'llmCircuitBreakerCooldownMs',
        'shadowMode',
        'pollerEnabled',
        'pollMaxPages',
        'claimReaperStaleMinutes',
        'claimReaperMaxAttempts',
        'maxContentChars',
        'blockedDomains',
        'dropSenders',
        'metricsRequireAuth',
      ]),
    );
  });

  it('το ENV_TO_SETTING καλύπτει κάθε κλειδί του SETTINGS_DEFINITION', () => {
    const mapped = Object.values(ENV_TO_SETTING).sort();

    expect(mapped).toEqual([...SETTING_KEYS].sort());
    for (const key of SETTING_KEYS) {
      expect(ENV_TO_SETTING[SETTINGS_DEFINITION[key].env]).toBe(key);
    }
  });

  it('καμία ρύθμιση δεν ορίζεται και στο envSchema — ο διαχωρισμός του D17', () => {
    const bootstrapKeys = Object.keys(envSchema.shape);
    const overlap = Object.keys(ENV_TO_SETTING).filter((envName) =>
      bootstrapKeys.includes(envName),
    );

    expect(overlap).toEqual([]);
  });

  /**
   * Οι τρεις φάκελοι-προορισμοί έφυγαν από εδώ με το D24: δεν είναι πάντα
   * απαραίτητοι, αλλά μόνο όταν το disposition της έκβασής τους τους ζητά. Ο
   * έλεγχος μετακόμισε στο readiness και στο PUT, σημασιολογικός.
   */
  it('τα REQUIRED_SETTINGS είναι ακριβώς οι ρυθμίσεις χωρίς λογικό default', () => {
    expect([...REQUIRED_SETTINGS].sort()).toEqual(
      [
        'openRouterModel',
        'zohoDeskDefaultDepartmentId',
        'zohoDeskOrgId',
        'zohoMailAccountId',
        'zohoMailInboxFolderId',
      ].sort(),
    );
  });

  /**
   * Οι εξαιρέσεις είναι ρυθμίσεις που **δεν** έχουν λογικό default και δεν
   * είναι υποχρεωτικές: ένα URL που μπορεί να μην υπάρχει, και οι έξι
   * προορισμοί που εξαρτώνται από το disposition της έκβασής τους (D24).
   */
  it('καμία required ρύθμιση δεν έχει default, και κάθε άλλη έχει', () => {
    const withoutDefault: readonly string[] = [
      'openRouterAppUrl',
      'zohoMailReviewFolderId',
      'zohoMailTicketedFolderId',
      'zohoMailSkippedFolderId',
      'zohoMailReviewLabelId',
      'zohoMailTicketedLabelId',
      'zohoMailSkippedLabelId',
    ];

    for (const key of SETTING_KEYS) {
      const isRequired = REQUIRED_SETTINGS.includes(key);
      const hasDefault = key in SETTINGS_DEFAULTS;

      if (isRequired) {
        expect(hasDefault).toBe(false);
      } else if (!withoutDefault.includes(key)) {
        expect(hasDefault).toBe(true);
      }
    }
  });

  it('τα SETTINGS_DEFAULTS κρατούν τις τιμές που είχε το .env', () => {
    expect(SETTINGS_DEFAULTS.pollIntervalSeconds).toBe(90);
    expect(SETTINGS_DEFAULTS.pollPageSize).toBe(50);
    expect(SETTINGS_DEFAULTS.pollMaxPages).toBe(20);
    expect(SETTINGS_DEFAULTS.pollOverlapMinutes).toBe(10);
    expect(SETTINGS_DEFAULTS.claimReaperStaleMinutes).toBe(15);
    expect(SETTINGS_DEFAULTS.claimReaperMaxAttempts).toBe(5);
    expect(SETTINGS_DEFAULTS.maxContentChars).toBe(6000);
    expect(SETTINGS_DEFAULTS.llmCircuitBreakerFailures).toBe(5);
    expect(SETTINGS_DEFAULTS.llmCircuitBreakerCooldownMs).toBe(600000);
    expect(SETTINGS_DEFAULTS.shadowMode).toBe(true);
    expect(SETTINGS_DEFAULTS.pollerEnabled).toBe(true);
    expect(SETTINGS_DEFAULTS.zohoVerifyFoldersOnBoot).toBe(true);
    expect(SETTINGS_DEFAULTS.openRouterVerifyModelOnBoot).toBe(true);
    expect(SETTINGS_DEFAULTS.openRouterEnablePromptCache).toBe(false);
    expect(SETTINGS_DEFAULTS.metricsRequireAuth).toBe(true);
    expect(SETTINGS_DEFAULTS.openRouterAppTitle).toBe('zoho-triage');
    expect(SETTINGS_DEFAULTS.blockedDomains).toEqual([]);
  });

  /**
   * Χαμηλότερο από το 0.75 του support: η λάθος διαλογή τμήματος είναι
   * ενοχλητική αλλά διορθώνεται με ένα κλικ — το χαμένο ticket όχι.
   */
  it('το κατώφλι τμήματος έχει default 0.7 και εύρος 0–1', () => {
    expect(SETTINGS_DEFAULTS.llmDepartmentConfidenceThreshold).toBe(0.7);
    expect(
      messagesFor(
        { ...validSettings(), llmDepartmentConfidenceThreshold: 1.5 },
        'llmDepartmentConfidenceThreshold',
      ),
    ).toEqual(['πρέπει να είναι μεταξύ 0 και 1']);
  });

  /**
   * D27: default 0 — ίδια είσοδος πρέπει να δίνει ίδια ταξινόμηση. Το εύρος
   * 0–2 είναι αυτό του OpenAI-συμβατού API του OpenRouter, όχι δική μας επιλογή.
   */
  it('η θερμοκρασία του OpenRouter έχει default 0 και εύρος 0–2', () => {
    expect(SETTINGS_DEFAULTS.openRouterTemperature).toBe(0);
    expect(
      messagesFor(
        { ...validSettings(), openRouterTemperature: 2.5 },
        'openRouterTemperature',
      ),
    ).toEqual(['πρέπει να είναι μεταξύ 0 και 2']);
    expect(
      messagesFor(
        { ...validSettings(), openRouterTemperature: -0.1 },
        'openRouterTemperature',
      ),
    ).toEqual(['πρέπει να είναι μεταξύ 0 και 2']);
  });
});

describe('SETTINGS_FORM_SCHEMA', () => {
  it('είναι JSON-serializable — κανένα zod object δεν διαρρέει προς το UI', () => {
    const roundTripped: unknown = JSON.parse(
      JSON.stringify(SETTINGS_FORM_SCHEMA),
    );

    expect(roundTripped).toEqual(SETTINGS_FORM_SCHEMA);
  });

  it('έχει ένα πεδίο ανά ρύθμιση, με label, group, control και env', () => {
    expect(SETTINGS_FORM_SCHEMA.fields.map((field) => field.key)).toEqual([
      ...SETTING_KEYS,
    ]);

    for (const field of SETTINGS_FORM_SCHEMA.fields) {
      expect(field.label.length).toBeGreaterThan(0);
      expect(field.env).toBe(SETTINGS_DEFINITION[field.key].env);
      expect(typeof field.control.type).toBe('string');
      expect(SETTINGS_FORM_SCHEMA.groups.map((group) => group.key)).toContain(
        field.group,
      );
    }
  });

  it('δίνει στο UI τον σωστό τύπο control ανά ρύθμιση', () => {
    const controlOf = (key: string) =>
      SETTINGS_FORM_SCHEMA.fields.find((field) => field.key === key)?.control;

    // T31: ο λογαριασμός επιλέγεται από λίστα (`GET /admin/discovery/mail/
    // accounts`) — ήταν το μοναδικό υποχρεωτικό ID που έμενε να βρεθεί με script.
    expect(controlOf('zohoMailAccountId')?.type).toBe('account-select');
    expect(controlOf('zohoMailInboxFolderId')?.type).toBe('folder-select');
    expect(controlOf('zohoMailSkippedFolderId')?.type).toBe('folder-select');
    expect(controlOf('zohoDeskOrgId')?.type).toBe('org-select');
    expect(controlOf('zohoDeskDefaultDepartmentId')?.type).toBe(
      'department-select',
    );
    expect(controlOf('openRouterModel')?.type).toBe('model-select');
    expect(controlOf('blockedDomains')?.type).toBe('string-list');
    expect(controlOf('dropSenders')?.type).toBe('string-list');
    expect(controlOf('zohoDeskDepartments')?.type).toBe(
      'department-mapping-list',
    );
    expect(controlOf('zohoDeskPriorities')?.type).toBe(
      'priority-mapping-list',
    );
    expect(controlOf('shadowMode')?.type).toBe('boolean');
    expect(controlOf('llmDepartmentConfidenceThreshold')).toMatchObject({
      type: 'number',
      min: 0,
      max: 1,
    });
    expect(controlOf('openRouterAppTitle')?.type).toBe('text');
    expect(controlOf('pollPageSize')).toMatchObject({ type: 'number', min: 1 });
    expect(controlOf('llmSupportConfidenceThreshold')).toMatchObject({
      type: 'number',
      min: 0,
      max: 1,
    });
  });
});

/**
 * Οι τρεις εκβάσεις του D24 δίνουν τρεις όμοιες τριάδες πεδίων μέσα στην ίδια
 * ομάδα. Η υποενότητα είναι η **μόνη** ένδειξη ποια τριάδα βλέπει ο χειριστής:
 * χωρίς αυτήν, «Φάκελος» και «Ετικέτα» επαναλαμβάνονται τρεις φορές χωρίς
 * διάκριση. Το UI δεν ξέρει κανένα κλειδί με το όνομά του — η ομαδοποίηση
 * έρχεται από εδώ.
 */
describe('υποενότητες της ομάδας zohoMail (D24)', () => {
  const sectionOf = (key: string): string | undefined =>
    SETTINGS_FORM_SCHEMA.fields.find((field) => field.key === key)?.section;

  it.each([
    'zohoMailReviewDisposition',
    'zohoMailReviewFolderId',
    'zohoMailReviewLabelId',
  ])('βάζει το %s στην υποενότητα «Όσα χρειάζονται έλεγχο»', (key) => {
    expect(sectionOf(key)).toBe('Όσα χρειάζονται έλεγχο');
  });

  it.each([
    'zohoMailTicketedDisposition',
    'zohoMailTicketedFolderId',
    'zohoMailTicketedLabelId',
  ])('βάζει το %s στην υποενότητα «Όσα έγιναν ticket»', (key) => {
    expect(sectionOf(key)).toBe('Όσα έγιναν ticket');
  });

  it.each([
    'zohoMailSkippedDisposition',
    'zohoMailSkippedFolderId',
    'zohoMailSkippedLabelId',
    'zohoMailSkippedRules',
  ])('βάζει το %s στην υποενότητα «Όσα παραλείφθηκαν»', (key) => {
    expect(sectionOf(key)).toBe('Όσα παραλείφθηκαν');
  });

  it.each([
    'zohoMailAccountId',
    'zohoMailInboxFolderId',
    'zohoVerifyFoldersOnBoot',
  ])(
    'αφήνει το %s χωρίς υποενότητα — πηγή και γενική ρύθμιση, όχι έκβαση',
    (key) => {
      expect(sectionOf(key)).toBeUndefined();
    },
  );

  it('κρατά τα πεδία κάθε υποενότητας συνεχόμενα στη σειρά του schema', () => {
    const sections = SETTINGS_FORM_SCHEMA.fields
      .filter((field) => field.group === 'zohoMail')
      .map((field) => field.section);

    expect(sections).toEqual([
      undefined,
      undefined,
      'Όσα χρειάζονται έλεγχο',
      'Όσα χρειάζονται έλεγχο',
      'Όσα χρειάζονται έλεγχο',
      'Όσα έγιναν ticket',
      'Όσα έγιναν ticket',
      'Όσα έγιναν ticket',
      'Όσα παραλείφθηκαν',
      'Όσα παραλείφθηκαν',
      'Όσα παραλείφθηκαν',
      'Όσα παραλείφθηκαν',
      undefined,
    ]);
  });

  it('δεν αγγίζει τις υπόλοιπες ομάδες — καμία τους δεν αποκτά υποενότητες', () => {
    const elsewhere = SETTINGS_FORM_SCHEMA.fields.filter(
      (field) => field.group !== 'zohoMail' && field.section !== undefined,
    );

    expect(elsewhere).toEqual([]);
  });
});

describe('readSettingsFromEnv', () => {
  it('διαβάζει και μετατρέπει τους τύπους από strings', () => {
    const { values, issues } = readSettingsFromEnv({
      POLL_PAGE_SIZE: '25',
      SHADOW_MODE: 'false',
      LLM_SUPPORT_CONFIDENCE_THRESHOLD: '0.9',
      OPENROUTER_APP_URL: 'https://example.com',
      ZOHO_MAIL_ACCOUNT_ID: 'acc-1',
    });

    expect(issues).toEqual([]);
    expect(values.pollPageSize).toBe(25);
    expect(values.shadowMode).toBe(false);
    expect(values.llmSupportConfidenceThreshold).toBe(0.9);
    expect(values.openRouterAppUrl).toBe('https://example.com');
    expect(values.zohoMailAccountId).toBe('acc-1');
  });

  it('παρσάρει comma-separated λίστες όπως πριν — trim, lowercase, χωρίς κενά', () => {
    const { values } = readSettingsFromEnv({
      BLOCKED_DOMAINS: 'blocked-a.com, Blocked-B.com ,',
    });

    expect(values.blockedDomains).toEqual(['blocked-a.com', 'blocked-b.com']);
  });

  it('αγνοεί όσες μεταβλητές λείπουν ή είναι κενές', () => {
    const { values, issues } = readSettingsFromEnv({
      BLOCKED_DOMAINS: '',
      POLL_PAGE_SIZE: undefined,
    });

    expect(issues).toEqual([]);
    expect(Object.keys(values)).toEqual([]);
  });

  it('δεν πετά exception σε άκυρη τιμή — την αναφέρει ως issue', () => {
    const { values, issues } = readSettingsFromEnv({
      POLL_PAGE_SIZE: 'πολλά',
      SHADOW_MODE: 'ναι',
      POLL_MAX_PAGES: '7',
    });

    expect(values).toEqual({ pollMaxPages: 7 });
    expect(issues).toEqual([
      {
        setting: 'pollPageSize',
        env: 'POLL_PAGE_SIZE',
        message: 'πρέπει να είναι αριθμός',
      },
      {
        setting: 'shadowMode',
        env: 'SHADOW_MODE',
        message: 'πρέπει να είναι true ή false',
      },
    ]);
  });

  /**
   * Η λίστα τμημάτων προορίζεται για τη Mongo· το env fallback υπάρχει για
   * ομοιομορφία με το D17, όχι επειδή περιμένουμε να το χρησιμοποιήσει κανείς.
   */
  it('διαβάζει τη λίστα τμημάτων από το env ως JSON', () => {
    const departments = [
      {
        key: 'sales',
        label: 'Πωλήσεις',
        description: 'Τιμές και νέες παραγγελίες.',
        zohoDepartmentId: 'DEP-1',
      },
    ];

    const { values, issues } = readSettingsFromEnv({
      ZOHO_DESK_DEPARTMENTS: JSON.stringify(departments),
    });

    expect(issues).toEqual([]);
    expect(values.zohoDeskDepartments).toEqual(departments);
  });

  it('άκυρο JSON στη λίστα τμημάτων γίνεται issue, όχι exception', () => {
    const { values, issues } = readSettingsFromEnv({
      ZOHO_DESK_DEPARTMENTS: '{όχι JSON',
      POLL_MAX_PAGES: '7',
    });

    expect(values).toEqual({ pollMaxPages: 7 });
    expect(issues).toEqual([
      {
        setting: 'zohoDeskDepartments',
        env: 'ZOHO_DESK_DEPARTMENTS',
        message: 'πρέπει να είναι λίστα από τμήματα',
      },
    ]);
  });

  it('αγνοεί άσχετες μεταβλητές περιβάλλοντος', () => {
    const { values, issues } = readSettingsFromEnv({
      PATH: '/usr/bin',
      MONGO_URI: 'mongodb://localhost:27017/x',
    });

    expect(values).toEqual({});
    expect(issues).toEqual([]);
  });
});
