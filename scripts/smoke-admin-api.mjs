#!/usr/bin/env node
/**
 * Smoke test του admin API πάνω σε ζωντανό instance (T36).
 *
 *   pnpm smoke                       # read-only, http://localhost:3000
 *   pnpm smoke -- --url https://…    # άλλο instance
 *   pnpm smoke -- --write            # και ο κύκλος εγγραφής, με επαναφορά
 *   pnpm smoke -- --json             # μηχανικά αναγνώσιμη έξοδος
 *
 * Ελέγχει ό,τι τα unit/e2e δεν μπορούν: ότι τα σχήματα απάντησης του
 * πραγματικού Zoho ταιριάζουν με τα DTO, και ότι η **τρέχουσα** ρύθμιση του
 * instance αντιστοιχεί σε πράγματα που υπάρχουν πραγματικά (λογαριασμός,
 * φάκελοι, org, department, μοντέλο).
 *
 * ── Μη-καταστροφικό ─────────────────────────────────────────────────
 * Μιλά **μόνο** μέσω του HTTP API — καμία σύνδεση σε Mongo/Redis, κανένα
 * σβήσιμο. Το `--write` αλλάζει μόνο το `pollPageSize` (αβλαβής ρύθμιση) και
 * το επαναφέρει στην αρχική τιμή μέσα σε `try/finally`, ακόμη κι αν κάποιος
 * έλεγχος στο ενδιάμεσο πετάξει.
 *
 * ── Καμία σταθερά περιβάλλοντος ─────────────────────────────────────
 * Κανένα ID (λογαριασμός, φάκελος, org, department, μοντέλο) δεν είναι
 * γραμμένο εδώ. Όλα βγαίνουν από το `GET /admin/settings` του ίδιου του
 * instance και διασταυρώνονται με το `GET /admin/discovery/*`.
 *
 * Μηδέν dependencies — native fetch (Node 18+). Δεν τυπώνει ΠΟΤΕ την τιμή
 * του bearer token.
 */

import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { defaultEnvPath } from './zoho-common.mjs';

const DEFAULT_URL = 'http://localhost:3000';

// ── output helpers (ίδιο ύφος με το zoho-discover.mjs) ─────────
const C = process.stdout.isTTY
  ? { r: '\x1b[0m', b: '\x1b[1m', dim: '\x1b[2m', g: '\x1b[32m', y: '\x1b[33m', red: '\x1b[31m', c: '\x1b[36m' }
  : { r: '', b: '', dim: '', g: '', y: '', red: '', c: '' };

const say = (s = '') => console.log(s);
const head = (s) => say(`\n${C.b}${C.c}── ${s} ${'─'.repeat(Math.max(0, 58 - s.length))}${C.r}`);
const ok = (s) => say(`${C.g}✓${C.r} ${s}`);
const warn = (s) => say(`${C.y}!${C.r} ${s}`);
const fail = (s) => say(`${C.red}✗${C.r} ${s}`);

// ── argv parsing (pure) ─────────────────────────────────────────
/**
 * @param {string[]} argv `process.argv.slice(2)`
 * @returns {{ url: string, write: boolean, json: boolean }}
 */
export function parseArgs(argv) {
  const urlIdx = argv.indexOf('--url');
  const url = urlIdx !== -1 ? argv[urlIdx + 1] : DEFAULT_URL;

  return {
    url: (url ?? DEFAULT_URL).replace(/\/+$/, ''),
    write: argv.includes('--write'),
    json: argv.includes('--json'),
  };
}

// ── .env parsing (pure) ─────────────────────────────────────────
/**
 * Ίδιο μοτίβο parsing με το `zoho-discover.mjs`, αλλά ως καθαρή συνάρτηση
 * κειμένου → αντικειμένου, χωρίς I/O.
 *
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseEnvFile(text) {
  const env = {};
  for (const line of text.split('\n')) {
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

/**
 * Το bearer token: πρώτα `process.env`, μετά το `apps/api/.env` (D21, T55 —
 * άγκυρα η θέση του script, όχι το cwd· βλ. `defaultEnvPath()`).
 * Προτεραιότητα στο process env — επιτρέπει override χωρίς να αγγίξεις αρχείο.
 *
 * @param {{ processEnv: Record<string, string | undefined>, envFileVars: Record<string, string> }} args
 * @returns {string | null}
 */
