/**
 * Tests για τα pure helpers του start-all: το parsing των ορισμάτων και η
 * σύνθεση των δύο εντολών. Κανένα process δεν ξεκινά.
 *
 *   pnpm test:scripts
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { parseArgs, serviceCommands } from './start-all.mjs';

describe('parseArgs', () => {
  test('χωρίς ορίσματα δίνει build και τις προεπιλεγμένες θύρες', () => {
    const options = parseArgs([]);

    assert.equal(options.build, true);
    assert.equal(options.webHost, '127.0.0.1');
    assert.equal(options.webPort, '3001');
  });

  test('το --no-build παραλείπει το build', () => {
    assert.equal(parseArgs(['--no-build']).build, false);
  });

  test('οι θύρες και ο host αλλάζουν από ορίσματα', () => {
    const options = parseArgs(['--web-host', '0.0.0.0', '--web-port', '4000']);

    assert.equal(options.webHost, '0.0.0.0');
    assert.equal(options.webPort, '4000');
  });

  test('το σκέτο -- αγνοείται: το pnpm το περνά αυτούσιο στο script', () => {
    const options = parseArgs(['--', '--no-build']);

    assert.equal(options.build, false);
  });

  test('άγνωστο όρισμα πετά με ρητό μήνυμα', () => {
    assert.throws(() => parseArgs(['--τυχαίο']), /--τυχαίο/);
  });

  test('όρισμα που περιμένει τιμή και δεν την έχει πετά', () => {
    assert.throws(() => parseArgs(['--web-port']), /--web-port/);
  });
});

describe('serviceCommands', () => {
  test('το api τρέχει μέσα από το filter του pnpm, ώστε να βρει το .env του', () => {
    const [api] = serviceCommands({ webHost: '127.0.0.1', webPort: '3001' });

    assert.equal(api.name, 'api');
    assert.deepEqual(api.args, [
      '--filter',
      '@auto-tickets/api',
      'start:prod',
    ]);
    // Το api διαβάζει θύρα και ρυθμίσεις από το δικό του .env (D21) — το
    // script δεν του επιβάλλει τίποτα.
    assert.deepEqual(api.env, {});
  });

  test('το web παίρνει HOST και PORT ως env, όχι ως ορίσματα του nuxt', () => {
    const [, web] = serviceCommands({ webHost: '127.0.0.1', webPort: '3001' });

    assert.equal(web.name, 'web');
    assert.deepEqual(web.args, ['--filter', '@auto-tickets/web', 'preview']);
    assert.deepEqual(web.env, { HOST: '127.0.0.1', PORT: '3001' });
  });

  test('ο host περνά αυτούσιος — η δέσμευση εκτός localhost είναι επιλογή του χρήστη', () => {
    const [, web] = serviceCommands({ webHost: '0.0.0.0', webPort: '8080' });

    assert.deepEqual(web.env, { HOST: '0.0.0.0', PORT: '8080' });
  });
});
