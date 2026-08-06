import { describe, expect, it } from 'vitest';

import {
  buildMessagesUrl,
  hasActiveFilters,
  parseTriageQuery,
  toApiQuery,
  toRouteQuery,
  TRIAGE_DEFAULT_FILTERS,
  type TriageFilters,
} from './triage-query';

function filters(overrides: Partial<TriageFilters> = {}): TriageFilters {
  return { ...TRIAGE_DEFAULT_FILTERS, ...overrides };
}

describe('parseTriageQuery', () => {
  it('χωρίς query δίνει την προεπιλεγμένη προβολή — καμία φίλτραρση, πρώτη σελίδα', () => {
    expect(parseTriageQuery({})).toEqual({
      status: null,
      decisionPath: null,
      reason: null,
      q: '',
      from: null,
      to: null,
      page: 1,
      pageSize: 25,
    });
  });

  it('διαβάζει το ?status=NEEDS_REVIEW με το οποίο έρχεται ο σύνδεσμος του dashboard', () => {
    expect(parseTriageQuery({ status: 'NEEDS_REVIEW' }).status).toBe(
      'NEEDS_REVIEW',
    );
  });

  it('διαβάζει όλα τα φίλτρα μαζί, με τα ονόματα του API', () => {
    expect(
      parseTriageQuery({
        status: 'TICKETED',
        decisionPath: 'LLM',
        q: 'τιμολόγιο',
        from: '2026-07-01',
        to: '2026-07-29',
        page: '3',
        pageSize: '50',
      }),
    ).toEqual({
      status: 'TICKETED',
      decisionPath: 'LLM',
      reason: null,
      q: 'τιμολόγιο',
      from: '2026-07-01',
      to: '2026-07-29',
      page: 3,
      pageSize: 50,
    });
  });

  it('διαβάζει το ?reason του λόγου απόφασης (D37)', () => {
    expect(parseTriageQuery({ reason: 'AUTO_SUBMITTED' }).reason).toBe(
      'AUTO_SUBMITTED',
    );
  });

  it('κρατά άγνωστη τιμή enum αυτούσια — το API θα την απορρίψει με 422, δεν την πετάμε σιωπηλά', () => {
    expect(parseTriageQuery({ status: 'ΧΑΖΟ' }).status).toBe('ΧΑΖΟ');
  });

  it('κρατά την πρώτη τιμή όταν το query επαναλαμβάνει την ίδια παράμετρο', () => {
    expect(parseTriageQuery({ status: ['TICKETED', 'SKIPPED'] }).status).toBe(
      'TICKETED',
    );
  });

  it('αγνοεί κενές τιμές — ?q= δεν είναι φίλτρο', () => {
    expect(parseTriageQuery({ q: '   ', status: '' })).toEqual(
      TRIAGE_DEFAULT_FILTERS,
    );
  });

  it('γυρίζει στη σελίδα 1 όταν το ?page δεν είναι θετικός ακέραιος', () => {
    expect(parseTriageQuery({ page: 'δύο' }).page).toBe(1);
    expect(parseTriageQuery({ page: '0' }).page).toBe(1);
    expect(parseTriageQuery({ page: '-4' }).page).toBe(1);
  });

  it('περιορίζει το ?pageSize στο ανώτατο όριο του API αντί να πάρει 422', () => {
    expect(parseTriageQuery({ pageSize: '500' }).pageSize).toBe(100);
    expect(parseTriageQuery({ pageSize: 'πολλά' }).pageSize).toBe(25);
  });
});

describe('toRouteQuery', () => {
  it('η προεπιλεγμένη προβολή δεν γράφει τίποτα στο URL', () => {
    expect(toRouteQuery(filters())).toEqual({});
  });

  it('γράφει μόνο τα φίλτρα που ισχύουν', () => {
    expect(toRouteQuery(filters({ status: 'NEEDS_REVIEW', page: 2 }))).toEqual({
      status: 'NEEDS_REVIEW',
      page: '2',
    });
  });

  it('γράφει τις ημερομηνίες όπως τις διάλεξε ο χρήστης, χωρίς ώρα', () => {
    expect(
      toRouteQuery(filters({ from: '2026-07-01', to: '2026-07-29' })),
    ).toEqual({ from: '2026-07-01', to: '2026-07-29' });
  });

  it('είναι αντίστροφη του parseTriageQuery — ό,τι γράφεται στο URL ξαναδιαβάζεται ίδιο', () => {
    const original = filters({
      status: 'SKIPPED',
      decisionPath: 'RULE',
      reason: 'BLOCKED_DOMAIN',
      q: 'domain',
      from: '2026-01-01',
      to: '2026-01-31',
      page: 4,
      pageSize: 50,
    });

    expect(parseTriageQuery(toRouteQuery(original))).toEqual(original);
  });
});