export function resolveToken({ processEnv, envFileVars }) {
  const fromProcess = processEnv.ADMIN_BEARER_TOKEN;
  if (typeof fromProcess === 'string' && fromProcess.trim() !== '') return fromProcess;

  const fromFile = envFileVars.ADMIN_BEARER_TOKEN;
  if (typeof fromFile === 'string' && fromFile.trim() !== '') return fromFile;

  return null;
}

// ── cross-check helpers (pure) ──────────────────────────────────
/**
 * Υπάρχει το `id` σε λίστα αντικειμένων που έχουν πεδίο `key` (default `id`);
 *
 * @param {string | null} id
 * @param {readonly Record<string, unknown>[]} list
 * @param {string} key
 * @returns {boolean}
 */
export function existsInList(id, list, key = 'id') {
  if (id === null || id === undefined) return false;
  return list.some((item) => String(item[key]) === String(id));
}

/**
 * Οι φάκελοι που πρέπει να υπάρχουν στη λίστα `mail/folders` του instance.
 *
 * Το inbox ελέγχεται **πάντα** — χωρίς αυτό ο poller δεν έχει τι να σαρώσει.
 * Οι τρεις φάκελοι έκβασης ελέγχονται **μόνο όταν τους χρησιμοποιεί το
 * disposition τους** (D24): σε `label` το μήνυμα μένει στη θέση του και
 * φάκελος δεν χρειάζεται καν, οπότε ένα «λείπει» θα ήταν ψευδής συναγερμός
 * για ρύθμιση που κανείς δεν όφειλε να συμπληρώσει.
 *
 * Απούσα ρύθμιση disposition σημαίνει `move` — η προεπιλογή του schema, ίδια
 * σύμβαση με το api.
 *
 * @param {Record<string, unknown>} values οι τρέχουσες ρυθμίσεις
 * @param {readonly {id: string}[]} folders
 * @returns {{ ok: boolean, missing: string[] }}
 */
export function checkFoldersPresent(values, folders) {
  const outcomes = [
    ['zohoMailReviewDisposition', 'zohoMailReviewFolderId'],
    ['zohoMailTicketedDisposition', 'zohoMailTicketedFolderId'],
    ['zohoMailSkippedDisposition', 'zohoMailSkippedFolderId'],
  ];

  const keys = [
    'zohoMailInboxFolderId',
    ...outcomes
      .filter(([disposition]) => usesFolder(values[disposition]))
      .map(([, folderKey]) => folderKey),
  ];

  const missing = keys.filter((key) => !existsInList(values[key] ?? null, folders));
  return { ok: missing.length === 0, missing };
}

/** `move` και `both` θέλουν φάκελο· μόνο το `label` δεν θέλει. */
function usesFolder(disposition) {
  return disposition !== 'label';
}

/**
 * Το org υπάρχει στη λίστα **και** είναι `accessible === true`. Ένα org
 * που υπάρχει αλλά είναι `false`/`null` δεν είναι επαρκές — πρέπει να δουλεύει.
 *
 * @param {string | null} orgId
 * @param {readonly {id: string, accessible: boolean | null}[]} organizations
 * @returns {'ok' | 'missing' | 'inaccessible'}
 */
export function checkOrgAccessible(orgId, organizations) {
  const org = organizations.find((o) => String(o.id) === String(orgId));
  if (!org) return 'missing';
  return org.accessible === true ? 'ok' : 'inaccessible';
}

/**
 * Το μοντέλο υπάρχει στη λίστα **και** υποστηρίζει structured outputs (D10).
 *
 * @param {string | null} modelId
 * @param {readonly {id: string, supportsStructuredOutputs: boolean}[]} models
 * @returns {'ok' | 'missing' | 'unsupported'}
 */
export function checkModelSupported(modelId, models) {
  const model = models.find((m) => String(m.id) === String(modelId));
  if (!model) return 'missing';
  return model.supportsStructuredOutputs ? 'ok' : 'unsupported';
}

