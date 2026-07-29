/**
 * Tests για τα κοινά helpers του zoho-common.mjs (T55).
 *
 *   node --test scripts/
 *
 * Μηδέν dependencies — node:test (Node 18+). Καμία δικτυακή κλήση.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join, sep } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { defaultEnvPath, loadEnv } from './zoho-common.mjs';

describe('defaultEnvPath (T55 — άγκυρα η θέση του script, όχι το cwd)', () => {
  test('ανεβαίνει ένα επίπεδο από scripts/ και μπαίνει σε apps/api/.env', () => {
    const scriptUrl = pathToFileURL('/repo/scripts/zoho-discover.mjs').href;
    const path = defaultEnvPath(scriptUrl);
    assert.equal(path, ['', 'repo', 'apps', 'api', '.env'].join(sep));
  });

  test('ανεξάρτητο από το process.cwd', () => {
    const scriptUrl = pathToFileURL('/repo/scripts/smoke-admin-api.mjs').href;
    const expected = defaultEnvPath(scriptUrl);

    const originalCwd = process.cwd();
    process.chdir(tmpdir());
    try {
      assert.equal(defaultEnvPath(scriptUrl), expected);
    } finally {
      process.chdir(originalCwd);
    }
  });

  test('διαφορετική τοποθεσία repo δίνει διαφορετικό path — δεν είναι σταθερό string', () => {
    const a = defaultEnvPath(pathToFileURL('/one/repo/scripts/x.mjs').href);
    const b = defaultEnvPath(pathToFileURL('/other/place/scripts/x.mjs').href);
    assert.notEqual(a, b);
    assert.ok(a.endsWith(['apps', 'api', '.env'].join(sep)));
    assert.ok(b.endsWith(['apps', 'api', '.env'].join(sep)));
  });
});

describe('loadEnv με απόλυτο path (T55 — δεν χρειάζεται αλλαγή, μόνο επιβεβαίωση)', () => {
  test('απόλυτο path περνά ανέπαφο μέσα από resolve(process.cwd(), file) — ίδιο ανεξαρτήτως cwd', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zoho-common-test-'));
    const absPath = join(dir, '.env');
    writeFileSync(absPath, 'FOO=bar\n');

    const originalCwd = process.cwd();
    process.chdir(tmpdir());
    try {
      const env = loadEnv(absPath);
      assert.deepEqual(env, { FOO: 'bar' });
    } finally {
      process.chdir(originalCwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
