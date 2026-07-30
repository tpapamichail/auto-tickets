#!/usr/bin/env node
/**
 * Zoho discovery — μαζεύει όλα τα IDs που χρειάζεται το .env.
 *
 *   node scripts/zoho-discover.mjs                    # discovery + snapshot, apps/api/.env
 *   node scripts/zoho-discover.mjs --env-file .env.production   # άλλο env file
 *   node scripts/zoho-discover.mjs --all-orgs         # σάρωση όλων των Desk orgs
 *   node scripts/zoho-discover.mjs --diff a.json b.json
 *
 * Default env file: apps/api/.env, με άγκυρα τη θέση του script (D21, T55) —
 * όχι το cwd. Δουλεύει από όποιον κατάλογο κι αν τρέξει, χωρίς --env-file.
 *
 * Το Desk περιορίζεται από μόνο του στο ZOHO_DESK_ORG_ID του env — δες
 * resolveOrgTargets(). Χωρίς αυτό (ή με --all-orgs) σαρώνει όλα τα orgs,
 * οπότε είναι αναμενόμενο να δεις 403 σε όσα δεν καλύπτει το token.
 *
 * Μηδέν dependencies — native fetch (Node 18+).
 * Δεν τυπώνει και δεν αποθηκεύει ΠΟΤΕ tokens.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { basename } from 'node:path';

import {
  C, say, head, ok, warn, fail,
  loadEnv, need, getAccessToken, post, get, tryGet, describeAuthError, defaultEnvPath,
} from './zoho-common.mjs';

const OUT_DIR = '.zoho-discovery';

/** Ρυθμίζονται από τα CLI flags στο main(). */
let folderFilter = null; // --folder <κείμενο>
let orgSelect = null; // --org <id>
let allOrgs = false; // --all-orgs
let createFolders = false; // --create-folders

/** Οι φάκελοι εργασίας του service. */
const WORK_FOLDERS = ['Review', 'Ticketed', 'Skipped'];

// Τα output/env/auth/http helpers μετακόμισαν στο zoho-common.mjs — το
// zoho-attachments-probe.mjs τα χρειάζεται αυτούσια. Re-export εδώ ό,τι
// καλύπτει το zoho-discover.test.mjs, ώστε το test να μη χρειαστεί αλλαγή.
export { describeAuthError } from './zoho-common.mjs';

/**
 * Μαπάρει την ωμή απάντηση του `GET /accounts/{id}/labels` σε
 * `{labelId, name}`. Σχήμα **επιβεβαιωμένο** ζωντανά (2026-07-30, D24): το
 * όνομα είναι `displayName` — το `labelName` δεν υπάρχει στην απάντηση. Ίδιο
 * σκεπτικό με το `MailLabel` του api: ποτέ κενό όνομα, fallback στο id.
 */
export function toLabelList(json) {
  return (json?.data ?? []).map((l) => {
    const labelId = String(l.labelId ?? l.id ?? '');
    return { labelId, name: l.displayName ?? l.labelName ?? l.name ?? labelId };
  });
}

/**
 * Μήνυμα για αποτυχία ανάγνωσης ετικετών, στο μοτίβο του υπάρχοντος μηνύματος
 * για `folders.CREATE` (`discoverMail`, --create-folders): ποιο scope λείπει
 * και τι να κάνει ο χρήστης. Δεν πετά ποτέ — απλή string, ο καλών αποφασίζει
 * τι θα κάνει (D24: το 401 INVALID_OAUTHSCOPE είναι αναμενόμενη κατάσταση
 * σήμερα, όχι σφάλμα του script).
 */
export function describeLabelsScopeError(status, json) {
  const code = json?.errorCode;
  if (status === 401 && (code === 'INVALID_OAUTHSCOPE' || !code)) {
    return (
      `${status}${code ? ` ${code}` : ''} — λείπει scope ανάγνωσης ετικετών από το σημερινό token (D24, αναμενόμενο μέχρι να ανανεωθεί).\n` +
      '    Το scope είναι ZohoMail.tags.READ — ζωντανά επιβεβαιωμένο (2026-07-30, D24), όχι πια εικασία από την τεκμηρίωση.\n' +
      '    Κάνε νέο Generate Code για Mail προσθέτοντας το scope, μετά:\n' +
      '    pnpm zoho:discover --exchange-code <code> --service MAIL'
    );
  }
  return describeAuthError(status, json);
}

