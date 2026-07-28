/**
 * Tests για τα pure helpers του zoho-discover.
 *
 *   node --test scripts/
 *
 * Μηδέν dependencies — node:test (Node 18+). Καμία δικτυακή κλήση.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { resolveOrgTargets, describeAuthError } from './zoho-discover.mjs';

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
