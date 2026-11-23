/**
 * Retrieval for cited answers (pure): which of the entries the asker may read match a question,
 * best first. Words are compared after folding case and accents, dropping common words and
 * trimming common endings, so "prices", "priced" and "pricing" meet. A word in an entry's title
 * counts three times, in its type's name twice, anywhere in its content once, and a rarer word
 * counts for more than a common one.
 */

/** Words that say nothing about what is asked. */
const STOP_WORDS = new Set(
  `a about above after again all also am an and any are as at be because been before being
  below between both but by can could did do does doing done down during each either else
  every few for from further get gets give had has have having he her here hers him his how
  i if in into is it its itself just let list me more most much must my no nor not now of off
  on once only or other our ours ourselves out over own please per same say says she should
  show so some such tell than that the their theirs them then there these they this those
  through to too under until up upon us use used very was we well were what whats when where
  whether which while who whom whose why will with within without would yes you your yours`
    .split(/\s+/)
    .filter(Boolean),
);

/** Trims common English endings, the same way for questions and entries. */
export function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us'))
    w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1);
  return w;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{40,}$/i;

/** The words of a text, folded and trimmed, common words left out. */
export function termsOf(text: string): string[] {
  const folded = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const out: string[] = [];
  for (const [word] of folded.matchAll(/[\p{L}\p{N}]+/gu)) {
    if (STOP_WORDS.has(word)) continue;
    if (word.length < 2 && !/\d/.test(word)) continue;
    out.push(stem(word));
  }
  return out;
}

/** Every piece of text in a value, leaving out ids and hashes. */
export function textsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    if (!UUID.test(value) && !HASH.test(value)) out.push(value);
  } else if (typeof value === 'number' || typeof value === 'boolean') out.push(String(value));
  else if (Array.isArray(value)) for (const v of value) textsOf(v, out);
  else if (value && typeof value === 'object')
    for (const [key, v] of Object.entries(value as Record<string, unknown>))
      if (key !== 'entryId') textsOf(v, out);
  return out;
}

/** What retrieval needs of an entry. */
export interface Retrievable {
  id: string;
  title: string;
  /** The name of its entry type, such as "Decision rule". */
  typeLabel: string;
  data: Record<string, unknown>;
}

export interface Match<E extends Retrievable> {
  entry: E;
  score: number;
}

const WEIGHTS = { title: 3, type: 2, content: 1 } as const;

/** Whether two terms are the same word: equal, or one begins the other and both are long. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 5 || b.length < 5) return false;
  return a.startsWith(b) || b.startsWith(a);
}

function weightIn(term: string, fields: Record<keyof typeof WEIGHTS, Set<string>>): number {
  let best = 0;
  for (const field of ['title', 'type', 'content'] as const) {
    const set = fields[field];
    const found = set.has(term) || [...set].some((t) => sameWord(t, term));
    if (found) best = Math.max(best, WEIGHTS[field]);
  }
  return best;
}

/**
 * The entries that match a question, best first (ties by title, then id), at most `limit`.
 * An entry matches when at least one word of the question is in it. A question of only common
 * words matches nothing.
 */
export function matchEntries<E extends Retrievable>(
  question: string,
  entries: readonly E[],
  limit: number,
): Match<E>[] {
  const terms = [...new Set(termsOf(question))];
  if (terms.length === 0 || entries.length === 0) return [];
  const indexed = entries.map((entry) => ({
    entry,
    fields: {
      title: new Set(termsOf(entry.title)),
      type: new Set(termsOf(entry.typeLabel)),
      content: new Set(termsOf(textsOf(entry.data).join(' '))),
    },
  }));
  const weights = indexed.map((e) => terms.map((t) => weightIn(t, e.fields)));
  const documentFrequency = terms.map((_, i) => weights.filter((w) => w[i]! > 0).length);
  const rarity = documentFrequency.map((df) => (df === 0 ? 0 : Math.log(1 + entries.length / df)));
  const matches: Match<E>[] = [];
  indexed.forEach(({ entry }, n) => {
    const score = weights[n]!.reduce((sum, w, i) => sum + w * rarity[i]!, 0);
    if (score > 0) matches.push({ entry, score });
  });
  return matches
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.entry.title.localeCompare(b.entry.title, 'en-GB') ||
        a.entry.id.localeCompare(b.entry.id),
    )
    .slice(0, limit);
}
