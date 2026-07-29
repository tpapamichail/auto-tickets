import { describe, expect, it } from 'vitest';

import { buildProxyTarget } from './proxy-target';

describe('buildProxyTarget', () => {
  it('κολλά το υπόλοιπο μονοπάτι πάνω στο base URL του backend', () => {
    const target = buildProxyTarget({
      apiBaseUrl: 'http://localhost:3000',
      path: 'admin/messages',
      search: '',
      token: 'tok',
    });

    expect(target.url).toBe('http://localhost:3000/admin/messages');
  });

  it('κρατά το query string αυτούσιο — τα φίλτρα ταξιδεύουν στο backend', () => {
    const target = buildProxyTarget({
      apiBaseUrl: 'http://localhost:3000',
      path: 'admin/messages',
      search: '?page=2&decision=NEEDS_REVIEW',
      token: 'tok',
    });

    expect(target.url).toBe(
      'http://localhost:3000/admin/messages?page=2&decision=NEEDS_REVIEW',
    );
  });

  it('δεν παράγει διπλή κάθετο όταν το base τελειώνει σε "/" ή το path ξεκινά με "/"', () => {
    const target = buildProxyTarget({
      apiBaseUrl: 'http://localhost:3000/',
      path: '/health/ready',
      search: '',
      token: 'tok',
    });

    expect(target.url).toBe('http://localhost:3000/health/ready');
  });

  it('υποστηρίζει base URL με prefix μονοπατιού', () => {
    const target = buildProxyTarget({
      apiBaseUrl: 'https://api.example.test/backend',
      path: 'admin/stats',
      search: '',
      token: 'tok',
    });

    expect(target.url).toBe('https://api.example.test/backend/admin/stats');
  });

  it('εγχέει το bearer token — ο browser δεν το είδε ποτέ', () => {
    const target = buildProxyTarget({
      apiBaseUrl: 'http://localhost:3000',
      path: 'admin/settings',
      search: '',
      token: 's3cret',
    });

    expect(target.headers.authorization).toBe('Bearer s3cret');
  });

  it('χωρίς token δεν στέλνει κενό header — ο BearerGuard πρέπει να δει απουσία, όχι "Bearer "', () => {
    const target = buildProxyTarget({
      apiBaseUrl: 'http://localhost:3000',
      path: 'admin/settings',
      search: '',
      token: '',
    });

    expect(target.headers.authorization).toBeUndefined();
  });

  it('δέχεται το path ως πίνακα τμημάτων — έτσι το δίνει το catch-all route', () => {
    const target = buildProxyTarget({
      apiBaseUrl: 'http://localhost:3000',
      path: ['admin', 'messages', 'abc'],
      search: '',
      token: 'tok',
    });

    expect(target.url).toBe('http://localhost:3000/admin/messages/abc');
  });
});
