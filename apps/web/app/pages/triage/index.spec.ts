import type {
  MessageListView,
  ProcessedMessageListItem,
} from '@auto-tickets/shared';
import { mountSuspended } from '@nuxt/test-utils/runtime';
import type { DOMWrapper } from '@vue/test-utils';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import TriageIndex from './index.vue';

function listItem(
  overrides: Partial<ProcessedMessageListItem> = {},
): ProcessedMessageListItem {
  return {
    zohoMessageId: 'msg-1',
    zohoThreadId: null,
    folderId: 'folder-1',
    fromAddress: 'pelatis@example.com',
    subject: 'Δεν ανοίγει το site',
    receivedTime: '2026-07-29T09:00:00.000Z',
    status: 'SKIPPED',
    decisionPath: 'RULE',
    deskTicketId: null,
    attempts: 1,
    shadowMode: false,
    deskWritesEnabled: true,
    skippedRuleKey: null,
    // D37 — τα δύο πεδία του λόγου· `null` σημαίνει «πριν την καταγραφή».
    decisionReason: null,
    decisionDetail: null,
    decision: null,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

/**
 * Οι τρεις περιπτώσεις της στήλης σε **μία** λίστα, γιατί ένα mount αρκεί: το
 * store του Pinia ζει όσο το app του Nuxt, οπότε δεύτερο mount με τα ίδια
 * φίλτρα δεν θα ξαναρωτούσε το api (και θα έδειχνε τα δεδομένα του πρώτου).
 */
const ITEMS: ProcessedMessageListItem[] = [
  listItem({
    zohoMessageId: 'msg-detail',
    decisionReason: 'AUTO_SUBMITTED',
    decisionDetail: 'precedence',
  }),
  listItem({
    zohoMessageId: 'msg-plain',
    decisionReason: 'DROP_SENDER',
    decisionDetail: null,
  }),
  listItem({ zohoMessageId: 'msg-legacy' }),
];

let cells: DOMWrapper<Element>[] = [];

describe('/triage — η στήλη του λόγου (D37)', () => {
  beforeAll(async () => {
    // Καμία κλήση στο api (D23): το `$fetch` απαντά με τη λίστα του test.
    const view: MessageListView = {
      items: ITEMS,
      total: ITEMS.length,
      page: 1,
      pageSize: 25,
    };
    vi.stubGlobal('$fetch', vi.fn(async () => view));

    const wrapper = await mountSuspended(TriageIndex);

    await vi.waitFor(() => {
      cells = wrapper.findAll('[data-testid="reason-cell"]');
      expect(cells).toHaveLength(ITEMS.length);
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('δείχνει τον κωδικό του λόγου με την ελληνική ετικέτα ως tooltip', () => {
    expect(cells[0]!.text()).toContain('AUTO_SUBMITTED');
    expect(cells[0]!.attributes('title')).toContain('Αυτόματο ή μαζικό μήνυμα');
  });

  it('δείχνει την ένδειξη δίπλα στον κωδικό όταν υπάρχει', () => {
    expect(cells[0]!.text()).toContain('precedence');
    expect(cells[1]!.text()).toContain('DROP_SENDER');
    expect(cells[1]!.text()).not.toContain('·');
  });

  it('χωρίς λόγο δείχνει παύλα — δεν εφευρίσκει εξήγηση', () => {
    expect(cells[2]!.text()).toBe('—');
  });
});
