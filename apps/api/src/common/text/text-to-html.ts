/**
 * Μετατρέπει plain text (π.χ. το ήδη-παραχθέν από τον `htmlToText` σώμα ενός
 * email) σε HTML fragment κατάλληλο για πεδία του Zoho Desk που αποδίδονται
 * ως HTML (`description` του ticket, `content` του σχολίου) — εκεί ο
 * χαρακτήρας newline (`\n`) είναι απλό whitespace και οι αλλαγές γραμμής
 * χάνονται αν δεν μετατραπούν ρητά σε `<br />`.
 *
 * Το escaping γίνεται **πρώτα**, πριν από οποιαδήποτε μετατροπή newline, και
 * το `&` γίνεται escape πρώτο από όλους τους άλλους χαρακτήρες — αλλιώς τα
 * entities που παράγουν τα επόμενα βήματα (`&lt;`, `&quot;`, …) θα ξαναγίνο-
 * νταν escape και θα κατέληγαν διπλά (`&amp;lt;`). Το input εδώ είναι σκόπιμα
 * μη-λογοκριμένο, untrusted περιεχόμενο πελάτη (δες `buildDescription` στο
 * `act.stage.ts`) και πρέπει να φύγει προς το Desk ως ακίνδυνο κείμενο, ποτέ
 * ως ερμηνεύσιμο HTML markup — αλλιώς ένα `<script>` μέσα σε email γίνεται
 * injection στο UI του Desk.
 */
export function textToHtml(text: string): string {
  if (text.trim() === '') {
    return '';
  }

  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  return escaped
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '<br />');
}