/**
 * Επόμενη τιμή δοκιμής για το `--write`: πάντα `current + 1`, ώστε να
 * παραμένει μέσα στο επιτρεπτό εύρος (`pollPageSize` έχει μόνο κάτω όριο 1).
 *
 * @param {number} current
 * @returns {number}
 */
export function computeWriteTestValue(current) {
  return current + 1;
}

// ── secret leak (pure) ──────────────────────────────────────────
/**
 * Ελέγχει ότι ένα κείμενο δεν περιέχει το secret. Ο έλεγχος διαρροής
 * συγκρίνει εσωτερικά και δεν επιστρέφει/τυπώνει ποτέ το ίδιο το secret.
 *
 * @param {string} text
 * @param {string} secret
 * @returns {boolean} true = δεν διέρρευσε
 */
export function noSecretLeak(text, secret) {
  if (!secret) return true;
  return !text.includes(secret);
}

// ── exit code (pure) ─────────────────────────────────────────────
/**
 * `0` όλα πέρασαν, `1` απέτυχε τουλάχιστον ένας έλεγχος, `2` δεν έτρεξε καν.
 *
 * @param {{ reachable: boolean, results: readonly { status: 'ok' | 'fail' | 'warn' }[] }} args
 * @returns {0 | 1 | 2}
 */
export function computeExitCode({ reachable, results }) {
  if (!reachable) return 2;
  return results.some((r) => r.status === 'fail') ? 1 : 0;
}

// ── http ─────────────────────────────────────────────────────────
/** @typedef {{ status: number, ok: boolean, json: unknown }} HttpResult */

/**
 * @param {string} url
 * @param {string | null} token
 * @returns {Promise<HttpResult>}
 */
async function httpGet(url, token) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(url, { headers });
  return toResult(res);
}

/**
 * @param {string} url
 * @param {string} token
 * @param {unknown} body
 * @returns {Promise<HttpResult>}
 */
async function httpPut(url, token, body) {
  const res = await fetch(url, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return toResult(res);
}

/** @param {Response} res @returns {Promise<HttpResult>} */
async function toResult(res) {
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { _raw: text.slice(0, 400) };
  }
  return { status: res.status, ok: res.ok, json };
}

// ── report accumulator ────────────────────────────────────────────
/** @typedef {{ id: string, label: string, status: 'ok' | 'fail' | 'warn', detail: string }} CheckResult */

/**
 * @param {{ quiet?: boolean }} [opts] `quiet: true` για `--json` — δεν
 * τυπώνει τίποτα ανά έλεγχο, μόνο το τελικό JSON blob.
 */
function makeReporter({ quiet = false } = {}) {
  /** @type {CheckResult[]} */
  const results = [];
  return {
    results,
    record(id, label, status, detail = '') {
      results.push({ id, label, status, detail });
      if (quiet) return;
      if (status === 'ok') ok(`${label}${detail ? ` — ${detail}` : ''}`);
      else if (status === 'warn') warn(`${label}${detail ? ` — ${detail}` : ''}`);
      else fail(`${label}${detail ? ` — ${detail}` : ''}`);
    },
  };
}

