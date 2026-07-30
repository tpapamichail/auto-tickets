import { htmlToText } from './html-to-text';
import { collapseLogBlocks } from './log-collapser';
import { stripQuotedReply } from './quote-stripper';
import { stripSignature } from './signature-stripper';

export interface NormalizedText {
  text: string;
  wasTruncated: boolean;
  /** Πόσες γραμμές log/κώδικα συμπιέστηκαν — **μετρική**, δεν αλλάζει απόφαση. */
  collapsedLogLines: number;
}

/**
 * Πόσες γραμμές κάθε log/stack-trace block επιβιώνουν. Οι πρώτες γραμμές είναι
 * το σήμα που χρειάζεται ο classifier (`PHP Fatal error: Allowed memory size
 * exhausted`), οι επόμενες δεκάδες stack frames όχι.
 */
const MAX_LOG_LINES = 5;

/**
 * Ορχηστρώνει NFC → html-to-text → quote-stripper → signature-stripper →
 * συμπίεση log blocks και κόβει σε `maxChars` κρατώντας την αρχή του μηνύματος.
 *
 * **Η κανονικοποίηση NFC είναι πρώτη, και είναι απαίτηση, όχι καλλωπισμός.**
 * Το `fold()` του redactor δουλεύει χαρακτήρα-προς-χαρακτήρα **διατηρώντας το
 * μήκος**, ώστε τα `hits.index` να ισχύουν πάνω στο κείμενο εισόδου· σε NFD
 * (`α` + combining tonos = δύο codepoints) αυτό σπάει. Επίσης τα quote markers
 * («Στις … έγραψε:») έχουν τονισμένα ελληνικά και δεν θα ταίριαζαν σε NFD.
 * Μία κανονικοποίηση, στην αρχή, και όλα τα επόμενα βασίζονται σε αυτήν.
 *
 * **Η συμπίεση προηγείται του truncate**: αλλιώς 40 γραμμές stack trace τρώνε
 * το `maxContentChars` και σπρώχνουν έξω το χρήσιμο κείμενο.
 */
export function normalize(input: string, maxChars: number): NormalizedText {
  const nfc = input.normalize('NFC');
  const plain = htmlToText(nfc);
  const withoutQuote = stripQuotedReply(plain);
  const withoutSignature = stripSignature(withoutQuote);
  const collapsed = collapseLogBlocks(withoutSignature, MAX_LOG_LINES);
  const trimmed = collapsed.text.trim();

  if (trimmed.length <= maxChars) {
    return {
      text: trimmed,
      wasTruncated: false,
      collapsedLogLines: collapsed.collapsedLines,
    };
  }

  return {
    text: trimmed.slice(0, maxChars),
    wasTruncated: true,
    collapsedLogLines: collapsed.collapsedLines,
  };
}
