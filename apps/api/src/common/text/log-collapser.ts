export interface CollapsedLogs {
  readonly text: string;
  readonly collapsedLines: number;
}

interface LineBlock {
  readonly start: number; // πρώτη γραμμή, inclusive
  readonly end: number; // τελευταία γραμμή, inclusive
}

/**
 * Ξεχωριστά σήματα ότι μια γραμμή είναι log/κώδικας: timestamp στην αρχή,
 * absolute path γνωστού hosting layout, stack frames Node/PHP, ή τα
 * χαρακτηριστικά μηνύματα `PHP Fatal error`/`Stack trace:`.
 */
function isLogLikeLine(line: string): boolean {
  return (
    /^\s*\[?\d{4}-\d{2}-\d{2}/.test(line) ||
    /^\s*\[?\d{2}:\d{2}:\d{2}/.test(line) ||
    /\/(?:home|var|usr)\//.test(line) ||
    /^\s*at\s+\S/.test(line) ||
    /^\s*#\d+\s/.test(line) ||
    /PHP Fatal error/.test(line) ||
    /Stack trace:/.test(line)
  );
}

/** Ανιχνεύει fenced code blocks (```) — δεν χρειάζονται κατώφλι 3 γραμμών: η ίδια η οριοθέτηση είναι το σήμα. */
function findFencedBlocks(lines: readonly string[]): LineBlock[] {
  const blocks: LineBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    if (/^\s*```/.test(lines[i])) {
      let end = i + 1;
      while (end < lines.length && !/^\s*```/.test(lines[end])) end += 1;
      if (end >= lines.length) end = lines.length - 1;
      blocks.push({ start: i, end });
      i = end + 1;
    } else {
      i += 1;
    }
  }
  return blocks;
}

/** Ανιχνεύει `<pre>…</pre>` blocks — ίδια λογική με τα fenced blocks. */
function findPreBlocks(lines: readonly string[]): LineBlock[] {
  const blocks: LineBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    if (/<pre[\s>]/i.test(lines[i])) {
      let end = i;
      while (end < lines.length && !/<\/pre>/i.test(lines[end])) end += 1;
      if (end >= lines.length) end = lines.length - 1;
      blocks.push({ start: i, end });
      i = end + 1;
    } else {
      i += 1;
    }
  }
  return blocks;
}

/** ≥3 συνεχόμενες log-like γραμμές εκτός των ήδη οριοθετημένων (fenced/pre) blocks. */
function findImplicitBlocks(
  lines: readonly string[],
  excluded: readonly LineBlock[],
): LineBlock[] {
  const isExcluded = (index: number): boolean =>
    excluded.some((block) => index >= block.start && index <= block.end);

  const blocks: LineBlock[] = [];
  let runStart = -1;
  for (let i = 0; i <= lines.length; i += 1) {
    const logLike =
      i < lines.length && !isExcluded(i) && isLogLikeLine(lines[i]);
    if (logLike) {
      if (runStart === -1) runStart = i;
    } else if (runStart !== -1) {
      const runEnd = i - 1;
      if (runEnd - runStart + 1 >= 3)
        blocks.push({ start: runStart, end: runEnd });
      runStart = -1;
    }
  }
  return blocks;
}

/**
 * Συμπιέζει μεγάλα log/stack-trace/κώδικα blocks: κρατά τις πρώτες
 * `maxLines` γραμμές κάθε block και αντικαθιστά το υπόλοιπο με ένα μήνυμα
 * παράλειψης. Οι πρώτες γραμμές μένουν επίτηδες — π.χ. το `PHP Fatal error:
 * Allowed memory size exhausted` είναι το σήμα που χρειάζεται ο classifier,
 * οι επόμενες δεκάδες γραμμές stack frames όχι.
 *
 * Pure function: αφαιρεί θόρυβο, δεν λογοκρίνει — γι' αυτό επιστρέφει
 * πλήθος παραλειπόμενων γραμμών, όχι spans.
 */
export function collapseLogBlocks(
  text: string,
  maxLines: number,
): CollapsedLogs {
  if (text === '') return { text: '', collapsedLines: 0 };

  const lines = text.split('\n');
  const fenced = findFencedBlocks(lines);
  const pre = findPreBlocks(lines);
  const explicit = [...fenced, ...pre].sort((a, b) => a.start - b.start);
  const implicit = findImplicitBlocks(lines, explicit);
  const blocks = [...explicit, ...implicit].sort((a, b) => a.start - b.start);

  const keepCount = Math.max(maxLines, 0);
  const outLines: string[] = [];
  let collapsedLines = 0;
  let cursor = 0;

  for (const block of blocks) {
    for (; cursor < block.start; cursor += 1) outLines.push(lines[cursor]);

    const blockLength = block.end - block.start + 1;
    const keep = Math.min(keepCount, blockLength);
    for (let k = 0; k < keep; k += 1) outLines.push(lines[block.start + k]);

    const omitted = blockLength - keep;
    if (omitted > 0) {
      outLines.push(`[… ${omitted} γραμμές log/κώδικα παραλείφθηκαν]`);
      collapsedLines += omitted;
    }
    cursor = block.end + 1;
  }
  for (; cursor < lines.length; cursor += 1) outLines.push(lines[cursor]);

  return { text: outLines.join('\n'), collapsedLines };
}
