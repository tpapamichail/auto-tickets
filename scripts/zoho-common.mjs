/**
 * Κοινά helpers των scripts `zoho-discover.mjs` και
 * `zoho-attachments-probe.mjs`: env, OAuth refresh, HTTP, output.
 *
 * Εξήχθη από το `zoho-discover.mjs` όταν προστέθηκε το δεύτερο script που τα
 * χρειάζεται αυτούσια — μηδέν αλλαγή συμπεριφοράς στο discover (βλ.
 * `zoho-discover.test.mjs`, που συνεχίζει να περνά χωρίς τροποποίηση).
 *
 * Μηδέν dependencies — native fetch/FormData/Blob (Node 18+).
 * Δεν τυπώνει και δεν αποθηκεύει ΠΟΤΕ tokens.
 */

import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ── output helpers ───────────────────────────────────────────
export const C = process.stdout.isTTY
  ? { r: '\x1b[0m', b: '\x1b[1m', dim: '\x1b[2m', g: '\x1b[32m', y: '\x1b[33m', red: '\x1b[31m', c: '\x1b[36m' }
  : { r: '', b: '', dim: '', g: '', y: '', red: '', c: '' };

export const say = (s = '') => console.log(s);
export const head = (s) => say(`\n${C.b}${C.c}── ${s} ${'─'.repeat(Math.max(0, 58 - s.length))}${C.r}`);
export const ok = (s) => say(`${C.g}✓${C.r} ${s}`);
export const warn = (s) => say(`${C.y}!${C.r} ${s}`);
export const fail = (s) => say(`${C.red}✗${C.r} ${s}`);

// ── env ──────────────────────────────────────────────────────
/**
 * Το `.env` του api, με άγκυρα τη θέση του script (D21) — ποτέ το cwd.
 * Η σχέση `scripts/` → `apps/api/.env` είναι σταθερή μέσα στο repo· το cwd
 * είναι ό,τι έτυχε (T55).
 *
 * @param {string} scriptUrl `import.meta.url` του script που καλεί
 * @returns {string} απόλυτο path
 */
export function defaultEnvPath(scriptUrl) {
  return resolve(dirname(fileURLToPath(scriptUrl)), '..', 'apps', 'api', '.env');
}

export function loadEnv(file) {
  const path = resolve(process.cwd(), file);
  if (!existsSync(path)) {
    fail(`Δεν βρέθηκε το .env στο ${path}. Αντίγραψε το apps/api/.env.example και συμπλήρωσέ το.`);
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

export function need(env, keys) {
  const missing = keys.filter((k) => !env[k]);
  if (missing.length) {
    fail(`Λείπουν από το env:\n    ${missing.join('\n    ')}`);
    process.exit(1);
  }
}

// ── auth ─────────────────────────────────────────────────────
export async function getAccessToken(env, service) {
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

// ── http ─────────────────────────────────────────────────────
/** `bytes` = μέγεθος του raw σώματος απάντησης — χρήσιμο για «κόπηκε;» ελέγχους. */
export async function post(url, token, body, extraHeaders = {}) {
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
  return { status: res.status, ok: res.ok, json, bytes: Buffer.byteLength(text, 'utf8') };
}

export async function get(url, token, extraHeaders = {}) {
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
  return { status: res.status, ok: res.ok, json, bytes: Buffer.byteLength(text, 'utf8') };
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
export async function tryGet(label, url, token, extraHeaders, hint) {
  const { status, ok: success, json } = await get(url, token, extraHeaders);
  if (success) return json;
  // Το hint είναι εικασία — μην το κολλάς πάνω σε ρητό errorCode του Zoho.
  const guess = hint && !json?.errorCode ? ` ${hint}` : '';
  warn(`${label}: ${describeAuthError(status, json)}${guess}`);
  return null;
}

// ── snapshot ─────────────────────────────────────────────────
/** Ίδιο pattern φακέλου/ονόματος με το `.zoho-discovery` του discover script. */
export function writeJsonSnapshot(outDir, label, data) {
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = `${outDir}/${label}-${stamp}.json`;
  writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}
