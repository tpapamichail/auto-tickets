/**
 * Tests για τους pure helpers του smoke-admin-api (T36).
 *
 *   node --test scripts/
 *
 * Μηδέν dependencies — node:test (Node 18+). Καμία δικτυακή κλήση.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseArgs,
  parseEnvFile,
  resolveToken,
  existsInList,
  checkFoldersPresent,
  checkOrgAccessible,
  checkModelSupported,
  computeWriteTestValue,
  noSecretLeak,
  computeExitCode,
} from './smoke-admin-api.mjs';

describe('parseArgs', () => {
  test('χωρίς ορίσματα: read-only, default url, όχι json', () => {
    const args = parseArgs([]);
    assert.deepEqual(args, { url: 'http://localhost:3000', write: false, json: false });
  });

  test('--url ορίζει άλλο instance', () => {
    const args = parseArgs(['--url', 'https://example.com']);
    assert.equal(args.url, 'https://example.com');
  });

  test('--url με trailing slash κόβεται', () => {
    const args = parseArgs(['--url', 'https://example.com/']);
    assert.equal(args.url, 'https://example.com');
  });

  test('--write ενεργοποιεί τον κύκλο εγγραφής', () => {
    assert.equal(parseArgs(['--write']).write, true);
  });

  test('--json ενεργοποιεί μηχανικά αναγνώσιμη έξοδο', () => {
    assert.equal(parseArgs(['--json']).json, true);
  });

  test('όλα μαζί', () => {
    const args = parseArgs(['--url', 'https://x.test', '--write', '--json']);
    assert.deepEqual(args, { url: 'https://x.test', write: true, json: true });
  });
});

describe('parseEnvFile', () => {
  test('διαβάζει KEY=VALUE γραμμές', () => {
    const env = parseEnvFile('FOO=bar\nBAZ=qux\n');
    assert.deepEqual(env, { FOO: 'bar', BAZ: 'qux' });
  });

  test('αγνοεί σχόλια και κενές γραμμές', () => {
    const env = parseEnvFile('# comment\n\nFOO=bar\n');
    assert.deepEqual(env, { FOO: 'bar' });
  });

  test('αφαιρεί εισαγωγικά', () => {
    const env = parseEnvFile('FOO="bar baz"\nQUX=\'a b\'\n');
    assert.deepEqual(env, { FOO: 'bar baz', QUX: 'a b' });
  });

  test('κενό αρχείο δίνει κενό αντικείμενο', () => {
    assert.deepEqual(parseEnvFile(''), {});
  });
});

describe('resolveToken', () => {
  test('προτιμά το process.env από το .env αρχείο', () => {
    const token = resolveToken({
      processEnv: { ADMIN_BEARER_TOKEN: 'from-process' },
      envFileVars: { ADMIN_BEARER_TOKEN: 'from-file' },
    });
    assert.equal(token, 'from-process');
  });

  test('πέφτει στο .env αρχείο αν λείπει από το process.env', () => {
    const token = resolveToken({
      processEnv: {},
      envFileVars: { ADMIN_BEARER_TOKEN: 'from-file' },
    });
    assert.equal(token, 'from-file');
  });

  test('null όταν λείπει και από τα δύο', () => {
    const token = resolveToken({ processEnv: {}, envFileVars: {} });
    assert.equal(token, null);
  });

  test('κενό string στο process.env αγνοείται, πέφτει στο αρχείο', () => {
    const token = resolveToken({
      processEnv: { ADMIN_BEARER_TOKEN: '' },
      envFileVars: { ADMIN_BEARER_TOKEN: 'from-file' },
    });
    assert.equal(token, 'from-file');
  });
});

describe('existsInList', () => {
  const list = [{ id: '1' }, { id: '2' }];

  test('true όταν το id υπάρχει', () => {
    assert.equal(existsInList('1', list), true);
  });

  test('false όταν το id δεν υπάρχει', () => {
    assert.equal(existsInList('3', list), false);
  });

  test('false όταν το id είναι null', () => {
    assert.equal(existsInList(null, list), false);
  });

  test('συγκρίνει ως string — δουλεύει και με αριθμητικά ids', () => {
    assert.equal(existsInList('1', [{ id: 1 }]), true);
  });

  test('δέχεται εναλλακτικό κλειδί', () => {
    assert.equal(existsInList('a', [{ folderId: 'a' }], 'folderId'), true);
  });
});

describe('checkFoldersPresent', () => {
  const folders = [{ id: 'inbox' }, { id: 'review' }, { id: 'ticketed' }, { id: 'skipped' }];
  const values = {
    zohoMailInboxFolderId: 'inbox',
    zohoMailReviewFolderId: 'review',
    zohoMailTicketedFolderId: 'ticketed',
    zohoMailSkippedFolderId: 'skipped',
  };

  test('ok όταν υπάρχουν και οι τέσσερις', () => {
    assert.deepEqual(checkFoldersPresent(values, folders), { ok: true, missing: [] });
  });

  test('αναφέρει τα ονόματα των πεδίων που λείπουν', () => {
    const partial = { ...values, zohoMailSkippedFolderId: 'ανύπαρκτο' };
    const result = checkFoldersPresent(partial, folders);
    assert.equal(result.ok, false);
    assert.deepEqual(result.missing, ['zohoMailSkippedFolderId']);
  });

  test('όλα λείπουν', () => {
    const result = checkFoldersPresent({}, folders);
    assert.equal(result.ok, false);
    assert.equal(result.missing.length, 4);
  });

  // ── D24: ο φάκελος έκβασης ελέγχεται μόνο όταν τον χρησιμοποιεί το
  // disposition. Χωρίς αυτό, ένα σύστημα ρυθμισμένο σε `label` θα ανέφερε
  // ψευδώς «λείπει φάκελος» για κάτι που δεν χρειάζεται καν.
  test('φάκελος έκβασης σε label δεν ελέγχεται καθόλου', () => {
    const labelled = {
      zohoMailInboxFolderId: 'inbox',
      zohoMailReviewDisposition: 'label',
      zohoMailTicketedDisposition: 'label',
      zohoMailSkippedDisposition: 'label',
    };
    assert.deepEqual(checkFoldersPresent(labelled, folders), {
      ok: true,
      missing: [],
    });
  });

  test('το inbox ελέγχεται πάντα, ό,τι κι αν λέει το disposition', () => {
    const result = checkFoldersPresent(
      { zohoMailReviewDisposition: 'label' },
      folders,
    );
    assert.equal(result.ok, false);
    assert.ok(result.missing.includes('zohoMailInboxFolderId'));
  });

  test('σε both ο φάκελος εξακολουθεί να απαιτείται', () => {
    const result = checkFoldersPresent(
      { zohoMailInboxFolderId: 'inbox', zohoMailReviewDisposition: 'both' },
      folders,
    );
    assert.equal(result.ok, false);
    assert.ok(result.missing.includes('zohoMailReviewFolderId'));
  });

  test('απουσία disposition σημαίνει move — ο φάκελος απαιτείται', () => {
    const result = checkFoldersPresent(
      { zohoMailInboxFolderId: 'inbox' },
      folders,
    );
    assert.equal(result.ok, false);
    assert.deepEqual(result.missing, [
      'zohoMailReviewFolderId',
      'zohoMailTicketedFolderId',
      'zohoMailSkippedFolderId',
    ]);
  });
});

describe('checkOrgAccessible', () => {
  const organizations = [
    { id: '660405058', accessible: false },
    { id: '919565358', accessible: true },
    { id: '111', accessible: null },
  ];

  test('ok όταν accessible === true', () => {
    assert.equal(checkOrgAccessible('919565358', organizations), 'ok');
  });

  test('inaccessible όταν accessible === false', () => {
    assert.equal(checkOrgAccessible('660405058', organizations), 'inaccessible');
  });

  test('inaccessible όταν accessible === null (άγνωστο δεν αρκεί)', () => {
    assert.equal(checkOrgAccessible('111', organizations), 'inaccessible');
  });

  test('missing όταν το org δεν υπάρχει στη λίστα', () => {
    assert.equal(checkOrgAccessible('999', organizations), 'missing');
  });
});

describe('checkModelSupported', () => {
  const models = [
    { id: 'a', supportsStructuredOutputs: true },
    { id: 'b', supportsStructuredOutputs: false },
  ];

  test('ok όταν υποστηρίζει structured outputs', () => {
    assert.equal(checkModelSupported('a', models), 'ok');
  });

  test('unsupported όταν δεν υποστηρίζει', () => {
    assert.equal(checkModelSupported('b', models), 'unsupported');
  });

  test('missing όταν δεν υπάρχει στη λίστα', () => {
    assert.equal(checkModelSupported('c', models), 'missing');
  });
});

describe('computeWriteTestValue', () => {
  test('πάντα current + 1', () => {
    assert.equal(computeWriteTestValue(50), 51);
    assert.equal(computeWriteTestValue(1), 2);
  });
});

describe('noSecretLeak', () => {
  test('true όταν το secret δεν εμφανίζεται', () => {
    assert.equal(noSecretLeak('όλα καλά', 'my-secret-token'), true);
  });

  test('false όταν το secret εμφανίζεται', () => {
    assert.equal(noSecretLeak('token: my-secret-token', 'my-secret-token'), false);
  });

  test('true όταν δεν υπάρχει secret να ελεγχθεί', () => {
    assert.equal(noSecretLeak('οτιδήποτε', ''), true);
  });
});

describe('computeExitCode', () => {
  test('2 όταν το instance δεν είναι προσβάσιμο', () => {
    assert.equal(computeExitCode({ reachable: false, results: [] }), 2);
  });

  test('0 όταν όλα πέρασαν', () => {
    assert.equal(
      computeExitCode({ reachable: true, results: [{ status: 'ok' }, { status: 'ok' }] }),
      0,
    );
  });

  test('1 όταν κάποιος έλεγχος απέτυχε', () => {
    assert.equal(
      computeExitCode({ reachable: true, results: [{ status: 'ok' }, { status: 'fail' }] }),
      1,
    );
  });

  test('0 όταν υπάρχουν μόνο warnings, χωρίς αποτυχίες', () => {
    assert.equal(
      computeExitCode({ reachable: true, results: [{ status: 'ok' }, { status: 'warn' }] }),
      0,
    );
  });
});