// ── checks ─────────────────────────────────────────────────────────
async function runChecks({ url, token, reporter, json }) {
  const say_ = json ? () => {} : say;
  const head_ = json ? () => {} : head;

  // 1) υγεία — liveness/readiness
  head_('Υγεία');
  const health = await httpGet(`${url}/health`, null);
  reporter.record('health', 'GET /health → 200', health.status === 200 ? 'ok' : 'fail', `HTTP ${health.status}`);

  const ready = await httpGet(`${url}/health/ready`, null);
  if (ready.status === 200) {
    reporter.record('health-ready', 'GET /health/ready → 200 (ready)', 'ok');
  } else if (ready.status === 503) {
    const indicator = readinessIndicator(ready.json);
    reporter.record(
      'health-ready',
      'GET /health/ready → 503',
      'warn',
      indicator ? `not ready: ${indicator}` : 'not ready',
    );
  } else {
    reporter.record('health-ready', 'GET /health/ready', 'fail', `μη αναμενόμενο HTTP ${ready.status}`);
  }

  // 2) auth — χωρίς token πρέπει να απορρίπτει
  head_('Auth');
  const unauthorized = await httpGet(`${url}/admin/settings`, null);
  reporter.record(
    'auth-required',
    'GET /admin/settings χωρίς token → 401',
    unauthorized.status === 401 ? 'ok' : 'fail',
    `HTTP ${unauthorized.status}`,
  );

  // 3) settings
  head_('Ρυθμίσεις');
  const settingsRes = await httpGet(`${url}/admin/settings`, token);
  const settingsOk =
    settingsRes.status === 200 &&
    isRecord(settingsRes.json) &&
    isRecord(settingsRes.json.values) &&
    typeof settingsRes.json.version === 'number' &&
    isRecord(settingsRes.json.resolvedFrom) &&
    typeof settingsRes.json.ready === 'boolean' &&
    Array.isArray(settingsRes.json.problems);
  reporter.record(
    'settings',
    'GET /admin/settings → σχήμα { values, version, resolvedFrom, ready, problems }',
    settingsOk ? 'ok' : 'fail',
    settingsOk ? `version=${settingsRes.json.version}` : `HTTP ${settingsRes.status}`,
  );
  if (!settingsOk) return null; // τα υπόλοιπα εξαρτώνται από τις τιμές — δεν έχει νόημα να συνεχίσουμε

  const values = /** @type {Record<string, unknown>} */ (settingsRes.json.values);
  say_(
    `  ${C.dim}pollerEnabled=${values.pollerEnabled} shadowMode=${values.shadowMode} ready=${settingsRes.json.ready}${C.r}`,
  );

  const schemaRes = await httpGet(`${url}/admin/settings/schema`, token);
  const schemaOk =
    schemaRes.status === 200 &&
    isRecord(schemaRes.json) &&
    Array.isArray(schemaRes.json.groups) &&
    Array.isArray(schemaRes.json.fields);
  reporter.record(
    'schema',
    'GET /admin/settings/schema → σχήμα { groups, fields }',
    schemaOk ? 'ok' : 'fail',
    schemaOk ? `${schemaRes.json.fields.length} πεδία` : `HTTP ${schemaRes.status}`,
  );

  const historyRes = await httpGet(`${url}/admin/settings/history?limit=5`, token);
  const historyOk =
    historyRes.status === 200 && isRecord(historyRes.json) && Array.isArray(historyRes.json.entries);
  reporter.record(
    'history',
    'GET /admin/settings/history → σχήμα { entries: [...] }',
    historyOk ? 'ok' : 'fail',
    historyOk ? `${historyRes.json.entries.length} εγγραφές` : `HTTP ${historyRes.status}`,
  );

  // 4) discovery
  head_('Discovery');
  const accountsRes = await httpGet(`${url}/admin/discovery/mail/accounts`, token);
  const accounts = arrayOr(accountsRes, []);
  reporter.record(
    'discovery-mail-accounts',
    'GET /admin/discovery/mail/accounts',
    accountsRes.status === 200 && Array.isArray(accountsRes.json) ? 'ok' : 'fail',
    `${accounts.length} accounts`,
  );

  const foldersRes = await httpGet(`${url}/admin/discovery/mail/folders`, token);
  const folders = arrayOr(foldersRes, []);
  reporter.record(
    'discovery-mail-folders',
    'GET /admin/discovery/mail/folders',
    foldersRes.status === 200 && Array.isArray(foldersRes.json) ? 'ok' : 'fail',
    `${folders.length} folders`,
  );

  const orgsRes = await httpGet(`${url}/admin/discovery/desk/organizations`, token);
  const organizations = arrayOr(orgsRes, []);
  reporter.record(
    'discovery-desk-organizations',
    'GET /admin/discovery/desk/organizations',
    orgsRes.status === 200 && Array.isArray(orgsRes.json) ? 'ok' : 'fail',
    `${organizations.length} organizations`,
  );

  const orgId = stringOf(values.zohoDeskOrgId);
  const departmentsRes = await httpGet(
    `${url}/admin/discovery/desk/departments${orgId ? `?orgId=${encodeURIComponent(orgId)}` : ''}`,
    token,
  );
  const departments = arrayOr(departmentsRes, []);
  reporter.record(
    'discovery-desk-departments',
    'GET /admin/discovery/desk/departments',
    departmentsRes.status === 200 && Array.isArray(departmentsRes.json) ? 'ok' : 'fail',
    `${departments.length} departments`,
  );

  const modelsRes = await httpGet(`${url}/admin/discovery/llm/models`, token);
  const models = arrayOr(modelsRes, []);
  reporter.record(
    'discovery-llm-models',
    'GET /admin/discovery/llm/models',
    modelsRes.status === 200 && Array.isArray(modelsRes.json) ? 'ok' : 'fail',
    `${models.length} models`,
  );

  // 5) οι πέντε διασταυρώσεις — ο πυρήνας της αξίας του script
  head_('Διασταυρώσεις ρυθμίσεων ↔ πραγματικά δεδομένα');

  const accountId = stringOf(values.zohoMailAccountId);
  reporter.record(
    'cross-mail-account',
    `zohoMailAccountId (${accountId ?? '—'}) υπάρχει στο mail/accounts`,
    existsInList(accountId, accounts, 'id') ? 'ok' : 'fail',
  );

  const foldersCheck = checkFoldersPresent(values, folders);
  reporter.record(
    'cross-mail-folders',
    'τα τέσσερα folder IDs υπάρχουν στο mail/folders',
    foldersCheck.ok ? 'ok' : 'fail',
    foldersCheck.ok ? '' : `λείπουν: ${foldersCheck.missing.join(', ')}`,
  );

  const orgCheck = checkOrgAccessible(orgId, organizations);
  reporter.record(
    'cross-desk-org',
    `zohoDeskOrgId (${orgId ?? '—'}) υπάρχει και είναι accessible`,
    orgCheck === 'ok' ? 'ok' : 'fail',
    orgCheck === 'missing' ? 'δεν βρέθηκε στη λίστα' : orgCheck === 'inaccessible' ? 'accessible ≠ true' : '',
  );

  const departmentId = stringOf(values.zohoDeskDefaultDepartmentId);
  reporter.record(
    'cross-desk-department',
    `zohoDeskDefaultDepartmentId (${departmentId ?? '—'}) υπάρχει στο department του org`,
    existsInList(departmentId, departments, 'id') ? 'ok' : 'fail',
  );

  const modelId = stringOf(values.openRouterModel);
  const modelCheck = checkModelSupported(modelId, models);
  reporter.record(
    'cross-llm-model',
    `openRouterModel (${modelId ?? '—'}) υπάρχει και υποστηρίζει structured outputs`,
    modelCheck === 'ok' ? 'ok' : 'fail',
    modelCheck === 'missing' ? 'δεν βρέθηκε στη λίστα' : modelCheck === 'unsupported' ? 'χωρίς structured_outputs' : '',
  );

  // 6) validation που απορρίπτει — αποδεικνύει ότι το PUT ελέγχει πριν γράψει
  head_('Validation (χωρίς εγγραφή)');
  const version = settingsRes.json.version;
  const rejectRes = await httpPut(`${url}/admin/settings`, token, {
    values: { pollPageSize: -1 },
    expectedVersion: version,
  });
  reporter.record(
    'validation-rejects',
    'PUT με άκυρη τιμή (pollPageSize=-1) → 400, καμία εγγραφή',
    rejectRes.status === 400 ? 'ok' : 'fail',
    `HTTP ${rejectRes.status}`,
  );

  return { values, version };
}

