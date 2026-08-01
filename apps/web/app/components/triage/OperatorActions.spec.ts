import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import OperatorActions from './OperatorActions.vue';

type Props = InstanceType<typeof OperatorActions>['$props'];

function props(overrides: Partial<Props> = {}): Props {
  return {
    status: 'NEEDS_REVIEW',
    shadowMode: false,
    deskWritesEnabled: true,
    busy: false,
    pending: null,
    ...overrides,
  } as Props;
}

const APPROVE = '[data-testid="action-approve"]';
const DISMISS = '[data-testid="action-dismiss"]';
const RERUN = '[data-testid="action-rerun"]';

describe('OperatorActions — η ορατότητα', () => {
  it('δεν δείχνει κουμπιά όταν το μήνυμα δεν είναι NEEDS_REVIEW', async () => {
    const wrapper = await mountSuspended(OperatorActions, {
      props: props({ status: 'TICKETED' }),
    });

    expect(wrapper.find(APPROVE).exists()).toBe(false);
    expect(wrapper.find(DISMISS).exists()).toBe(false);
    expect(wrapper.find(RERUN).exists()).toBe(false);
  });

  it('σε NEEDS_REVIEW δείχνει και τα τρία κουμπιά ενεργά', async () => {
    const wrapper = await mountSuspended(OperatorActions, { props: props() });

    expect(wrapper.find(APPROVE).attributes('disabled')).toBeUndefined();
    expect(wrapper.find(DISMISS).attributes('disabled')).toBeUndefined();
    expect(wrapper.find(RERUN).attributes('disabled')).toBeUndefined();
  });
});

describe('OperatorActions — τα σκαλιά λειτουργίας (D29)', () => {
  it('σε shadow mode κλειδώνει approve και dismiss, αφήνει το rerun, και εξηγεί γιατί', async () => {
    const wrapper = await mountSuspended(OperatorActions, {
      props: props({ shadowMode: true }),
    });

    expect(wrapper.find(APPROVE).attributes('disabled')).toBeDefined();
    expect(wrapper.find(DISMISS).attributes('disabled')).toBeDefined();
    expect(wrapper.find(RERUN).attributes('disabled')).toBeUndefined();

    const text = wrapper.text();
    expect(text).toContain('shadow mode');
    // «τι θα το άλλαζε»: η εξήγηση δείχνει τον δρόμο, δεν λέει μόνο «όχι».
    expect(text).toContain('ρυθμίσεις');
  });

  it('με κλειστές τις εγγραφές στο Desk κλειδώνει μόνο το approve', async () => {
    const wrapper = await mountSuspended(OperatorActions, {
      props: props({ deskWritesEnabled: false }),
    });

    expect(wrapper.find(APPROVE).attributes('disabled')).toBeDefined();
    expect(wrapper.find(DISMISS).attributes('disabled')).toBeUndefined();
    expect(wrapper.find(RERUN).attributes('disabled')).toBeUndefined();
    expect(wrapper.text()).toContain('Desk');
  });

  it('με άγνωστο σκαλί λειτουργίας δεν κλειδώνει τίποτα — «δεν ξέρω» δεν είναι «όχι» (D19)', async () => {
    const wrapper = await mountSuspended(OperatorActions, {
      props: props({ shadowMode: null, deskWritesEnabled: null }),
    });

    expect(wrapper.find(APPROVE).attributes('disabled')).toBeUndefined();
    expect(wrapper.find(DISMISS).attributes('disabled')).toBeUndefined();
  });

  it('όσο τρέχει ενέργεια κλειδώνει και τα τρία και λέει ποια τρέχει', async () => {
    const wrapper = await mountSuspended(OperatorActions, {
      props: props({ busy: true, pending: 'RERUN' }),
    });

    expect(wrapper.find(APPROVE).attributes('disabled')).toBeDefined();
    expect(wrapper.find(DISMISS).attributes('disabled')).toBeDefined();
    expect(wrapper.find(RERUN).attributes('disabled')).toBeDefined();
    expect(wrapper.text()).toContain('Ξανατρέξιμο');
  });
});

describe('OperatorActions — η επιβεβαίωση', () => {
  it('το approve ανοίγει τον διάλογο αμέσως — εκεί γίνεται η επιβεβαίωση', async () => {
    const wrapper = await mountSuspended(OperatorActions, { props: props() });

    await wrapper.find(APPROVE).trigger('click');

    expect(wrapper.emitted('approve')).toHaveLength(1);
  });

  it('το dismiss δεν φεύγει με ένα κλικ — ζητά επιβεβαίωση', async () => {
    const wrapper = await mountSuspended(OperatorActions, { props: props() });

    await wrapper.find(DISMISS).trigger('click');

    expect(wrapper.emitted('dismiss')).toBeUndefined();
    expect(wrapper.find('[data-testid="confirm-yes"]').exists()).toBe(true);

    await wrapper.find('[data-testid="confirm-yes"]').trigger('click');

    expect(wrapper.emitted('dismiss')).toHaveLength(1);
    expect(wrapper.find('[data-testid="confirm-yes"]').exists()).toBe(false);
  });

  it('η ακύρωση της επιβεβαίωσης δεν εκτελεί τίποτα', async () => {
    const wrapper = await mountSuspended(OperatorActions, { props: props() });

    await wrapper.find(RERUN).trigger('click');
    await wrapper.find('[data-testid="confirm-cancel"]').trigger('click');

    expect(wrapper.emitted('rerun')).toBeUndefined();
    expect(wrapper.find('[data-testid="confirm-yes"]').exists()).toBe(false);
  });

  it('η επιβεβαίωση του rerun στέλνει το rerun, όχι το dismiss', async () => {
    const wrapper = await mountSuspended(OperatorActions, { props: props() });

    await wrapper.find(RERUN).trigger('click');
    await wrapper.find('[data-testid="confirm-yes"]').trigger('click');

    expect(wrapper.emitted('rerun')).toHaveLength(1);
    expect(wrapper.emitted('dismiss')).toBeUndefined();
  });
});
