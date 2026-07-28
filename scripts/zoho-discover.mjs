#!/usr/bin/env node
/**
 * Zoho discovery — μαζεύει όλα τα IDs που χρειάζεται το .env.
 *
 *   node scripts/zoho-discover.mjs                    # discovery + snapshot
 *   node scripts/zoho-discover.mjs --env-file .env.production
 *   node scripts/zoho-discover.mjs --all-orgs         # σάρωση όλων των Desk orgs
 *   node scripts/zoho-discover.mjs --diff a.json b.json
 *
 * Το Desk περιορίζεται από μόνο του στο ZOHO_DESK_ORG_ID του env — δες
 * resolveOrgTargets(). Χωρίς αυτό (ή με --all-orgs) σαρώνει όλα τα orgs,
 * οπότε είναι αναμενόμενο να δεις 403 σε όσα δεν καλύπτει το token.
 *
 * Μηδέν dependencies — native fetch (Node 18+).
 * Δεν τυπώνει και δεν αποθηκεύει ΠΟΤΕ tokens.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const OUT_DIR = '.zoho-discovery';

/** Ρυθμίζονται από τα CLI flags στο main(). */
let folderFilter = null; // --folder <κείμενο>
let orgSelect = null; // --org <id>
let allOrgs = false; // --all-orgs
let createFolders = false; // --create-folders

/** Οι φάκελοι εργασίας του service. */
const WORK_FOLDERS = ['Review', 'Processed', 'Skipped'];

// ── output helpers ───────────────────────────────────────────
const C = process.stdout.isTTY
  ? { r: '\x1b[0m', b: '\x1b[1m', dim: '\x1b[2m', g: '\x1b[32m', y: '\x1b[33m', red: '\x1b[31m', c: '\x1b[36m' }
  : { r: '', b: '', dim: '', g: '', y: '', red: '', c: '' };

const say = (s = '') => console.log(s);
const head = (s) => say(`\n${C.b}${C.c}── ${s} ${'─'.repeat(Math.max(0, 58 - s.length))}${C.r}`);
const ok = (s) => say(`${C.g}✓${C.r} ${s}`);
const warn = (s) => say(`${C.y}!${C.r} ${s}`);
const fail = (s) => say(`${C.red}✗${C.r} ${s}`);

// ── env ──────────────────────────────────────────────────────
function loadEnv(file) {
  const path = resolve(process.cwd(), file);
  if (!existsSync(path)) {
    fail(`Δεν βρέθηκε το ${file}. Αντίγραψε το .env.example και συμπλήρωσέ το.`);
    process.exit(1);
  }
  const env = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[m[1]] = v;
  }
  return env;
}

function need(env, keys) {
  const missing = keys.filter((k) => !env[k]);
  if (missing.length) {
    fail(`Λείπουν από το env:\n    ${missing.join('\n    ')}`);
    process.exit(1);
  }
}

// ── auth ─────────────────────────────────────────────────────
async function getAccessToken(env, service) {
  const refreshToken = service === 'MAIL' ? env.ZOHO_MAIL_REFRESH_TOKEN : env.ZOHO_DESK_REFRESH_TOKEN;
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: env.ZOHO_CLIENT_ID,
    client_secret: env.ZOHO_CLIENT_SECRET,
    refresh_token: refreshToken,
  });

  const res = await fetch(`${env.ZOHO_ACCOUNTS_BASE_URL}/oauth/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    // Το Zoho επιστρέφει 200 με {error: "..."} σε αποτυχία refresh
    const err = json.error ?? res.status;
    if (err === 'invalid_code') {
      throw new Error(
        `refresh ${service}: invalid_code\n` +
        `    Πιθανότατα το ZOHO_${service}_REFRESH_TOKEN είναι authorization code, όχι refresh token.\n` +
        `    Έχουν την ίδια μορφή (1000.xxx.yyy) αλλά το code είναι μιας χρήσης.\n` +
        `    Ανταλλαγή:  pnpm zoho:discover --exchange-code <code> --service ${service}`,
      );
    }
    throw new Error(`refresh ${service} απέτυχε: ${err} — έλεγξε client id/secret και το ${service} refresh token`);
  }
  return json.access_token;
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

// ── http ─────────────────────────────────────────────────────
async function post(url, token, body, extraHeaders = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Zoho-oauthtoken ${token}`,
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { _raw: text.slice(0, 400) };
  }
  return { status: res.status, ok: res.ok, json };
}

