import type { ReplayPreviewResponse } from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import { describe, expect, it } from 'vitest';

import ReplayRunForm from './ReplayRunForm.vue';
import type { ReplayFormFilters, ReplayOverrideField } from '~/stores/replay';

const FILTERS: ReplayFormFilters = {
  from: null,
  to: null,
  status: null,
  decisionPath: null,
  limit: null,
};

const FIELDS: ReplayOverrideField[] = [
  {
    key: 'model',
    label: 'Μοντέλο',
    help: 'Πρέπει να υποστηρίζει structured_outputs (D10).',
    control: { type: 'model-select' },
    current: 'openai/gpt-4o-mini',
  },
  {
    key: 'temperature',
    label: 'Θερμοκρασία μοντέλου',
    control: { type: 'number', min: 0, max: 2, step: 0.1 },
    current: 0,
  },
  {
    key: 'llmSupportConfidenceThreshold',
    label: 'Κατώφλι εμπιστοσύνης για SUPPORT',
    control: { type: 'number', min: 0, max: 1, step: 0.05 },
    current: 0.75,
  },
];

const PREVIEW: ReplayPreviewResponse = {
  matched: 120,
  eligible: 100,
  ineligible: 20,
  tokenEstimate: { inputTokens: 120_000, outputTokens: 18_000 },
};

const SUBMIT = '[data-testid="replay-submit"]';

function mount(props: Record<string, unknown> = {}) {
  return mountSuspended(ReplayRunForm, {
    props: {
      filters: FILTERS,
      overrides: {},
      fields: FIELDS,
      models: { status: 'idle', options: [], error: null },
      preview: null,
      previewStatus: 'idle',
      previewError: null,
      createStatus: 'idle',
      createError: null,
      activeRunId: null,
      ...props,
    },
  });
}

describe('ReplayRunForm — το κόστος πριν την εκκίνηση (D34)', () => {
  it('χωρίς προεπισκόπηση το κουμπί εκτέλεσης είναι κλειστό και λέει γιατί', async () => {
    const wrapper = await mount();

    expect(wrapper.find(SUBMIT).attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-testid="replay-blocked"]').text()).toContain(
      'προεπισκόπηση',
    );
  });

  it('με μηδέν επιλέξιμα μηνύματα μένει κλειστό, με ορατή εξήγηση', async () => {
    const wrapper = await mount({
      preview: { ...PREVIEW, eligible: 0, ineligible: 120 },
      previewStatus: 'ready',
    });

    expect(wrapper.find(SUBMIT).attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-testid="replay-blocked"]').text()).toContain(
      'επιλέξιμ',
    );
  });

  it('με επιλέξιμα μηνύματα ανοίγει, και το κλικ ζητά την εκκίνηση', async () => {
    const wrapper = await mount({ preview: PREVIEW, previewStatus: 'ready' });

    expect(wrapper.find(SUBMIT).attributes('disabled')).toBeUndefined();

    await wrapper.find(SUBMIT).trigger('click');
    expect(wrapper.emitted('submit')).toHaveLength(1);
  });

  it('δείχνει τι βρήκε η προεπισκόπηση, μαζί με τα μη αναπαράξιμα', async () => {
    const wrapper = await mount({ preview: PREVIEW, previewStatus: 'ready' });
    const text = wrapper.find('[data-testid="replay-preview"]').text();

    expect(text).toContain('120');
    expect(text).toContain('100');
    expect(text).toContain('20');
    expect(text).toContain('120000');
  });

  it('το κουμπί προεπισκόπησης ζητά φρέσκια εκτίμηση', async () => {
    const wrapper = await mount();

    await wrapper.find('[data-testid="replay-preview-button"]').trigger('click');

    expect(wrapper.emitted('preview')).toHaveLength(1);
  });
});

describe('ReplayRunForm — τα overrides', () => {
  it('κάθε πεδίο λέει την τρέχουσα τιμή και ότι το κενό σημαίνει «όπως τώρα»', async () => {
    const wrapper = await mount();
    const hints = wrapper.findAll('[data-testid="replay-override-hint"]');

    expect(hints).toHaveLength(3);
    expect(hints[0]?.text()).toContain('openai/gpt-4o-mini');
    expect(hints[0]?.text()).toContain('κληρονομείται');
    expect(hints[2]?.text()).toContain('0,75');
  });

  it('δηλώνει το όριο της v1: οι τρεις λίστες αλλάζουν από τις ρυθμίσεις', async () => {
    const wrapper = await mount();
    const note = wrapper.find('[data-testid="replay-lists-note"]');

    expect(note.exists()).toBe(true);
    expect(note.text()).toContain('ρυθμίσ');
  });

  it('η λίστα μοντέλων έρχεται όταν τη ζητήσει ο χειριστής (D23)', async () => {
    const wrapper = await mount();

    await wrapper.find('[data-testid="replay-models-refresh"]').trigger('click');

    expect(wrapper.emitted('refresh-models')).toHaveLength(1);
  });

  it('αποτυχία του discovery δεν κλειδώνει το πεδίο — γράφεται με το χέρι', async () => {
    const wrapper = await mount({
      models: {
        status: 'error',
        options: [],
        error: 'το OpenRouter δεν απάντησε',
      },
    });

    expect(wrapper.text()).toContain('δεν απάντησε');
    expect(wrapper.find('[data-testid="replay-model-free"]').exists()).toBe(
      true,
    );
  });
});

describe('ReplayRunForm — όταν το api λέει όχι', () => {
  it('409 δείχνει σύνδεσμο προς το run που ήδη τρέχει', async () => {
    const wrapper = await mount({
      preview: PREVIEW,
      previewStatus: 'ready',
      createStatus: 'error',
      createError: 'Τρέχει ήδη ένα πείραμα.',
      activeRunId: 'run-7',
    });

    const link = wrapper.find('[data-testid="replay-active-run-link"]');
    expect(link.attributes('href')).toBe('/replay/run-7');
    expect(wrapper.text()).toContain('Τρέχει ήδη ένα πείραμα');
  });

  it('422 δείχνει αυτούσιο ποιο πεδίο δεν έγινε δεκτό', async () => {
    const wrapper = await mount({
      preview: PREVIEW,
      previewStatus: 'ready',
      createStatus: 'error',
      createError:
        'Το υποψήφιο μοντέλο δεν μπορεί να τρέξει το πείραμα. — overrides.model: δεν υποστηρίζει structured_outputs',
    });

    expect(wrapper.text()).toContain('overrides.model');
    expect(
      wrapper.find('[data-testid="replay-active-run-link"]').exists(),
    ).toBe(false);
  });

  it('σφάλμα προεπισκόπησης φαίνεται και κρατά το κουμπί κλειστό', async () => {
    const wrapper = await mount({
      previewStatus: 'error',
      previewError: 'filters.from: πρέπει να είναι πριν το "to"',
    });

    expect(wrapper.text()).toContain('filters.from');
    expect(wrapper.find(SUBMIT).attributes('disabled')).toBeDefined();
  });
});
