#!/usr/bin/env node
/**
 * Zoho attachments probe — ζωντανή διερεύνηση πριν γραφτεί κώδικας
 * παραγωγής για συνημμένα. Απαντά με στοιχεία (όχι τεκμηρίωση) σε τρία
 * ερωτήματα:
 *
 *   1. Τι επιστρέφει το GET /messages/{id}/originalmessage σε μηνύματα με
 *      συνημμένο/inline εικόνα — πλήρες MIME με τα base64 σώματα μέσα, ή
 *      κόβεται/παραλείπεται σε μεγάλα μηνύματα;
 *   2. Υπάρχει χρησιμοποιήσιμο endpoint metadata συνημμένων
 *      (π.χ. `attachmentinfo`) και τι σχήμα έχει στην πράξη;
 *   3. Τι δέχεται/απαντά το Desk `POST /api/v1/tickets/{id}/attachments`;
 *
 *   node scripts/zoho-attachments-probe.mjs                      # βρίσκει μόνο του μήνυμα με συνημμένο
 *   node scripts/zoho-attachments-probe.mjs --message-id <id>    # συγκεκριμένο μήνυμα
 *   node scripts/zoho-attachments-probe.mjs --upload-to <ticketId>  # + probe του Desk upload
 *   node scripts/zoho-attachments-probe.mjs --env-file .env.production
 *
 * **Read-only by default.** Το ερώτημα 3 (Desk upload) τρέχει ΜΟΝΟ με
 * `--upload-to <ticketId>` που δίνει ρητά ο χρήστης· χωρίς αυτό
 * αναφέρεται ως «παραλείφθηκε». Το αρχείο που ανεβαίνει είναι δικής του
 * κατασκευής (`probe.txt`, λίγα bytes) — ποτέ αρχείο πελάτη.
 *
 * Ποτέ tokens στο output/αρχείο (ίδιο σχόλιο με το `zoho-discover.mjs`).
 * Ποτέ το περιεχόμενο email στο output/snapshot — μόνο μεγέθη, πλήθη,
 * τύποι, ονόματα headers (ίδιος κανόνας με `NormalizeStage.execute`,
 * `src/processing/stages/normalize.stage.ts:41`). Εξαίρεση ρητά σημασμένη:
 * τα πρώτα ~20 chars ενός base64 σώματος attachment, για να φανεί αν
 * υπάρχει καθόλου περιεχόμενο.
 *
 * Ανθεκτικό σε ζωντανό API με άγνωστα σχήματα: κάθε ερώτημα στο δικό του
 * try/catch — μια αποτυχία δεν μπλοκάρει τα υπόλοιπα. Σε 4xx καταγράφεται
 * status ΚΑΙ σώμα σφάλματος.
 *
 * Μηδέν dependencies — native fetch/FormData/Blob (Node 18+).
 */

import { pathToFileURL } from 'node:url';

import {
  C, say, head, ok, warn, fail,
  defaultEnvPath, loadEnv, need, getAccessToken, get, tryGet, describeAuthError,
  writeJsonSnapshot,
} from './zoho-common.mjs';

const OUT_DIR = '.zoho-discovery';
const BODY_PREVIEW_CHARS = 20;

// ── MIME structure parsing (pure — καμία δικτυακή κλήση) ─────────────

/**
 * Headers block → `{ name: value }` με πεζά ονόματα. Διπλώνει συνέχειες
 * πολλαπλών γραμμών (RFC 822 folding: γραμμή που ξεκινά με whitespace).
 */