async function get(url, token, extraHeaders = {}) {
  const res = await fetch(url, {
    headers: { Authorization: `Zoho-oauthtoken ${token}`, ...extraHeaders },
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { _raw: text.slice(0, 400) };
  }
  return { status: res.status, ok: res.ok, json };
}

/**
 * Εξηγεί μια αποτυχημένη κλήση. Το Zoho στέλνει `errorCode` στο σώμα — όταν
 * υπάρχει, λέει τον πραγματικό λόγο και δεν χρειάζεται εικασία περί scope.
 */
export function describeAuthError(status, json) {
  const code = json?.errorCode;

  if (code === 'OAUTH_ORG_MISMATCH') {
    return `${status} ${code} — το token δεν ισχύει για αυτό το organization ` +
      '(ο λογαριασμός που έδωσε consent δεν είναι μέλος του).';
  }
  if (code) return `${status} ${code}${json.message ? ` — ${json.message}` : ''}`;

  if (status === 401 || status === 403) return `${status} — λείπει scope.`;
  if (status === 404) return '404 — δεν υπάρχει σε αυτόν τον λογαριασμό/plan.';
  return `HTTP ${status} — ${JSON.stringify(json).slice(0, 200)}`;
}

/** Ανεκτική κλήση: επιστρέφει null και εξηγεί, αντί να ρίξει το script. */
async function tryGet(label, url, token, extraHeaders, hint) {
  const { status, ok: success, json } = await get(url, token, extraHeaders);
  if (success) return json;
  // Το hint είναι εικασία — μην το κολλάς πάνω σε ρητό errorCode του Zoho.
  const guess = hint && !json?.errorCode ? ` ${hint}` : '';
  warn(`${label}: ${describeAuthError(status, json)}${guess}`);
  return null;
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
    : folders.filter((f) => SYSTEM.includes(f.name) || /review|processed|skipped/i.test(f.name));

  say(`\n  ${C.b}Folders${C.r} ${C.dim}(${shown.length} από ${folders.length})${C.r}`);
  for (const f of shown) {
    say(`    ${f.folderId.padEnd(20)} ${f.name.padEnd(26)} ${C.dim}${f.type}${C.r}`);
  }
  if (!folderFilter && folders.length > shown.length) {
    say(`    ${C.dim}… +${folders.length - shown.length} custom φάκελοι — ψάξε με: --folder <κείμενο>${C.r}`);
  }
  say(`    ${C.dim}(όλοι οι φάκελοι είναι στο snapshot)${C.r}`);

  return { account, accounts: list, folders };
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

  const pick = (folders, ...names) => {
    for (const n of names) {
      const f = folders.find((x) => x.name.toLowerCase() === n.toLowerCase());
      if (f) return f.folderId;
    }
    return null;
  };

  const lines = [];
  if (mail) {
    lines.push(`ZOHO_MAIL_ACCOUNT_ID=${mail.account.accountId}`);
    const inbox = pick(mail.folders, 'Inbox');
    const review = pick(mail.folders, 'Review', 'NeedsReview', 'Needs Review');
    const processed = pick(mail.folders, 'Processed', 'Done');
    const skipped = pick(mail.folders, 'Skipped', 'Skip');
    lines.push(`ZOHO_MAIL_INBOX_FOLDER_ID=${inbox ?? '← διάλεξε από τη λίστα Folders'}`);
    lines.push(`ZOHO_MAIL_REVIEW_FOLDER_ID=${review ?? '← φτιάξε φάκελο "Review" και ξανατρέξε'}`);
    lines.push(`ZOHO_MAIL_PROCESSED_FOLDER_ID=${processed ?? '← φτιάξε φάκελο "Processed" και ξανατρέξε'}`);
    lines.push(`ZOHO_MAIL_SKIPPED_FOLDER_ID=${skipped ?? '← φτιάξε φάκελο "Skipped" και ξανατρέξε'}`);
  }
  if (desk) {
    lines.push(`ZOHO_DESK_ORG_ID=${desk.org.orgId}`);
    const dep = desk.departments.find((d) => d.isDefault) ?? desk.departments[0];
    lines.push(`ZOHO_DESK_DEFAULT_DEPARTMENT_ID=${dep ? dep.id : '← διάλεξε από τη λίστα Departments'}`);
  }

  say();
  for (const l of lines) say(`  ${l}`);
  say(`\n  ${C.dim}Οι φάκελοι Review/Processed/Skipped μαντεύονται από το όνομα — επιβεβαίωσέ τους.${C.r}`);
}

// ── snapshot ─────────────────────────────────────────────────
function writeSnapshot(mail, desk, label) {
  mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = `${OUT_DIR}/${label}-${stamp}.json`;
  const snapshot = {
    capturedAt: new Date().toISOString(),
    label,
    mail: mail && { account: mail.account, accounts: mail.accounts, folders: mail.folders },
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

  const fileIdx = args.indexOf('--env-file');
  const envFile = fileIdx !== -1 ? args[fileIdx + 1] : '.env';
  const label = envFile.replace(/^\.env\.?/, '') || 'default';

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