/** Ανταλλαγή authorization code → refresh token (μιας χρήσης, λήγει γρήγορα). */
async function exchangeCode(env, code, service) {
  head(`Ανταλλαγή code → refresh token (${service})`);

  const res = await fetch(`${env.ZOHO_ACCOUNTS_BASE_URL}/oauth/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: env.ZOHO_CLIENT_ID,
      client_secret: env.ZOHO_CLIENT_SECRET,
      code,
    }),
  });

  const json = await res.json().catch(() => ({}));

  if (json.error === 'invalid_code') {
    fail('invalid_code — το code έληξε ή έχει ήδη χρησιμοποιηθεί.');
    say(`  ${C.dim}Κάνε νέο Generate Code και τρέξε αυτή την εντολή αμέσως (λήγει σε λίγα λεπτά).${C.r}`);
    process.exit(1);
  }
  if (!json.refresh_token) {
    fail(`Δεν επιστράφηκε refresh_token: ${JSON.stringify(json).slice(0, 300)}`);
    say(`  ${C.dim}Το Zoho δίνει refresh_token μόνο την πρώτη φορά που χρησιμοποιείται ένα code.${C.r}`);
    process.exit(1);
  }

  ok('Επιτυχία. Βάλε στο .env:');
  say(`\n  ZOHO_${service}_REFRESH_TOKEN=${json.refresh_token}\n`);
  if (json.scope) say(`  ${C.dim}scopes: ${json.scope}${C.r}\n`);
  warn('Ο refresh token δεν λήγει — φύλαξέ τον. Μην τον κάνεις commit.');
}

// ── discovery ────────────────────────────────────────────────
async function discoverMail(env) {
  head('Zoho Mail');
  const token = await getAccessToken(env, 'MAIL');
  ok('access token OK');

  const accounts = await tryGet('accounts', `${env.ZOHO_MAIL_BASE_URL}/api/accounts`, token);
  if (!accounts?.data?.length) {
    fail('Κανένας λογαριασμός Mail. Έλεγξε το scope ZohoMail.accounts.READ.');
    return null;
  }

  const list = accounts.data.map((a) => ({
    accountId: String(a.accountId),
    email: a.primaryEmailAddress ?? a.mailboxAddress ?? '(άγνωστο)',
    displayName: a.accountDisplayName ?? '',
  }));

  say(`\n  ${C.b}Accounts${C.r}`);
  for (const a of list) say(`    ${a.accountId}  ${a.email} ${C.dim}${a.displayName}${C.r}`);

  const account = list[0];
  if (list.length > 1) warn(`Βρέθηκαν ${list.length} accounts — χρησιμοποιώ το πρώτο (${account.email}).`);

  const foldersUrl = `${env.ZOHO_MAIL_BASE_URL}/api/accounts/${account.accountId}/folders`;
  let foldersRes = await tryGet('folders', foldersUrl, token);

  // --create-folders: idempotent δημιουργία των φακέλων εργασίας
  if (createFolders) {
    const existing = new Set((foldersRes?.data ?? []).map((f) => f.folderName.toLowerCase()));
    let created = 0;
    for (const name of WORK_FOLDERS) {
      if (existing.has(name.toLowerCase())) {
        ok(`φάκελος "${name}" υπάρχει ήδη`);
        continue;
      }
      const res = await post(foldersUrl, token, { folderName: name });
      if (res.ok) {
        ok(`φάκελος "${name}" δημιουργήθηκε`);
        created++;
      } else if (res.status === 401 || res.status === 403) {
        fail(`Δημιουργία "${name}": ${res.status} — λείπει το scope ZohoMail.folders.CREATE.`);
        say(`  ${C.dim}Κάνε νέο Generate Code για Mail προσθέτοντας ZohoMail.folders.CREATE${C.r}`);
        break;
      } else {
        fail(`Δημιουργία "${name}": HTTP ${res.status} — ${JSON.stringify(res.json).slice(0, 200)}`);
      }
    }
    if (created) foldersRes = await tryGet('folders (ξανά)', foldersUrl, token);
  }

  const folders = (foldersRes?.data ?? []).map((f) => ({
    folderId: String(f.folderId),
    name: f.folderName,
    path: f.path ?? '',
    type: f.folderType ?? '',
    messages: f.messageCount ?? null,
  }));

  // Με ~150 φακέλους η πλήρης λίστα είναι αδιάβαστη — φιλτράρισε με --folder
  const SYSTEM = ['Inbox', 'Sent', 'Drafts', 'Spam', 'Trash', 'Outbox', 'Archive', 'Templates', 'Snoozed'];
  const shown = folderFilter
    ? folders.filter((f) => f.name.toLowerCase().includes(folderFilter.toLowerCase()))
    : folders.filter((f) => SYSTEM.includes(f.name) || /review|ticketed|skipped/i.test(f.name));

  say(`\n  ${C.b}Folders${C.r} ${C.dim}(${shown.length} από ${folders.length})${C.r}`);
  for (const f of shown) {
    say(`    ${f.folderId.padEnd(20)} ${f.name.padEnd(26)} ${C.dim}${f.type}${C.r}`);
  }
  if (!folderFilter && folders.length > shown.length) {
    say(`    ${C.dim}… +${folders.length - shown.length} custom φάκελοι — ψάξε με: --folder <κείμενο>${C.r}`);
  }
  say(`    ${C.dim}(όλοι οι φάκελοι είναι στο snapshot)${C.r}`);

  // Ετικέτες (D24) — GET /labels. Καμία δημιουργία (χωρίς --create-labels,
  // δεν υπάρχει τέτοια απόφαση, δες plan/tasks/T53). Το try/catch είναι
  // σκόπιμα ξεχωριστό από τη λίστα φακέλων παραπάνω: ό,τι κι αν συμβεί εδώ
  // (401 λόγω scope, timeout, ό,τι άλλο) δεν πρέπει να επηρεάσει τους
  // φακέλους — αυτοί έχουν ήδη τυπωθεί.
  let labels = [];
  try {
    const labelsUrl = `${env.ZOHO_MAIL_BASE_URL}/api/accounts/${account.accountId}/labels`;
    const labelsRaw = await get(labelsUrl, token);
    if (labelsRaw.ok) {
      labels = toLabelList(labelsRaw.json);
    } else {
      warn(`Ετικέτες: ${describeLabelsScopeError(labelsRaw.status, labelsRaw.json)}`);
    }
  } catch (e) {
    warn(`Ετικέτες: ${e.message}`);
  }

  say(`\n  ${C.b}Labels${C.r} ${C.dim}(${labels.length})${C.r}`);
  for (const l of labels) say(`    ${l.labelId.padEnd(20)} ${l.name}`);
  if (!labels.length) {
    say(`    ${C.dim}(καμία — δες το μήνυμα scope παραπάνω, ή ο λογαριασμός δεν έχει ετικέτες)${C.r}`);
  }

  return { account, accounts: list, folders, labels };
}

/**
 * Ποιο env file θα χρησιμοποιηθεί, και το label του για το snapshot (T55).
 *
 * Ρητό `--env-file` υπερισχύει πάντα του default — σχετικό path παραμένει
 * ως προς το cwd (το `loadEnv` το επιλύει), ο χρήστης που γράφει
 * `--env-file .env.production` εννοεί «εδώ που στέκομαι».
 *
 * Το label βγαίνει από το filename, όχι το πλήρες path (π.χ. `apps/api/.env`
 * δίνει το ίδιο label με `.env`) — αλλιώς το snapshot filename κουβαλάει
 * slashes και σκάει το writeFileSync (T40: το .env μετακόμισε σε apps/api/).
 *
 * @param {string[]} args `process.argv.slice(2)`
 * @param {string} defaultEnvFile απόλυτο path — βλ. `defaultEnvPath()`
 * @returns {{ envFile: string, label: string }}
 */
export function resolveEnvFile(args, defaultEnvFile) {
  const fileIdx = args.indexOf('--env-file');
  const envFile = fileIdx !== -1 ? args[fileIdx + 1] : defaultEnvFile;
  const label = basename(envFile).replace(/^\.env\.?/, '') || 'default';
  return { envFile, label };
}

/**
 * Ποια Desk orgs θα ρωτηθούν.
 *
 * Το token συνήθως καλύπτει ένα μόνο org, οπότε η σάρωση όλων παράγει 403 σε
 * όσα δεν καλύπτει. Προτεραιότητα: --org → --all-orgs → ZOHO_DESK_ORG_ID του
 * env → όλα. Το τελευταίο έχει νόημα μόνο για πρώτη ανακάλυψη ή demo↔prod diff.
 */
export function resolveOrgTargets({ orgList, orgSelect = null, envOrgId = null, allOrgs = false }) {
  const none = { reason: null, warning: null };

  if (orgSelect) {
    const targets = orgList.filter((o) => o.orgId === orgSelect);
    if (!targets.length) {
      throw new Error(
        `Το --org ${orgSelect} δεν υπάρχει. Διαθέσιμα: ${orgList.map((o) => o.orgId).join(', ')}`,
      );
    }
    return { ...none, targets, reason: `--org ${orgSelect}` };
  }

  if (allOrgs) return { ...none, targets: orgList, reason: '--all-orgs — σάρωση όλων' };

  if (envOrgId) {
    const targets = orgList.filter((o) => o.orgId === envOrgId);
    if (targets.length) {
      return { ...none, targets, reason: `ZOHO_DESK_ORG_ID=${envOrgId} από το env · --all-orgs για όλα` };
    }
    return {
      ...none,
      targets: orgList,
      warning: `Το ZOHO_DESK_ORG_ID=${envOrgId} του env δεν αντιστοιχεί σε κανένα org — σαρώνω όλα.`,
    };
  }

  return { ...none, targets: orgList };
}

async function discoverDesk(env) {
  head('Zoho Desk');
  const token = await getAccessToken(env, 'DESK');
  ok('access token OK');

  const orgs = await tryGet('organizations', `${env.ZOHO_DESK_BASE_URL}/api/v1/organizations`, token);
  if (!orgs?.data?.length) {
    fail('Κανένας organization. Έλεγξε το scope Desk.basic.READ.');
    return null;
  }

  const orgList = orgs.data.map((o) => ({
    orgId: String(o.id),
    name: o.companyName ?? o.portalName ?? '(άγνωστο)',
    portal: o.portalName ?? '',
  }));

  say(`\n  ${C.b}Organizations${C.r}`);
  for (const o of orgList) say(`    ${o.orgId.padEnd(20)} ${o.name} ${C.dim}${o.portal}${C.r}`);

  let targets;
  try {
    const picked = resolveOrgTargets({ orgList, orgSelect, envOrgId: env.ZOHO_DESK_ORG_ID, allOrgs });
    targets = picked.targets;
    if (picked.warning) warn(picked.warning);
    if (picked.reason) say(`  ${C.dim}org: ${picked.reason}${C.r}`);
  } catch (e) {
    fail(e.message);
    process.exit(1);
  }

  const byOrg = {};
  for (const o of targets) {
    const H = { orgId: o.orgId };
    const depRes = await tryGet(
      `departments (${o.name})`,
      `${env.ZOHO_DESK_BASE_URL}/api/v1/departments?isEnabled=true`,
      token,
      H,
      'Το token δεν έχει πρόσβαση σε αυτό το org (όχι θέμα scope, αν άλλο org δουλεύει).',
    );
    byOrg[o.orgId] = (depRes?.data ?? []).map((d) => ({
      id: String(d.id),
      name: d.name,
      isDefault: !!d.isDefault,
    }));

    say(`\n  ${C.b}Departments${C.r} ${C.dim}· org ${o.orgId} (${o.name})${C.r}`);
    if (!byOrg[o.orgId].length) {
      say(`    ${C.dim}(κανένα — δες το warning παραπάνω)${C.r}`);
    }
    for (const d of byOrg[o.orgId]) {
      say(`    ${d.id.padEnd(22)} ${d.name}${d.isDefault ? `  ${C.dim}(default)${C.r}` : ''}`);
    }
  }

  // Προτίμησε το org στο οποίο το token έχει όντως πρόσβαση: με πολλαπλά orgs
  // (demo + production) το token συνήθως δουλεύει μόνο στο ένα.
  const org = targets.find((o) => byOrg[o.orgId]?.length) ?? targets[0];
  if (org !== targets[0]) {
    warn(`Το token δεν έχει πρόσβαση στο org ${targets[0].orgId} (${targets[0].name}) — χρησιμοποιώ το ${org.orgId} (${org.name}).`);
  }
  const H = { orgId: org.orgId };
  const departments = byOrg[org.orgId] ?? [];

  // Ticket fields — δείχνει αν υπάρχει picklist `category` (δες plan/DECISIONS.md D4)
  const fieldsRes = await tryGet(
    'ticket fields',
    `${env.ZOHO_DESK_BASE_URL}/api/v1/organizationFields?module=tickets`,
    token,
    H,
    'Πρόσθεσε Desk.settings.READ στα Desk scopes αν θέλεις αυτή την πληροφορία.',
  );

  let ticketFields = null;
  if (fieldsRes?.data) {
    ticketFields = fieldsRes.data.map((f) => ({
      apiName: f.apiName,
      label: f.displayLabel,
      type: f.type,
      custom: !!f.isCustomField,
      allowedValues: (f.allowedValues ?? []).map((v) => v.value ?? v.name ?? String(v)),
    }));

    const category = ticketFields.find((f) => /^category$/i.test(f.apiName));
    say(`\n  ${C.b}Ticket fields${C.r} ${C.dim}(${ticketFields.length} συνολικά)${C.r}`);
    if (category) {
      warn(`Υπάρχει πεδίο "category" (${category.type}). Το plan/DECISIONS.md D4 υποθέτει ότι ΔΕΝ υπάρχει.`);
      if (category.allowedValues.length) {
        say(`    επιτρεπτές τιμές: ${category.allowedValues.join(', ')}`);
      }
    } else {
      ok('Δεν υπάρχει πεδίο "category" — συμφωνεί με το D4 (η κατηγορία πάει ως tag).');
    }
    const picklists = ticketFields.filter((f) => f.allowedValues.length);
    if (picklists.length) {
      say(`\n    ${C.dim}picklists:${C.r}`);
      for (const p of picklists) {
        say(`      ${p.apiName.padEnd(20)} ${C.dim}${p.allowedValues.slice(0, 8).join(' | ')}${p.allowedValues.length > 8 ? ' …' : ''}${C.r}`);
      }
    }
  }

  return { org, orgs: orgList, departments, departmentsByOrg: byOrg, ticketFields };
}

// ── env output ───────────────────────────────────────────────
function printEnvLines(mail, desk) {
  head('Γραμμές για το .env');

  const pick = (items, idField, ...names) => {
    for (const n of names) {
      const it = items.find((x) => x.name.toLowerCase() === n.toLowerCase());
      if (it) return it[idField];
    }
    return null;
  };

  const lines = [];
  if (mail) {
    lines.push(`ZOHO_MAIL_ACCOUNT_ID=${mail.account.accountId}`);
    const inbox = pick(mail.folders, 'folderId', 'Inbox');
    const review = pick(mail.folders, 'folderId', 'Review', 'NeedsReview', 'Needs Review');
    const ticketed = pick(mail.folders, 'folderId', 'Ticketed', 'Done');
    const skipped = pick(mail.folders, 'folderId', 'Skipped', 'Skip');
    lines.push(`ZOHO_MAIL_INBOX_FOLDER_ID=${inbox ?? '← διάλεξε από τη λίστα Folders'}`);
    // Οι τρεις φάκελοι-προορισμοί είναι πλέον προαιρετικοί (D24): χρειάζονται
    // μόνο όταν το αντίστοιχο ZOHO_MAIL_*_DISPOSITION είναι move ή both.
    lines.push(`ZOHO_MAIL_REVIEW_FOLDER_ID=${review ?? '← φτιάξε φάκελο "Review" και ξανατρέξε (μόνο αν disposition=move|both)'}`);
    lines.push(`ZOHO_MAIL_TICKETED_FOLDER_ID=${ticketed ?? '← φτιάξε φάκελο "Ticketed" και ξανατρέξε (μόνο αν disposition=move|both)'}`);
    lines.push(`ZOHO_MAIL_SKIPPED_FOLDER_ID=${skipped ?? '← φτιάξε φάκελο "Skipped" και ξανατρέξε (μόνο αν disposition=move|both)'}`);

    // Ετικέτες (D24) — χρειάζονται μόνο σε disposition=label|both. Χωρίς το
    // scope ZohoMail.tags.READ το mail.labels είναι κενό (δες discoverMail) —
    // οι γραμμές τυπώνονται πάντα, με το ίδιο fallback υπόδειξης.
    const reviewLabel = pick(mail.labels, 'labelId', 'Review', 'NeedsReview', 'Needs Review');
    const ticketedLabel = pick(mail.labels, 'labelId', 'Ticketed', 'Done');
    const skippedLabel = pick(mail.labels, 'labelId', 'Skipped', 'Skip');
    lines.push(`ZOHO_MAIL_REVIEW_LABEL_ID=${reviewLabel ?? '← προαιρετικό, μόνο αν disposition=label|both'}`);
    lines.push(`ZOHO_MAIL_TICKETED_LABEL_ID=${ticketedLabel ?? '← προαιρετικό, μόνο αν disposition=label|both'}`);
    lines.push(`ZOHO_MAIL_SKIPPED_LABEL_ID=${skippedLabel ?? '← προαιρετικό, μόνο αν disposition=label|both'}`);
  }
  if (desk) {
    lines.push(`ZOHO_DESK_ORG_ID=${desk.org.orgId}`);
    const dep = desk.departments.find((d) => d.isDefault) ?? desk.departments[0];
    lines.push(`ZOHO_DESK_DEFAULT_DEPARTMENT_ID=${dep ? dep.id : '← διάλεξε από τη λίστα Departments'}`);
  }

  say();
  for (const l of lines) say(`  ${l}`);
  say(`\n  ${C.dim}Οι φάκελοι Review/Ticketed/Skipped και οι αντίστοιχες ετικέτες μαντεύονται από το όνομα — επιβεβαίωσέ τους.${C.r}`);
}

// ── snapshot ─────────────────────────────────────────────────
function writeSnapshot(mail, desk, label) {
  mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = `${OUT_DIR}/${label}-${stamp}.json`;
  const snapshot = {
    capturedAt: new Date().toISOString(),
    label,
    mail: mail && {
      account: mail.account,
      accounts: mail.accounts,
      folders: mail.folders,
      labels: mail.labels,
    },
    desk: desk && {
      org: desk.org,
      orgs: desk.orgs,
      departments: desk.departments,
      departmentsByOrg: desk.departmentsByOrg,
      ticketFields: desk.ticketFields,
    },
  };
  writeFileSync(file, JSON.stringify(snapshot, null, 2));
  return file;
}

// ── diff ─────────────────────────────────────────────────────
function diffLists(label, a, b, keyFn, showFn) {
  const ma = new Map((a ?? []).map((x) => [keyFn(x), x]));
  const mb = new Map((b ?? []).map((x) => [keyFn(x), x]));
  const added = [...mb.keys()].filter((k) => !ma.has(k));
  const removed = [...ma.keys()].filter((k) => !mb.has(k));
  const changed = [...mb.keys()].filter(
    (k) => ma.has(k) && JSON.stringify(ma.get(k)) !== JSON.stringify(mb.get(k)),
  );

  if (!added.length && !removed.length && !changed.length) {
    ok(`${label}: καμία διαφορά`);
    return;
  }
  say(`\n  ${C.b}${label}${C.r}`);
  for (const k of removed) say(`    ${C.red}− ${showFn(ma.get(k))}${C.r}`);
  for (const k of added) say(`    ${C.g}+ ${showFn(mb.get(k))}${C.r}`);
  for (const k of changed) {
    say(`    ${C.y}~ ${showFn(ma.get(k))}${C.r}`);
    say(`      ${C.dim}→ ${showFn(mb.get(k))}${C.r}`);
  }
}

function runDiff(fileA, fileB) {
  const a = JSON.parse(readFileSync(fileA, 'utf8'));
  const b = JSON.parse(readFileSync(fileB, 'utf8'));

  head(`Diff: ${a.label} (${a.capturedAt}) → ${b.label} (${b.capturedAt})`);

  diffLists('Mail folders', a.mail?.folders, b.mail?.folders,
    (f) => f.name, (f) => `${f.name} · ${f.folderId}`);

  // Παλιά snapshots δεν έχουν labels (πριν το T53) — diffLists δέχεται
  // undefined όπως κάθε άλλη λίστα εδώ.
  diffLists('Mail labels', a.mail?.labels, b.mail?.labels,
    (l) => l.name, (l) => `${l.name} · ${l.labelId}`);

  diffLists('Desk departments', a.desk?.departments, b.desk?.departments,
    (d) => d.name, (d) => `${d.name} · ${d.id}${d.isDefault ? ' (default)' : ''}`);

  diffLists('Desk ticket fields', a.desk?.ticketFields, b.desk?.ticketFields,
    (f) => f.apiName, (f) => `${f.apiName} · ${f.type}${f.allowedValues?.length ? ` [${f.allowedValues.join('|')}]` : ''}`);

  if (a.mail?.account?.accountId !== b.mail?.account?.accountId) {
    say(`\n  ${C.y}! Mail accountId άλλαξε:${C.r} ${a.mail?.account?.accountId} → ${b.mail?.account?.accountId}`);
  }
  if (a.desk?.org?.orgId !== b.desk?.org?.orgId) {
    say(`\n  ${C.y}! Desk orgId άλλαξε:${C.r} ${a.desk?.org?.orgId} → ${b.desk?.org?.orgId}`);
  }
  say();
}

// ── main ─────────────────────────────────────────────────────
async function main() {
  const args = process.argv.slice(2);

  const diffIdx = args.indexOf('--diff');
  if (diffIdx !== -1) {
    const [fileA, fileB] = args.slice(diffIdx + 1);
    if (!fileA || !fileB) {
      fail('Χρήση: --diff <παλιό.json> <νέο.json>');
      process.exit(1);
    }
    runDiff(fileA, fileB);
    return;
  }

  const { envFile, label } = resolveEnvFile(args, defaultEnvPath(import.meta.url));

  const folderIdx = args.indexOf('--folder');
  if (folderIdx !== -1) folderFilter = args[folderIdx + 1] ?? null;

  const orgIdx = args.indexOf('--org');
  if (orgIdx !== -1) orgSelect = args[orgIdx + 1] ?? null;

  allOrgs = args.includes('--all-orgs');
  createFolders = args.includes('--create-folders');

  // --exchange-code: τρέχει μόνο του, πριν υπάρχουν refresh tokens
  const codeIdx = args.indexOf('--exchange-code');
  if (codeIdx !== -1) {
    const code = args[codeIdx + 1];
    const svcIdx = args.indexOf('--service');
    const service = (args[svcIdx + 1] ?? '').toUpperCase();
    if (!code || !['MAIL', 'DESK'].includes(service)) {
      fail('Χρήση: --exchange-code <code> --service MAIL|DESK');
      process.exit(1);
    }
    const envForCode = loadEnv(envFile);
    need(envForCode, ['ZOHO_ACCOUNTS_BASE_URL', 'ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET']);
    await exchangeCode(envForCode, code, service);
    return;
  }

  const env = loadEnv(envFile);
  need(env, [
    'ZOHO_ACCOUNTS_BASE_URL', 'ZOHO_MAIL_BASE_URL', 'ZOHO_DESK_BASE_URL',
    'ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET',
    'ZOHO_MAIL_REFRESH_TOKEN', 'ZOHO_DESK_REFRESH_TOKEN',
  ]);

  say(`${C.dim}env: ${envFile} · label: ${label}${C.r}`);

  let mail = null;
  let desk = null;

  try {
    mail = await discoverMail(env);
  } catch (e) {
    fail(`Mail: ${e.message}`);
  }
  try {
    desk = await discoverDesk(env);
  } catch (e) {
    fail(`Desk: ${e.message}`);
  }

  if (!mail && !desk) process.exit(1);

  printEnvLines(mail, desk);

  const file = writeSnapshot(mail, desk, label);
  head('Snapshot');
  ok(`Γράφτηκε: ${file}`);
  say(`  ${C.dim}Σύγκριση demo ↔ production:${C.r}`);
  say(`  ${C.dim}node scripts/zoho-discover.mjs --diff ${file} <production-snapshot.json>${C.r}\n`);
}

// Τρέχει μόνο ως εντολή — το import από τα tests δεν κάνει δικτυακές κλήσεις.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    fail(e.stack ?? String(e));
    process.exit(1);
  });
}
