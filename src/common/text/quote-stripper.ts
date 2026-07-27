/**
 * Κόβει το quoted-reply chain από ένα plain text email body.
 * Κόβει στο πρώτο (νωρίτερο) από τα γνωστά quote markers.
 */
export function stripQuotedReply(text: string): string {
  const markerPatterns: RegExp[] = [
    // "On Mon, Jan 1, 2024 at 10:00 AM, John Doe <j@x.com> wrote:"
    /^On\s[\s\S]{0,300}?wrote:\s*$/im,
    // Ελληνικό ισοδύναμο: "Στις ... έγραψε:"
    /^Στις\s[\s\S]{0,300}?έγραψε:\s*$/im,
    // "-----Original Message-----"
    /^-{2,}\s*Original Message\s*-{2,}\s*$/im,
    // Outlook divider: μια γραμμή μόνο από κάτω-παύλες
    /^_{8,}\s*$/m,
    // From: ... Sent: ... To: ... block (χωρίς να χρειάζεται divider μπροστά)
    /^From:.*$[\s\S]{0,200}?^Sent:.*$[\s\S]{0,200}?^To:.*$/im,
  ];

  let cutIndex = text.length;
  for (const pattern of markerPatterns) {
    const match = pattern.exec(text);
    if (match && match.index < cutIndex) {
      cutIndex = match.index;
    }
  }

  let result = text.slice(0, cutIndex);
  result = stripTrailingQuoteLines(result);

  return result.trimEnd();
}

/**
 * Αφαιρεί συνεχόμενο block γραμμών που ξεκινούν με '>' στο τέλος του κειμένου
 * (αγνοώντας τυχόν κενές γραμμές στο τέλος).
 */
function stripTrailingQuoteLines(text: string): string {
  const lines = text.split(/\r?\n/);

  let end = lines.length;
  while (end > 0 && lines[end - 1].trim() === '') {
    end--;
  }

  let start = end;
  while (start > 0 && lines[start - 1].trim().startsWith('>')) {
    start--;
  }

  if (start < end) {
    return lines.slice(0, start).join('\n');
  }

  return text;
}