/** @param {HttpResult} res @param {unknown[]} fallback */
function arrayOr(res, fallback) {
  return res.status === 200 && Array.isArray(res.json) ? res.json : fallback;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOf(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** Βγάζει το όνομα του component από το σώμα του Terminus 503. */
function readinessIndicator(body) {
  if (!isRecord(body) || !isRecord(body.error)) return null;
  return Object.keys(body.error)[0] ?? null;
}

// ── write cycle ──────────────────────────────────────────────────
/**
 * Αλλάζει το `pollPageSize` και το επαναφέρει **πάντα**, ακόμη κι αν η
 * επιβεβαίωση της αλλαγής πετάξει. Ποτέ folder/org/model/department (T36 —
 * «Μην κάνεις»).
 */
async function runWriteCycle({ url, token, reporter, current, json }) {
  const originalValue = current.values.pollPageSize;
  const testValue = computeWriteTestValue(Number(originalValue));

  if (!json) {
    head('Κύκλος εγγραφής (--write)');
    say(
      `  ${C.dim}Θα αλλάξει pollPageSize: ${originalValue} → ${testValue}, και θα επαναφερθεί σε ${originalValue}.${C.r}`,
    );
  }

  let versionAfterWrite = current.version;

  try {
    const writeRes = await httpPut(`${url}/admin/settings`, token, {
      values: { pollPageSize: testValue },
      expectedVersion: current.version,
    });
    const wrote =
      writeRes.status === 200 &&
      isRecord(writeRes.json) &&
      writeRes.json.values?.pollPageSize === testValue &&
      writeRes.json.version === current.version + 1;
    reporter.record(
      'write-change',
      `PUT pollPageSize=${testValue} → εγγραφή επιτυχής, version αυξήθηκε`,
      wrote ? 'ok' : 'fail',
      wrote ? `version=${writeRes.json.version}` : `HTTP ${writeRes.status}`,
    );
    if (wrote) versionAfterWrite = writeRes.json.version;
  } finally {
    const restoreRes = await httpPut(`${url}/admin/settings`, token, {
      values: { pollPageSize: originalValue },
      expectedVersion: versionAfterWrite,
    });
    const restored =
      restoreRes.status === 200 &&
      isRecord(restoreRes.json) &&
      restoreRes.json.values?.pollPageSize === originalValue;
    reporter.record(
      'write-restore',
      `PUT pollPageSize=${originalValue} → επαναφορά επιτυχής`,
      restored ? 'ok' : 'fail',
      restored ? `version=${restoreRes.json.version}` : `HTTP ${restoreRes.status}`,
    );
  }
}

// ── main ─────────────────────────────────────────────────────────
async function main() {
  const { url, write, json } = parseArgs(process.argv.slice(2));

  const envPath = defaultEnvPath(import.meta.url);
  const envFileVars = existsSync(envPath) ? parseEnvFile(readFileSync(envPath, 'utf8')) : {};
  const token = resolveToken({ processEnv: process.env, envFileVars });

  if (!token) {
    fail(`Λείπει το ADMIN_BEARER_TOKEN (μεταβλητή περιβάλλοντος ή ${envPath}). Δεν μπορώ να τρέξω.`);
    process.exit(2);
  }

  if (!json) {
    say(`${C.dim}url: ${url} · write: ${write} · json: ${json}${C.r}`);
  }

  const reporter = makeReporter({ quiet: json });
  let current = null;

  try {
    current = await runChecks({ url, token, reporter, json });
  } catch (e) {
    fail(`Το instance ${url} δεν απαντά: ${e.message}`);
    process.exit(2);
  }

  if (write && current) {
    try {
      await runWriteCycle({ url, token, reporter, current, json });
    } catch (e) {
      fail(`Ο κύκλος εγγραφής απέτυχε: ${e.message}`);
      reporter.record('write-cycle', 'Κύκλος εγγραφής', 'fail', e.message);
    }
  }

  // Έλεγχος διαρροής secret — εσωτερικός, αναφέρει μόνο ναι/όχι.
  const outputText = reporter.results.map((r) => `${r.label} ${r.detail}`).join('\n');
  const leakOk = noSecretLeak(outputText, token);
  reporter.record('no-secret-leak', 'Το output δεν περιέχει το bearer token', leakOk ? 'ok' : 'fail');

  const exitCode = computeExitCode({ reachable: true, results: reporter.results });

  if (json) {
    say(
      JSON.stringify(
        {
          url,
          write,
          exitCode,
          results: reporter.results,
        },
        null,
        2,
      ),
    );
  } else {
    head('Σύνοψη');
    const failed = reporter.results.filter((r) => r.status === 'fail');
    if (failed.length === 0) {
      ok(`Όλοι οι έλεγχοι πέρασαν (${reporter.results.length}).`);
    } else {
      fail(`${failed.length} από ${reporter.results.length} έλεγχοι απέτυχαν.`);
    }
  }

  process.exit(exitCode);
}

// Τρέχει μόνο ως εντολή — το import από τα tests δεν κάνει δικτυακές κλήσεις.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    fail(e.stack ?? String(e));
    process.exit(2);
  });
}