export function parseMimeHeaders(headerBlock) {
  const lines = headerBlock.split(/\r\n|\n/);
  const headers = {};
  let lastKey = null;
  for (const line of lines) {
    if (/^[ \t]/.test(line) && lastKey) {
      headers[lastKey] += ` ${line.trim()}`;
      continue;
    }
    const m = /^([^:]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    headers[key] = m[2].trim();
    lastKey = key;
  }
  return headers;
}

/**
 * `Content-Type: text/plain; charset=utf-8` → `{ value: 'text/plain',
 * params: { charset: 'utf-8' } }`. Το `value` πάντα πεζά· τα quotes γύρω
 * από params παραμέτρους αφαιρούνται.
 */
export function parseHeaderParams(raw) {
  if (!raw) return { value: '', params: {} };
  const parts = raw.split(';').map((s) => s.trim());
  const value = parts[0].toLowerCase();
  const params = {};
  for (const p of parts.slice(1)) {
    const m = /^([^=]+)=(.*)$/.exec(p);
    if (!m) continue;
    let v = m[2].trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    params[m[1].trim().toLowerCase()] = v;
  }
  return { value, params };
}

/** Σπάει raw MIME part σε headers-block/body στην πρώτη κενή γραμμή. */
function splitHeadersBody(raw) {
  const m = /\r?\n\r?\n/.exec(raw);
  if (!m) return { headerBlock: raw, body: '' };
  return { headerBlock: raw.slice(0, m.index), body: raw.slice(m.index + m[0].length) };
}

/**
 * Χωρίζει multipart body στα raw κείμενα των parts, με βάση το boundary.
 * Ανεκτικό σε κομμένο/ελλιπές MIME: αν λείπει το closing `--boundary--`,
 * επιστρέφει `truncated: true` μαζί με ό,τι parts πρόλαβε να βρει — δεν
 * πετάει exception.
 */
function splitMultipart(body, boundary) {
  const truncated = !body.includes(`--${boundary}--`);
  const delim = `--${boundary}`;
  const segments = body.split(delim);
  const partsRaw = segments.slice(1); // το πρώτο segment είναι preamble
  const parts = [];
  for (let seg of partsRaw) {
    if (seg.startsWith('--')) break; // φτάσαμε στο τελικό "--boundary--"
    seg = seg.replace(/^\r?\n/, '');
    if (!seg.trim()) continue;
    parts.push(seg);
  }
  return { parts, truncated };
}

/**
 * Αναλύει ένα MIME part (πλήρες RFC822 μήνυμα ή nested part) σε δέντρο.
 *
 * Κόμβος: `{ contentType, filename, disposition, contentId,
 * transferEncoding, isInline, isAttachmentLike, sizeBytes, children? }`.
 * Σε attachment/inline φύλλα προστίθενται `hasBody` και
 * `bodyPreviewFirst20Chars` — **ρητά σημασμένο preview**, ποτέ το πλήρες
 * σώμα.
 */
export function parseMimeStructure(raw) {
  const { headerBlock, body } = splitHeadersBody(raw);
  const headers = parseMimeHeaders(headerBlock);

  const ct = parseHeaderParams(headers['content-type'] || 'text/plain');
  const cd = parseHeaderParams(headers['content-disposition'] || '');
  const transferEncoding = (headers['content-transfer-encoding'] || '').toLowerCase() || null;
  const contentId = headers['content-id'] ?? null;

  const filename = cd.params.filename ?? ct.params.name ?? null;
  const disposition = cd.value || null;
  const isInline = disposition === 'inline';
  const isAttachmentLike = disposition === 'attachment' || (!!filename && !isInline);

  const node = {
    contentType: ct.value || 'text/plain',
    filename,
    disposition,
    contentId,
    transferEncoding,
    isInline,
    isAttachmentLike,
  };

  if (node.contentType.startsWith('multipart/') && ct.params.boundary) {
    const { parts: rawParts, truncated } = splitMultipart(body, ct.params.boundary);
    node.sizeBytes = Buffer.byteLength(body, 'utf8');
    node.truncated = truncated;
    node.children = rawParts.map(parseMimeStructure);
    return node;
  }

  const bodyTrimmed = body.replace(/\r?\n$/, '');
  node.sizeBytes = Buffer.byteLength(bodyTrimmed, 'utf8');

  if (node.isAttachmentLike || node.isInline) {
    const sample = bodyTrimmed.trim().slice(0, BODY_PREVIEW_CHARS);
    node.hasBody = bodyTrimmed.trim().length > 0;
    node.bodyPreviewFirst20Chars = sample.length ? sample : null;
  }

  return node;
}

/** Μαζεύει, σε επίπεδη λίστα, όλα τα attachment/inline φύλλα ενός δέντρου. */
export function summarizeAttachments(tree, acc = []) {
  if (tree.children) {
    for (const child of tree.children) summarizeAttachments(child, acc);
    return acc;
  }
  if (tree.isAttachmentLike || tree.isInline) {
    acc.push({
      contentType: tree.contentType,
      filename: tree.filename,
      contentId: tree.contentId,
      disposition: tree.disposition,
      transferEncoding: tree.transferEncoding,
      isInline: tree.isInline,
      sizeBytes: tree.sizeBytes,
      hasBody: tree.hasBody,
      bodyPreviewFirst20Chars: tree.bodyPreviewFirst20Chars,
    });
  }
  return acc;
}

/** Ευανάγνωστη, indented αναπαράσταση του δέντρου — ποτέ περιεχόμενο σώματος. */
export function renderMimeTree(node, indent = '') {
  const tag = node.isAttachmentLike ? ' [attachment]' : node.isInline ? ' [inline]' : '';
  const fname = node.filename ? ` "${node.filename}"` : '';
  const enc = node.transferEncoding ? ` enc=${node.transferEncoding}` : '';
  const cid = node.contentId ? ` cid=${node.contentId}` : '';
  const trunc = node.truncated ? ' TRUNCATED' : '';
  const lines = [`${indent}${node.contentType}${fname}${enc}${cid} (${node.sizeBytes}B)${tag}${trunc}`];
  if (node.bodyPreviewFirst20Chars !== undefined) {
    lines.push(`${indent}  preview[0:${BODY_PREVIEW_CHARS}]=${JSON.stringify(node.bodyPreviewFirst20Chars)} hasBody=${node.hasBody}`);
  }
  for (const child of node.children ?? []) lines.push(renderMimeTree(child, `${indent}  `));
  return lines.join('\n');
}

// ── επιλογή μηνύματος/endpoint (pure) ─────────────────────────────────

/** Wire `hasAttachment` είναι string `"true"`/`"false"` (δες zoho-mail.client.ts). */
function wireHasAttachment(raw) {
  return raw === 'true' || raw === true || raw === '1';
}

/**
 * Από μια λίστα wire μηνυμάτων (`messages/view`), το πιο πρόσφατο με
 * `hasAttachment` true. `null` αν κανένα δεν έχει.
 */
export function pickMostRecentWithAttachment(messages) {
  const withAttachment = messages.filter((m) => wireHasAttachment(m.hasAttachment));
  if (!withAttachment.length) return null;
  return withAttachment.reduce((newest, m) =>
    Number(m.receivedTime) > Number(newest.receivedTime) ? m : newest,
  );
}

/**
 * Εύλογες παραλλαγές endpoint metadata συνημμένων — **δεν ξέρουμε αν
 * υπάρχει κάποιο**, οπότε δοκιμάζονται όλες και καταγράφεται τι απάντησε
 * η καθεμία (βλ. `probeAttachmentMetadata`).
 */
export function buildMetadataEndpointCandidates({ baseUrl, accountId, folderId, messageId }) {
  const base = `${baseUrl}/api/accounts/${accountId}`;
  return [
    { label: 'attachmentinfo (χωρίς folder)', url: `${base}/messages/${messageId}/attachmentinfo` },
    { label: 'attachmentinfo (με folder, όπως το content)', url: `${base}/folders/${folderId}/messages/${messageId}/attachmentinfo` },
    { label: 'attachments (πληθυντικός, χωρίς info)', url: `${base}/messages/${messageId}/attachments` },
    { label: 'attachments (με folder)', url: `${base}/folders/${folderId}/messages/${messageId}/attachments` },
    { label: 'details (μήπως τα attachments είναι μέσα στα message details)', url: `${base}/messages/${messageId}/details` },
  ];
}

/** Μικρό, αβλαβές, δικής μας κατασκευής αρχείο — ποτέ αρχείο πελάτη. */
function buildProbeFileContent() {
  return `zoho-attachments-probe ${new Date().toISOString()}\n`;
}

// ── network steps — κάθε ερώτημα στο δικό του try/catch ───────────────

/**
 * Βρίσκει το πιο πρόσφατο μήνυμα με συνημμένο, σαρώνοντας φακέλους. Ο
 * `Inbox` πρώτος (πιο πιθανός), μετά οι φάκελοι εργασίας, μετά ό,τι άλλο
 * υπάρχει — με ανώτατο όριο φακέλων ώστε να μην σαρωθούν όλοι οι ~150.
 */
async function findMessageWithAttachment(env, token, accountId, folderFilter = null) {
  const foldersRes = await get(`${env.ZOHO_MAIL_BASE_URL}/api/accounts/${accountId}/folders`, token);
  if (!foldersRes.ok) {
    warn(`folders: ${describeAuthError(foldersRes.status, foldersRes.json)}`);
    return { message: null, scanned: [] };
  }
  const folders = foldersRes.json?.data ?? [];

  const priority = (f) => {
    const name = (f.folderName || '').toLowerCase();
    if (name === 'inbox') return 0;
    if (/review|ticketed|skipped/.test(name)) return 1;
    return 2;
  };
  // Με `--folder` σαρώνεται **μόνο** ό,τι ταιριάζει: αλλιώς ένα μήνυμα σε
  // άλλον φάκελο (π.χ. παλιό στο Sent) κερδίζει τη σειρά προτεραιότητας και
  // το probe τρέχει σιωπηλά πάνω σε λάθος στόχο.
  const matchesFilter = (f) =>
    folderFilter === null ||
    (f.folderName || '').toLowerCase().includes(folderFilter.toLowerCase());

  const candidates = folders.filter(matchesFilter);
  if (candidates.length === 0 && folderFilter !== null) {
    warn(`Κανένας φάκελος δεν ταιριάζει με «${folderFilter}».`);
    return { message: null, scanned: [] };
  }

  const ordered = [...candidates].sort((a, b) => priority(a) - priority(b));
  const MAX_FOLDERS_SCANNED = 15;
  const toScan = ordered.slice(0, MAX_FOLDERS_SCANNED);

  const scanned = [];
  for (const folder of toScan) {
    const url = new URL(`${env.ZOHO_MAIL_BASE_URL}/api/accounts/${accountId}/messages/view`);
    url.searchParams.set('folderId', folder.folderId);
    url.searchParams.set('start', '0');
    url.searchParams.set('limit', '50');

    const res = await get(url.toString(), token);
    scanned.push({ folderId: folder.folderId, folderName: folder.folderName, status: res.status });
    if (!res.ok) continue;

    const found = pickMostRecentWithAttachment(res.json?.data ?? []);
    if (found) {
      return { message: { ...found, folderId: folder.folderId, folderName: folder.folderName }, scanned };
    }
  }

  return { message: null, scanned };
}

/** Ερώτημα 1: δομή του `originalmessage` για το μήνυμα-στόχο. */
async function probeOriginalMessage(env, token, accountId, messageId) {
  const url = `${env.ZOHO_MAIL_BASE_URL}/api/accounts/${accountId}/messages/${messageId}/originalmessage`;
  const res = await get(url, token);

  if (!res.ok) {
    return { ok: false, status: res.status, error: describeAuthError(res.status, res.json), responseBytes: res.bytes };
  }

  const rfc822 = res.json?.data?.content ?? '';
  const tree = parseMimeStructure(rfc822);
  const attachments = summarizeAttachments(tree);

  return {
    ok: true,
    responseBytes: res.bytes,
    rfc822Bytes: Buffer.byteLength(rfc822, 'utf8'),
    tree,
    attachments,
    // Q1: υπάρχουν όντως σώματα (base64 κλπ) μέσα στο originalmessage;
    allAttachmentsHaveBody: attachments.length > 0 && attachments.every((a) => a.hasBody),
    anyTruncated: containsTruncated(tree),
  };
}

function containsTruncated(node) {
  if (node.truncated) return true;
  return (node.children ?? []).some(containsTruncated);
}

/** Ερώτημα 2: δοκιμάζει τις εύλογες παραλλαγές endpoint metadata. */
async function probeAttachmentMetadata(env, token, accountId, folderId, messageId) {
  const candidates = buildMetadataEndpointCandidates({
    baseUrl: env.ZOHO_MAIL_BASE_URL,
    accountId,
    folderId: folderId ?? '(άγνωστο)',
    messageId,
  });

  const results = [];
  for (const c of candidates) {
    try {
      const res = await get(c.url, token);
      results.push({
        label: c.label,
        url: c.url,
        status: res.status,
        ok: res.ok,
        // Ποτέ ολόκληρο σώμα — μόνο τα κλειδιά του σχήματος, αν 200.
        schemaKeys: res.ok ? topLevelKeys(res.json) : undefined,
        error: res.ok ? undefined : describeAuthError(res.status, res.json),
      });
    } catch (e) {
      results.push({ label: c.label, url: c.url, error: e.message });
    }
  }
  return results;
}

function topLevelKeys(json) {
  if (!json || typeof json !== 'object') return [];
  const keys = Object.keys(json);
  const dataKeys = Array.isArray(json.data)
    ? (json.data[0] ? Object.keys(json.data[0]) : [])
    : json.data && typeof json.data === 'object'
      ? Object.keys(json.data)
      : [];
  return { top: keys, dataItem: dataKeys };
}

/** Ερώτημα 3: Desk upload — ΜΟΝΟ όταν δόθηκε ρητά `--upload-to`. */
async function probeDeskUpload(env, ticketId) {
  const token = await getAccessToken(env, 'DESK');
  const orgId = env.ZOHO_DESK_ORG_ID;
  if (!orgId) {
    warn('ZOHO_DESK_ORG_ID λείπει από το env — παραλείπεται το Desk upload probe.');
    return null;
  }

  const url = `${env.ZOHO_DESK_BASE_URL}/api/v1/tickets/${ticketId}/attachments`;
  const content = buildProbeFileContent();

  // (a) έγκυρο upload
  let success;
  try {
    const form = new FormData();
    form.append('file', new Blob([content], { type: 'text/plain' }), 'probe.txt');
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Zoho-oauthtoken ${token}`, orgId },
      body: form,
    });
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : {}; } catch { json = { _raw: text.slice(0, 400) }; }
    success = {
      status: res.status,
      ok: res.ok,
      bytesSent: Buffer.byteLength(content, 'utf8'),
      schemaKeys: res.ok ? topLevelKeys(json) : undefined,
      error: res.ok ? undefined : describeAuthError(res.status, json),
      raw: res.ok ? undefined : json,
    };
  } catch (e) {
    success = { error: e.message };
  }

  // (b) σκόπιμη απόρριψη — ticket id που δεν υπάρχει, για να φανεί το σχήμα σφάλματος
  let rejection;
  try {
    const badUrl = `${env.ZOHO_DESK_BASE_URL}/api/v1/tickets/${ticketId}-does-not-exist-probe/attachments`;
    const form = new FormData();
    form.append('file', new Blob([content], { type: 'text/plain' }), 'probe.txt');
    const res = await fetch(badUrl, {
      method: 'POST',
      headers: { Authorization: `Zoho-oauthtoken ${token}`, orgId },
      body: form,
    });
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : {}; } catch { json = { _raw: text.slice(0, 400) }; }
    rejection = { status: res.status, ok: res.ok, body: json };
  } catch (e) {
    rejection = { error: e.message };
  }

  return { success, rejection };
}

// ── main ────────────────────────────────────────────────────────────

/**
 * Άγκυρα η θέση του script, όχι το cwd (T55/D21): το `.env` ζει στο
 * `apps/api/`, ενώ το cwd είναι ό,τι έτυχε. Ρητό `--env-file` υπερισχύει και
 * παραμένει σχετικό ως προς το cwd — όποιος το γράφει εννοεί «εδώ που στέκομαι».
 */
export function parseArgs(argv) {
  const fileIdx = argv.indexOf('--env-file');
  const envFile =
    fileIdx !== -1 ? argv[fileIdx + 1] : defaultEnvPath(import.meta.url);

  const msgIdx = argv.indexOf('--message-id');
  const messageId = msgIdx !== -1 ? argv[msgIdx + 1] : null;

  const uploadIdx = argv.indexOf('--upload-to');
  const uploadTo = uploadIdx !== -1 ? argv[uploadIdx + 1] : null;

  const folderIdx = argv.indexOf('--folder');
  const folder = folderIdx !== -1 ? argv[folderIdx + 1] : null;

  return { envFile, messageId, uploadTo, folder };
}

async function main() {
  const { envFile, messageId: messageIdArg, uploadTo, folder } = parseArgs(process.argv.slice(2));

  const env = loadEnv(envFile);
  need(env, [
    'ZOHO_ACCOUNTS_BASE_URL', 'ZOHO_MAIL_BASE_URL', 'ZOHO_DESK_BASE_URL',
    'ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET', 'ZOHO_MAIL_REFRESH_TOKEN',
  ]);

  const findings = {
    capturedAt: new Date().toISOString(),
    q1_originalMessage: null,
    q2_attachmentMetadata: null,
    q3_deskUpload: null,
  };

  // ── setup: account + μήνυμα-στόχος ──────────────────────────────────
  head('Zoho attachments probe');
  let accountId = null;
  let token = null;
  let target = null;

  try {
    token = await getAccessToken(env, 'MAIL');
    ok('Mail access token OK');

    const accountsRes = await tryGet('accounts', `${env.ZOHO_MAIL_BASE_URL}/api/accounts`, token);
    accountId = accountsRes?.data?.[0]?.accountId ? String(accountsRes.data[0].accountId) : null;
    if (!accountId) throw new Error('Κανένας Mail account — έλεγξε το scope ZohoMail.accounts.READ.');
    ok(`account: ${accountId}`);

    if (messageIdArg) {
      target = { messageId: messageIdArg, folderId: null, folderName: '(δόθηκε ρητά)' };
      ok(`Χρήση --message-id ${messageIdArg}`);
    } else {
      const { message, scanned } = await findMessageWithAttachment(env, token, accountId, folder);
      say(`  ${C.dim}φάκελοι που σαρώθηκαν: ${scanned.map((s) => `${s.folderName}(${s.status})`).join(', ') || '(κανένας)'}${C.r}`);
      if (!message) {
        warn('Δεν βρέθηκε μήνυμα με hasAttachment=true στους φακέλους που σαρώθηκαν. Δώσε --message-id.');
      } else {
        target = message;
        ok(`Βρέθηκε μήνυμα ${target.messageId} στο φάκελο ${target.folderName} (${target.folderId})`);
      }
    }
  } catch (e) {
    fail(`Setup: ${e.message}`);
  }

  // ── Ερώτημα 1 ────────────────────────────────────────────────────────
  head('Ερώτημα 1: originalmessage — πλήρες MIME ή κόβεται;');
  if (target && accountId) {
    try {
      const result = await probeOriginalMessage(env, token, accountId, target.messageId);
      findings.q1_originalMessage = { messageId: target.messageId, ...result };
      if (!result.ok) {
        fail(`originalmessage: ${result.error} (status ${result.status})`);
      } else {
        ok(`response: ${result.responseBytes}B σύνολο, rfc822: ${result.rfc822Bytes}B`);
        say(renderMimeTree(result.tree).split('\n').map((l) => `  ${l}`).join('\n'));
        if (result.attachments.length === 0) {
          warn('Καμία attachment/inline part βρέθηκε στη δομή MIME.');
        } else if (result.allAttachmentsHaveBody) {
          ok(`Όλα τα ${result.attachments.length} attachment/inline parts έχουν σώμα (base64) μέσα στο originalmessage.`);
        } else {
          warn('Κάποια attachment/inline parts ΔΕΝ έχουν σώμα — πιθανή απόκοψη.');
        }
        if (result.anyTruncated) warn('Το MIME δείχνει truncated multipart (λείπει closing boundary).');
      }
    } catch (e) {
      fail(`originalmessage: ${e.message}`);
      findings.q1_originalMessage = { messageId: target.messageId, ok: false, error: e.message };
    }
  } else {
    warn('Παραλείφθηκε — δεν υπάρχει μήνυμα-στόχος (δες Setup).');
    findings.q1_originalMessage = { skipped: 'no target message' };
  }

  // ── Ερώτημα 2 ────────────────────────────────────────────────────────
  head('Ερώτημα 2: endpoint metadata συνημμένων');
  if (target && accountId) {
    try {
      const results = await probeAttachmentMetadata(env, token, accountId, target.folderId, target.messageId);
      findings.q2_attachmentMetadata = results;
      for (const r of results) {
        if (r.ok) {
          ok(`${r.label}: 200 — top keys=[${r.schemaKeys.top.join(', ')}] item keys=[${(r.schemaKeys.dataItem ?? []).join(', ')}]`);
        } else if (r.status) {
          warn(`${r.label}: ${r.error} (status ${r.status})`);
        } else {
          warn(`${r.label}: ${r.error}`);
        }
      }
      if (!results.some((r) => r.ok)) {
        warn('Καμία παραλλαγή δεν απάντησε 200 — αρνητικό αποτέλεσμα, καταγράφηκε ρητά.');
      }
    } catch (e) {
      fail(`attachment metadata: ${e.message}`);
      findings.q2_attachmentMetadata = { error: e.message };
    }
  } else {
    warn('Παραλείφθηκε — δεν υπάρχει μήνυμα-στόχος (δες Setup).');
    findings.q2_attachmentMetadata = { skipped: 'no target message' };
  }

  // ── Ερώτημα 3 ────────────────────────────────────────────────────────
  head('Ερώτημα 3: Desk attachments upload');
  if (!uploadTo) {
    say(`  ${C.dim}παραλείφθηκε (θέλει --upload-to <ticketId>)${C.r}`);
    findings.q3_deskUpload = { skipped: 'no --upload-to' };
  } else {
    need(env, ['ZOHO_DESK_REFRESH_TOKEN', 'ZOHO_DESK_ORG_ID']);
    try {
      const result = await probeDeskUpload(env, uploadTo);
      findings.q3_deskUpload = { ticketId: uploadTo, ...result };
      if (!result) {
        // ήδη προειδοποιήθηκε (λείπει orgId)
      } else {
        const { success, rejection } = result;
        if (success?.ok) {
          ok(`Upload OK: ${success.status}, ${success.bytesSent}B στάλθηκαν, keys=[${(success.schemaKeys?.top ?? []).join(', ')}]`);
        } else if (success?.status) {
          warn(`Upload: ${success.error} (status ${success.status}) — πιθανό 403 org, αναμενόμενο.`);
        } else {
          warn(`Upload: ${success?.error ?? '(άγνωστο σφάλμα)'}`);
        }
        if (rejection?.status) {
          ok(`Απόρριψη (ticket ανύπαρκτο): status ${rejection.status}, σώμα=${JSON.stringify(rejection.body).slice(0, 300)}`);
        } else if (rejection?.error) {
          warn(`Απόρριψη-probe: ${rejection.error}`);
        }
      }
    } catch (e) {
      fail(`Desk upload: ${e.message}`);
      findings.q3_deskUpload = { ticketId: uploadTo, error: e.message };
    }
  }

  // ── snapshot + περίληψη ──────────────────────────────────────────────
  const file = writeJsonSnapshot(OUT_DIR, 'attachments-probe', findings);
  head('Περίληψη');
  say(`1. originalmessage πλήρες MIME με σώματα;  ${summaryLine(findings.q1_originalMessage)}`);
  say(`2. endpoint metadata συνημμένων;            ${summaryLine2(findings.q2_attachmentMetadata)}`);
  say(`3. Desk attachments upload σχήμα/όρια;       ${summaryLine3(findings.q3_deskUpload)}`);
  say(`\n  ${C.dim}Snapshot: ${file}${C.r}\n`);
}

function summaryLine(q1) {
  if (!q1) return 'άγνωστο';
  if (q1.skipped) return `παραλείφθηκε (${q1.skipped})`;
  if (!q1.ok) return `αποτυχία (${q1.error ?? q1.status})`;
  if (q1.attachments?.length === 0) return 'δεν βρέθηκαν attachment parts στο μήνυμα-στόχο';
  return q1.allAttachmentsHaveBody
    ? `ΝΑΙ — ${q1.attachments.length} parts με σώμα μέσα στο originalmessage`
    : 'ΟΧΙ πλήρες — κάποια parts χωρίς σώμα (πιθανή απόκοψη)';
}

function summaryLine2(q2) {
  if (!q2) return 'άγνωστο';
  if (q2.skipped) return `παραλείφθηκε (${q2.skipped})`;
  if (!Array.isArray(q2)) return `αποτυχία (${q2.error})`;
  const hit = q2.find((r) => r.ok);
  return hit ? `ΝΑΙ — ${hit.label}` : 'ΟΧΙ — καμία παραλλαγή δεν απάντησε 200 (αρνητικό αποτέλεσμα)';
}

function summaryLine3(q3) {
  if (!q3) return 'άγνωστο';
  if (q3.skipped) return `παραλείφθηκε (${q3.skipped})`;
  if (q3.error) return `αποτυχία (${q3.error})`;
  const s = q3.success;
  if (s?.ok) return `200 — keys=[${(s.schemaKeys?.top ?? []).join(', ')}]`;
  return `${s?.status ?? '?'} ${s?.error ?? ''}`.trim();
}

// Τρέχει μόνο ως εντολή — το import από τα tests δεν κάνει δικτυακές κλήσεις.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    fail(e.stack ?? String(e));
    process.exit(1);
  });
}
