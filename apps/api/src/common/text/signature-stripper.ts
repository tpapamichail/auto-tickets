const MIN_RESULT_LENGTH = 20;

/**
 * Κόβει το email signature (RFC 3676 delimiter "-- " σε δική του γραμμή).
 * Συντηρητικό: αν το αποτέλεσμα θα ήταν κάτω από MIN_RESULT_LENGTH χαρακτήρες,
 * επιστρέφει το αρχικό κείμενο αναλλοίωτο.
 */
export function stripSignature(text: string): string {
  const match = /^-- ?\s*$/m.exec(text);
  if (!match) {
    return text;
  }

  const result = text.slice(0, match.index).trimEnd();
  if (result.length < MIN_RESULT_LENGTH) {
    return text;
  }

  return result;
}