describe('toApiQuery', () => {
  it('στέλνει πάντα σελίδα και μέγεθος — το API δεν μαντεύει τι βλέπει ο χρήστης', () => {
    expect(toApiQuery(filters())).toEqual({ page: '1', pageSize: '25' });
  });

  it('ανοίγει το "from" στην αρχή της τοπικής ημέρας', () => {
    const sent = toApiQuery(filters({ from: '2026-07-01' })).from as string;
    const start = new Date(sent);

    expect(start.getFullYear()).toBe(2026);
    expect(start.getMonth()).toBe(6);
    expect(start.getDate()).toBe(1);
    expect(start.getHours()).toBe(0);
    expect(start.getMinutes()).toBe(0);
  });

  it('κλείνει το "to" στο τέλος της τοπικής ημέρας — αλλιώς η τελευταία μέρα του εύρους θα έλειπε', () => {
    const sent = toApiQuery(filters({ to: '2026-07-29' })).to as string;
    const end = new Date(sent);

    expect(end.getFullYear()).toBe(2026);
    expect(end.getMonth()).toBe(6);
    expect(end.getDate()).toBe(29);
    expect(end.getHours()).toBe(23);
    expect(end.getMinutes()).toBe(59);
  });

  it('αφήνει ανέπαφη μια ημερομηνία που ήρθε ήδη με ώρα', () => {
    const iso = '2026-07-29T08:30:00.000Z';
    expect(toApiQuery(filters({ from: iso })).from).toBe(iso);
  });
});

describe('buildMessagesUrl', () => {
  it('χτίζει το same-origin URL του proxy με τα φίλτρα ως query string', () => {
    const url = buildMessagesUrl(filters({ status: 'NEEDS_REVIEW', page: 2 }));

    expect(url.startsWith('/api/admin/messages?')).toBe(true);

    const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));
    expect(params.get('status')).toBe('NEEDS_REVIEW');
    expect(params.get('page')).toBe('2');
    expect(params.get('pageSize')).toBe('25');
  });

  it('στέλνει τον λόγο ως ?reason στο api (D37/T99)', () => {
    const url = buildMessagesUrl(filters({ reason: 'DROP_SENDER' }));
    const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));

    expect(params.get('reason')).toBe('DROP_SENDER');
  });

  it('κωδικοποιεί το ελεύθερο κείμενο αντί να το βάλει ωμό στο URL', () => {
    const url = buildMessagesUrl(filters({ q: 'a&b=c' }));
    const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));

    expect(params.get('q')).toBe('a&b=c');
  });
});

describe('hasActiveFilters', () => {
  it('η προεπιλεγμένη προβολή δεν έχει φίλτρα — κενό αποτέλεσμα σημαίνει "δεν υπάρχουν δεδομένα"', () => {
    expect(hasActiveFilters(filters())).toBe(false);
    expect(hasActiveFilters(filters({ page: 3, pageSize: 50 }))).toBe(false);
  });

  it('οτιδήποτε περιορίζει το αποτέλεσμα μετράει ως φίλτρο', () => {
    expect(hasActiveFilters(filters({ status: 'FAILED' }))).toBe(true);
    expect(hasActiveFilters(filters({ q: 'x' }))).toBe(true);
    expect(hasActiveFilters(filters({ from: '2026-07-01' }))).toBe(true);
    expect(hasActiveFilters(filters({ decisionPath: 'LLM' }))).toBe(true);
    expect(hasActiveFilters(filters({ reason: 'LOW_CONFIDENCE' }))).toBe(true);
  });
});
