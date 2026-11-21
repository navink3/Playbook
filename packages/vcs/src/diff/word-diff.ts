/**
 * Word-level differences between two texts (text and rich-text values), for showing what changed
 * inside a field. Display only: merges still treat the whole field as one value.
 * Uses the Myers shortest-edit algorithm over words, spaces and punctuation.
 */

export interface WordChange {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

/**
 * Words (letters, digits, joined by apostrophes or hyphens), runs of white space, and every other
 * character on its own. Together the tokens are exactly the original text.
 */
const TOKEN = /\s+|[\p{L}\p{M}\p{N}_]+(?:['’-][\p{L}\p{M}\p{N}_]+)*|[^\s\p{L}\p{M}\p{N}_]/gu;

/** Splits text into words, spaces and punctuation; joining the tokens gives the text back. */
export function tokenizeWords(text: string): string[] {
  return text.match(TOKEN) ?? [];
}

/** Beyond this many edits the middle is shown as removed and added whole. */
const MAX_EDITS = 1500;

type Op = 'same' | 'added' | 'removed';

/** Myers' shortest edit script, or null when it needs more than maxEdits edits. */
function shortestEdit(a: string[], b: string[], maxEdits: number): Op[] | null {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  const limit = Math.min(max, maxEdits);
  let found = -1;
  outer: for (let d = 0; d <= limit; d++) {
    // Keep the slice k in [-d-1, d+1] that backtracking step d reads.
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break outer;
      }
    }
  }
  if (found < 0) return null;

  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = found; d >= 0; d--) {
    const slice = trace[d]!;
    const at = (k: number) => slice[k + d + 1]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push('same');
      x--;
      y--;
    }
    if (d > 0) ops.push(x === prevX ? 'added' : 'removed');
    x = prevX;
    y = prevY;
  }
  return ops.reverse();
}

/**
 * Word-level differences from `before` to `after`, as runs of unchanged, removed and added text.
 * Joining the unchanged and removed runs gives `before`; the unchanged and added runs give
 * `after`. Within each changed stretch the removed text comes before the added text.
 */
export function wordDiff(before: string, after: string): WordChange[] {
  const a = tokenizeWords(before);
  const b = tokenizeWords(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const ops = shortestEdit(midA, midB, MAX_EDITS) ?? [
    ...midA.map((): Op => 'removed'),
    ...midB.map((): Op => 'added'),
  ];

  const out: WordChange[] = [];
  let removed = '';
  let added = '';
  const push = (kind: Op, text: string) => {
    if (text.length === 0) return;
    const last = out.at(-1);
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  const flush = () => {
    push('removed', removed);
    push('added', added);
    removed = '';
    added = '';
  };

  push('same', a.slice(0, start).join(''));
  let i = 0;
  let j = 0;
  for (const op of ops) {
    if (op === 'same') {
      flush();
      push('same', midA[i]!);
      i++;
      j++;
    } else if (op === 'removed') removed += midA[i++]!;
    else added += midB[j++]!;
  }
  flush();
  push('same', a.slice(endA).join(''));
  return out;
}
