/**
 * Tests για τα pure helpers του zoho-attachments-probe: ο MIME structure
 * parser και η επιλογή μηνύματος/endpoint. Καμία δικτυακή κλήση.
 *
 *   node --test scripts/
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseMimeStructure,
  summarizeAttachments,
  pickMostRecentWithAttachment,
  buildMetadataEndpointCandidates,
  parseArgs,
} from './zoho-attachments-probe.mjs';

const CRLF = '\r\n';

describe('parseMimeStructure', () => {
  test('απλό μήνυμα χωρίς multipart δεν έχει attachments', () => {
    const raw = [
      'From: a@example.com',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Γεια σου κόσμε',
    ].join(CRLF);

    const tree = parseMimeStructure(raw);

    assert.equal(tree.contentType, 'text/plain');
    assert.equal(tree.isAttachmentLike, false);
    assert.equal(tree.isInline, false);
    assert.equal(tree.filename, null);
    assert.equal(tree.children, undefined);
    assert.ok(tree.sizeBytes > 0);
  });

  test('nested multipart: mixed > alternative(text/html) + attachment pdf', () => {
    const inner = [
      '--inner',
      'Content-Type: text/plain',
      '',
      'plain body',
      '--inner',
      'Content-Type: text/html',
      '',
      '<p>html body</p>',
      '--inner--',
    ].join(CRLF);

    const pdfBody = 'JVBERi0xLjQKJcOkw7zDtsOfCjIgMCBvYmoKPDwvTGVuZ3RoIDMgMCBSPj4=';

    const outer = [
      'From: a@example.com',
      'Content-Type: multipart/mixed; boundary="outer"',
      '',
      '--outer',
      'Content-Type: multipart/alternative; boundary="inner"',
      '',
      inner,
      '--outer',
      'Content-Type: application/pdf; name="doc.pdf"',
      'Content-Disposition: attachment; filename="doc.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      pdfBody,
      '--outer--',
    ].join(CRLF);

    const tree = parseMimeStructure(outer);

    assert.equal(tree.contentType, 'multipart/mixed');
    assert.equal(tree.children.length, 2);

    const [alt, attachment] = tree.children;
    assert.equal(alt.contentType, 'multipart/alternative');
    assert.equal(alt.children.length, 2);
    assert.equal(alt.children[0].contentType, 'text/plain');
    assert.equal(alt.children[1].contentType, 'text/html');

    assert.equal(attachment.contentType, 'application/pdf');
    assert.equal(attachment.filename, 'doc.pdf');
    assert.equal(attachment.disposition, 'attachment');
    assert.equal(attachment.isAttachmentLike, true);
    assert.equal(attachment.transferEncoding, 'base64');
    assert.equal(attachment.hasBody, true);
    assert.equal(attachment.bodyPreviewFirst20Chars, pdfBody.slice(0, 20));
    // Ποτέ το πλήρες σώμα στο output.
    assert.notEqual(attachment.bodyPreviewFirst20Chars, pdfBody);
  });

  test('inline εικόνα με Content-ID σημαίνεται ως inline, όχι attachment', () => {
    const imgBody = 'iVBORw0KGgoAAAANSUhEUgAAAAUA';

    const raw = [
      'Content-Type: multipart/related; boundary="rel"',
      '',
      '--rel',
      'Content-Type: text/html',
      '',
      '<p>κείμενο με <img src="cid:img1@zoho"></p>',
      '--rel',
      'Content-Type: image/png',
      'Content-Disposition: inline; filename="image.png"',
      'Content-ID: <img1@zoho>',
      'Content-Transfer-Encoding: base64',
      '',
      imgBody,
      '--rel--',
    ].join(CRLF);

    const tree = parseMimeStructure(raw);
    const image = tree.children[1];

    assert.equal(image.isInline, true);
    assert.equal(image.isAttachmentLike, false);
    assert.equal(image.contentId, '<img1@zoho>');
    assert.equal(image.filename, 'image.png');
    assert.equal(image.bodyPreviewFirst20Chars, imgBody.slice(0, 20));
  });

  test('part χωρίς filename δεν σημειώνεται ως attachment', () => {
    const raw = [
      'Content-Type: multipart/alternative; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain',
      '',
      'απλό κείμενο χωρίς filename',
      '--b--',
    ].join(CRLF);

    const tree = parseMimeStructure(raw);
    const [plain] = tree.children;

    assert.equal(plain.filename, null);
    assert.equal(plain.isAttachmentLike, false);
    assert.equal(plain.bodyPreviewFirst20Chars, undefined);
  });

  test('κομμένο MIME (χωρίς closing boundary) σημειώνεται truncated, δεν πετάει exception', () => {
    const raw = [
      'Content-Type: multipart/mixed; boundary="cut"',
      '',
      '--cut',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename="doc.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'SGVsbG8gd29ybGQ', // κομμένο base64, καμία τελική boundary
    ].join(CRLF);

    const tree = parseMimeStructure(raw);

    assert.equal(tree.truncated, true);
    assert.equal(tree.children.length, 1);
    assert.equal(tree.children[0].filename, 'doc.pdf');
  });

  test('ελλιπές μήνυμα χωρίς κενή γραμμή headers/body δεν πετάει exception', () => {
    const raw = 'Content-Type: text/plain';

    const tree = parseMimeStructure(raw);

    assert.equal(tree.contentType, 'text/plain');
    assert.equal(tree.sizeBytes, 0);
  });

  test('μήνυμα χωρίς κανένα Content-Type default σε text/plain', () => {
    const raw = ['From: a@example.com', '', 'σώμα χωρίς content-type'].join(CRLF);

    const tree = parseMimeStructure(raw);

    assert.equal(tree.contentType, 'text/plain');
  });
});

describe('summarizeAttachments', () => {
  test('μαζεύει όλα τα attachment/inline φύλλα του δέντρου', () => {
    const raw = [
      'Content-Type: multipart/mixed; boundary="o"',
      '',
      '--o',
      'Content-Type: text/plain',
      '',
      'plain',
      '--o',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename="a.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'QUJDREVGRw==',
      '--o',
      'Content-Type: image/png',
      'Content-Disposition: inline; filename="b.png"',
      'Content-ID: <img1>',
      'Content-Transfer-Encoding: base64',
      '',
      'iVBORw0KGgo=',
      '--o--',
    ].join(CRLF);

    const tree = parseMimeStructure(raw);
    const items = summarizeAttachments(tree);

    assert.equal(items.length, 2);
    assert.deepEqual(items.map((i) => i.filename), ['a.pdf', 'b.png']);
    assert.deepEqual(items.map((i) => i.isInline), [false, true]);
    assert.ok(items.every((i) => i.hasBody === true));
  });

  test('χωρίς κανένα attachment επιστρέφει άδειο πίνακα', () => {
    const raw = ['Content-Type: text/plain', '', 'κείμενο'].join(CRLF);
    const tree = parseMimeStructure(raw);
    assert.deepEqual(summarizeAttachments(tree), []);
  });
});

describe('pickMostRecentWithAttachment', () => {
  test('διαλέγει το πιο πρόσφατο μήνυμα με hasAttachment true', () => {
    const messages = [
      { messageId: '1', hasAttachment: 'false', receivedTime: '3000' },
      { messageId: '2', hasAttachment: 'true', receivedTime: '1000' },
      { messageId: '3', hasAttachment: 'true', receivedTime: '2000' },
    ];

    const picked = pickMostRecentWithAttachment(messages);
    assert.equal(picked.messageId, '3');
  });

  test('χωρίς κανένα hasAttachment true επιστρέφει null', () => {
    const messages = [
      { messageId: '1', hasAttachment: 'false', receivedTime: '3000' },
      { messageId: '2', hasAttachment: undefined, receivedTime: '1000' },
    ];
    assert.equal(pickMostRecentWithAttachment(messages), null);
  });

  test('άδεια λίστα επιστρέφει null', () => {
    assert.equal(pickMostRecentWithAttachment([]), null);
  });
});

describe('buildMetadataEndpointCandidates', () => {
  test('παράγει τις εύλογες παραλλαγές με σωστή αντικατάσταση παραμέτρων', () => {
    const candidates = buildMetadataEndpointCandidates({
      baseUrl: 'https://mail.zoho.eu',
      accountId: 'ACC1',
      folderId: 'FOLD1',
      messageId: 'MSG1',
    });

    assert.ok(candidates.length >= 3);
    for (const c of candidates) {
      assert.ok(c.label, 'κάθε candidate έχει label');
      assert.ok(c.url.startsWith('https://mail.zoho.eu/api/accounts/ACC1/'));
      assert.ok(c.url.includes('MSG1'));
    }
    // Τουλάχιστον μία παραλλαγή δοκιμάζει το ακριβές attachmentinfo endpoint.
    assert.ok(candidates.some((c) => c.url.includes('attachmentinfo')));
  });
});

describe('parseArgs — το .env του api, όχι της ρίζας (T55/D21)', () => {
  test('χωρίς --env-file πέφτει στο apps/api/.env, ανεξάρτητα από το cwd', () => {
    const { envFile } = parseArgs([]);
    assert.ok(
      envFile.endsWith('/apps/api/.env'),
      `περίμενα path προς apps/api/.env, πήρα: ${envFile}`,
    );
    assert.ok(envFile.startsWith('/'), 'περίμενα απόλυτο path');
  });

  test('ρητό --env-file υπερισχύει του default', () => {
    const { envFile } = parseArgs(['--env-file', '.env.production']);
    assert.equal(envFile, '.env.production');
  });

  test('τα υπόλοιπα ορίσματα δεν επηρεάζονται', () => {
    const args = parseArgs(['--message-id', '42', '--folder', 'Inbox']);
    assert.equal(args.messageId, '42');
    assert.equal(args.folder, 'Inbox');
    assert.equal(args.uploadTo, null);
  });
});
