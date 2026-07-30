/**
 * Tests για τα pure helpers του zoho-discover.
 *
 *   node --test scripts/
 *
 * Μηδέν dependencies — node:test (Node 18+). Καμία δικτυακή κλήση.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveOrgTargets, describeAuthError, toLabelList, describeLabelsScopeError, resolveEnvFile,
} from './zoho-discover.mjs';

const ORGS = [
  { orgId: '660405058', name: 'Pointer', portal: 'pointergr' },
  { orgId: '919565358', name: 'pointergr1774953979901', portal: 'pointergr1774953979901' },
];

describe('resolveOrgTargets', () => {
  test('το --org περιορίζει σε ένα org', () => {
    const { targets } = resolveOrgTargets({ orgList: ORGS, orgSelect: '919565358' });
    assert.deepEqual(targets.map((o) => o.orgId), ['919565358']);
  });

  test('το --org που δεν υπάρχει στη λίστα είναι σφάλμα', () => {
    assert.throws(
      () => resolveOrgTargets({ orgList: ORGS, orgSelect: '123' }),
      /δεν υπάρχει/,
    );
  });

  test('χωρίς --org χρησιμοποιεί το ZOHO_DESK_ORG_ID από το env', () => {
    const { targets, reason } = resolveOrgTargets({ orgList: ORGS, envOrgId: '919565358' });
    assert.deepEqual(targets.map((o) => o.orgId), ['919565358']);
    assert.match(reason, /ZOHO_DESK_ORG_ID/);
  });

  test('το --all-orgs υπερισχύει του env και σαρώνει όλα', () => {
    const { targets } = resolveOrgTargets({ orgList: ORGS, envOrgId: '919565358', allOrgs: true });
    assert.deepEqual(targets.map((o) => o.orgId), ['660405058', '919565358']);
  });

  test('το --org υπερισχύει του env', () => {
    const { targets } = resolveOrgTargets({ orgList: ORGS, orgSelect: '660405058', envOrgId: '919565358' });
    assert.deepEqual(targets.map((o) => o.orgId), ['660405058']);
  });

  test('env org που δεν υπάρχει στη λίστα → σάρωση όλων με προειδοποίηση', () => {
    const { targets, warning } = resolveOrgTargets({ orgList: ORGS, envOrgId: '999' });
    assert.deepEqual(targets.map((o) => o.orgId), ['660405058', '919565358']);
    assert.match(warning, /999/);
  });

  test('χωρίς env και χωρίς flags σαρώνει όλα τα orgs', () => {
    const { targets, reason, warning } = resolveOrgTargets({ orgList: ORGS });
    assert.deepEqual(targets.map((o) => o.orgId), ['660405058', '919565358']);
    assert.equal(reason, null);
    assert.equal(warning, null);
  });
});

describe('describeAuthError', () => {
  test('το OAUTH_ORG_MISMATCH δεν αναφέρεται ως θέμα scope', () => {
    const msg = describeAuthError(403, {
      errorCode: 'OAUTH_ORG_MISMATCH',
      message: 'The OAuthToken is not valid for specified organization.',
    });
    assert.match(msg, /OAUTH_ORG_MISMATCH/);
    assert.doesNotMatch(msg, /scope/i);
  });

  test('άγνωστο errorCode εμφανίζεται αυτούσιο με το μήνυμά του', () => {
    const msg = describeAuthError(403, { errorCode: 'NO_PERMISSION', message: 'Δεν επιτρέπεται' });
    assert.match(msg, /NO_PERMISSION/);
    assert.match(msg, /Δεν επιτρέπεται/);
  });

  test('401/403 χωρίς errorCode αποδίδεται σε scope', () => {
    assert.match(describeAuthError(401, {}), /scope/i);
    assert.match(describeAuthError(403, {}), /scope/i);
  });

  test('το 404 εξηγείται ως ανύπαρκτο, όχι ως scope', () => {
    const msg = describeAuthError(404, {});
    assert.doesNotMatch(msg, /scope/i);
    assert.match(msg, /δεν υπάρχει/);
  });

  test('άλλα status δείχνουν το σώμα της απάντησης', () => {
    const msg = describeAuthError(500, { boom: true });
    assert.match(msg, /500/);
    assert.match(msg, /boom/);
  });
});

describe('toLabelList (D24, σχήμα επιβεβαιωμένο ζωντανά 2026-07-30)', () => {
  test('μαπάρει labelId/displayName σε {labelId, name}', () => {
    const list = toLabelList({
      data: [
        {
          sequence: 1,
          labelId: 'L1',
          color: '#FFD700',
          tagId: 'L1',
          displayName: 'Review',
          URI: 'https://mail.zoho.com/api/accounts/ACC/labels/L1',
        },
      ],
    });
    assert.deepEqual(list, [{ labelId: 'L1', name: 'Review' }]);
  });

  test('ετικέτα χωρίς displayName παίρνει το labelId ως όνομα', () => {
    const list = toLabelList({ data: [{ labelId: 'L2' }] });
    assert.deepEqual(list, [{ labelId: 'L2', name: 'L2' }]);
  });

  test('κενό ή απόν data δίνει άδεια λίστα χωρίς exception', () => {
    assert.deepEqual(toLabelList({ data: [] }), []);
    assert.deepEqual(toLabelList({}), []);
    assert.deepEqual(toLabelList(null), []);
  });
});

describe('resolveEnvFile (T55 — ρητό --env-file υπερισχύει πάντα του default)', () => {
  const DEFAULT = '/repo/apps/api/.env';

  test('χωρίς --env-file χρησιμοποιεί το default', () => {
    const { envFile } = resolveEnvFile([], DEFAULT);
    assert.equal(envFile, DEFAULT);
  });

  test('ρητό --env-file υπερισχύει του default', () => {
    const { envFile } = resolveEnvFile(['--env-file', '.env.production'], DEFAULT);
    assert.equal(envFile, '.env.production');
  });

  test('label μένει "default" με το (απόλυτο) default path — καμία σιωπηλή παλινδρόμηση', () => {
    const { label } = resolveEnvFile([], DEFAULT);
    assert.equal(label, 'default');
  });

  test('label βγαίνει από το filename του ρητού --env-file', () => {
    const { label } = resolveEnvFile(['--env-file', '.env.production'], DEFAULT);
    assert.equal(label, 'production');
  });
});

describe('describeLabelsScopeError (D24 — GET /labels χωρίς scope)', () => {
  test('401 INVALID_OAUTHSCOPE δίνει χρήσιμο μήνυμα με το scope και την εντολή διόρθωσης — δεν πετά', () => {
    const msg = describeLabelsScopeError(401, {
      errorCode: 'INVALID_OAUTHSCOPE',
      message: 'OAuth scope mismatch',
    });
    assert.match(msg, /401/);
    assert.match(msg, /INVALID_OAUTHSCOPE/);
    assert.match(msg, /ZohoMail\.tags\.READ/);
    assert.match(msg, /zoho:discover --exchange-code/);
  });

  test('401 χωρίς errorCode αποδίδεται στο ίδιο σενάριο scope', () => {
    const msg = describeLabelsScopeError(401, {});
    assert.match(msg, /scope/i);
    assert.match(msg, /ZohoMail\.tags\.READ/);
  });

  test('άλλο status (π.χ. 500) πέφτει στο γενικό describeAuthError, όχι στο μήνυμα scope', () => {
    const msg = describeLabelsScopeError(500, { boom: true });
    assert.doesNotMatch(msg, /ZohoMail\.tags\.READ/);
    assert.match(msg, /500/);
  });

  test('OAUTH_ORG_MISMATCH σε 403 δεν αναφέρεται ως θέμα scope ετικετών', () => {
    const msg = describeLabelsScopeError(403, {
      errorCode: 'OAUTH_ORG_MISMATCH',
      message: 'not valid for this organization',
    });
    assert.doesNotMatch(msg, /ZohoMail\.tags\.READ/);
    assert.match(msg, /OAUTH_ORG_MISMATCH/);
  });
});
