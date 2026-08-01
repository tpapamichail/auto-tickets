import type { ClassificationResult } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { enableAutoUnmount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import ApproveDialog from './ApproveDialog.vue';

// Ο διάλογος ζει σε portal (στο `body`), όχι μέσα στο δέντρο του component:
// χωρίς αυτό, ο διάλογος του προηγούμενου test θα έμενε στη σελίδα.
enableAutoUnmount(afterEach);

type Props = InstanceType<typeof ApproveDialog>['$props'];

function classification(
  overrides: Partial<ClassificationResult> = {},
): ClassificationResult {
  return {
    isSupportRequest: true,
    confidence: 0.62,
    reasoning: 'Μοιάζει με αίτημα φιλοξενίας.',
    category: 'hosting',
    priority: 'urgent',
    suggestedSubject: 'Πρόβλημα φιλοξενίας',
    summary: 'Ο πελάτης δεν βλέπει το site.',
    containsCredentials: false,
    department: 'support',
    ...overrides,
  };
}

function props(overrides: Partial<Props> = {}): Props {
  return {
    open: true,
    classification: classification(),
    subject: 'Δεν ανοίγει το site',
    departments: [
      {
        key: 'support',
        label: 'Υποστήριξη',
        description: '',
        zohoDepartmentId: 'dep-1',
      },
    ],
    priorities: [
      {
        key: 'urgent',
        label: 'Επείγον',
        description: '',
        zohoPriority: 'High',
      },
    ],
    busy: false,
    error: null,
    missing: [],
    ...overrides,
  } as Props;
}

function inDialog(selector: string): Element | null {
  return document.querySelector(selector);
}

function dialogText(): string {
  return document.body.textContent ?? '';
}

async function click(selector: string): Promise<void> {
  const element = inDialog(selector);
  if (element === null) {
    throw new Error(`Δεν βρέθηκε το ${selector} στον διάλογο.`);
  }
  element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await nextTick();
  await nextTick();
}

describe('ApproveDialog — η προσυμπλήρωση', () => {
  it('κλειστός δεν δείχνει τίποτα', async () => {
    await mountSuspended(ApproveDialog, { props: props({ open: false }) });

    expect(inDialog('[data-testid="approve-submit"]')).toBeNull();
  });

  it('στέλνει την κρίση του μοντέλου αυτούσια όταν ο χειριστής δεν αλλάζει τίποτα', async () => {
    const wrapper = await mountSuspended(ApproveDialog, { props: props() });

    await click('[data-testid="approve-submit"]');

    expect(wrapper.emitted('submit')?.[0]?.[0]).toEqual({
      category: 'hosting',
      departmentKey: 'support',
      priorityKey: 'urgent',
      subjectOverride: 'Πρόβλημα φιλοξενίας',
    });
  });

  it('χωρίς πρόταση θέματος πέφτει στο θέμα του email', async () => {
    const wrapper = await mountSuspended(ApproveDialog, {
      props: props({ classification: classification({ suggestedSubject: '' }) }),
    });

    await click('[data-testid="approve-submit"]');

    expect(
      (wrapper.emitted('submit')?.[0]?.[0] as { subjectOverride?: string })
        .subjectOverride,
    ).toBe('Δεν ανοίγει το site');
  });

  it('κενή λίστα τμημάτων κρύβει το πεδίο — ισχύει το προεπιλεγμένο τμήμα (D20/D31)', async () => {
    const wrapper = await mountSuspended(ApproveDialog, {
      props: props({ departments: [] }),
    });

    expect(inDialog('[data-testid="approve-department"]')).toBeNull();

    await click('[data-testid="approve-submit"]');

    expect(wrapper.emitted('submit')?.[0]?.[0]).not.toHaveProperty(
      'departmentKey',
    );
  });

  it('κενή λίστα προτεραιοτήτων δεν κρύβει το πεδίο — το api απαιτεί πάντα προτεραιότητα', async () => {
    const wrapper = await mountSuspended(ApproveDialog, {
      props: props({
        priorities: [],
        classification: classification({ priority: 'High' }),
      }),
    });

    expect(inDialog('[data-testid="approve-priority"]')).not.toBeNull();

    await click('[data-testid="approve-submit"]');

    expect(
      (wrapper.emitted('submit')?.[0]?.[0] as { priorityKey?: string })
        .priorityKey,
    ).toBe('High');
  });
});

describe('ApproveDialog — χωρίς κρίση του μοντέλου', () => {
  it('αφήνει τα πεδία κενά, τα δηλώνει υποχρεωτικά και κλειδώνει το submit', async () => {
    await mountSuspended(ApproveDialog, {
      props: props({ classification: null }),
    });

    expect(
      inDialog('[data-testid="approve-submit"]')?.hasAttribute('disabled'),
    ).toBe(true);
    expect(dialogText()).toContain('υποχρεωτικ');
  });

  it('ξεκλειδώνει μόλις ο χειριστής συμπληρώσει ό,τι λείπει', async () => {
    await mountSuspended(ApproveDialog, {
      props: props({ classification: null, departments: [] }),
    });

    await choose('[data-testid="approve-category"]', 'hosting');
    await choose('[data-testid="approve-priority"]', 'Επείγον');

    expect(
      inDialog('[data-testid="approve-submit"]')?.hasAttribute('disabled'),
    ).toBe(false);
  });
});

describe('ApproveDialog — τα σφάλματα του API', () => {
  it('δείχνει την αιτία του api αυτούσια, μέσα στον διάλογο', async () => {
    await mountSuspended(ApproveDialog, {
      props: props({
        error:
          'Το Zoho Desk δεν απάντησε — δεν δημιουργήθηκε ticket και το μήνυμα ' +
          'παραμένει σε NEEDS_REVIEW.',
      }),
    });

    expect(dialogText()).toContain('Το Zoho Desk δεν απάντησε');
  });

  it('σημαδεύει τα πεδία που ζήτησε το 422', async () => {
    await mountSuspended(ApproveDialog, {
      props: props({ classification: null, missing: ['priorityKey'] }),
    });

    expect(inDialog('[data-testid="approve-missing-priorityKey"]')).not.toBeNull();
    expect(inDialog('[data-testid="approve-missing-category"]')).toBeNull();
  });

  it('όσο τρέχει η ενέργεια το submit είναι κλειδωμένο', async () => {
    await mountSuspended(ApproveDialog, { props: props({ busy: true }) });

    expect(
      inDialog('[data-testid="approve-submit"]')?.hasAttribute('disabled'),
    ).toBe(true);
  });

  it('η ακύρωση κλείνει τον διάλογο χωρίς να στείλει τίποτα', async () => {
    const wrapper = await mountSuspended(ApproveDialog, { props: props() });

    await click('[data-testid="approve-cancel"]');

    expect(wrapper.emitted('submit')).toBeUndefined();
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false]);
  });
});

/** Το μοτίβο επιλογής των Nuxt UI selects: κλικ στο trigger, μετά στο option. */
async function choose(trigger: string, optionText: string): Promise<void> {
  await click(trigger);

  const option = Array.from(document.querySelectorAll('[role="option"]')).find(
    (element) => element.textContent?.includes(optionText),
  );

  if (option === undefined) {
    throw new Error(`Δεν βρέθηκε επιλογή «${optionText}».`);
  }

  // Το `SelectItem` του reka-ui διαλέγει στο `pointerup`, όχι στο `click`.
  option.dispatchEvent(new MouseEvent('pointermove', { bubbles: true }));
  option.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
  option.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await nextTick();
  await nextTick();
}
