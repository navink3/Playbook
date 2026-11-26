/**
 * Words and addresses for the library screens (WP-19): what a search matched, fork counts, and
 * turning the address's query into the search the library service takes, and back.
 */
import type { MatchedPart, SearchLibraryInput } from '@hub/core';

type Params = Record<string, string | string[] | undefined>;

/** The library's filters as they appear in the address. */
export interface LibraryQuery {
  q: string;
  objective: string;
  industry: string;
  function: string;
  creator: string;
  useCase: string;
  /** "Shared with you" instead of everything. */
  shared: boolean;
  /** A list position from a previous page. */
  after: string;
  /** "rating": highest rated first (change request 046); empty: best match. */
  sort: '' | 'rating';
}

export const EMPTY_QUERY: LibraryQuery = {
  q: '',
  objective: '',
  industry: '',
  function: '',
  creator: '',
  useCase: '',
  shared: false,
  after: '',
  sort: '',
};

const TEXT_KEYS = ['q', 'objective', 'industry', 'function', 'creator', 'useCase'] as const;

/** Longest text the library accepts in a filter. */
const MAX_LENGTH = 200;

function text(params: Params, key: string): string {
  const value = params[key];
  return typeof value === 'string' ? value.trim().slice(0, MAX_LENGTH) : '';
}

/** The library query in an address. Anything malformed is left out. */
export function parseLibraryQuery(params: Params): LibraryQuery {
  const query: LibraryQuery = { ...EMPTY_QUERY };
  for (const key of TEXT_KEYS) query[key] = text(params, key);
  query.shared = params.shared === '1';
  const after = text(params, 'after');
  query.after = /^[A-Za-z0-9_-]{1,200}$/.test(after) ? after : '';
  query.sort = params.sort === 'rating' ? 'rating' : '';
  return query;
}

/** The search the library service takes for a query. */
export function toSearchInput(query: LibraryQuery, limit = 20): SearchLibraryInput {
  const input: SearchLibraryInput = { limit };
  for (const key of TEXT_KEYS) if (query[key]) input[key] = query[key];
  if (query.shared) input.sharedWithMe = true;
  if (query.after) input.cursor = query.after;
  if (query.sort) input.sort = query.sort;
  return input;
}

/** The library address for a query, with some parts changed. */
export function libraryHref(query: LibraryQuery, changes: Partial<LibraryQuery> = {}): string {
  const next = { ...query, ...changes };
  const params = new URLSearchParams();
  for (const key of TEXT_KEYS) if (next[key]) params.set(key, next[key]);
  if (next.shared) params.set('shared', '1');
  if (next.after) params.set('after', next.after);
  if (next.sort) params.set('sort', next.sort);
  const search = params.toString();
  return search ? `/library?${search}` : '/library';
}

/** Whether any filter or words are set. */
export function isFiltered(query: LibraryQuery): boolean {
  return TEXT_KEYS.some((key) => query[key] !== '');
}

const MATCHED_WORDS: Record<MatchedPart, string> = {
  name: 'its name',
  summary: 'its summary',
  objective: 'its objective',
  functions: 'its business functions',
  'use-cases': 'its use cases',
  industries: 'its industries',
  contents: 'its released contents',
};

function joinWords(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** "Matches its name and released contents", or empty when nothing is reported. */
export function matchedText(matched: readonly MatchedPart[]): string {
  if (matched.length === 0) return '';
  const words = matched.map((part) => MATCHED_WORDS[part]);
  // "its name and its released contents" reads better as "its name and released contents".
  const tidy = words.map((w, i) => (i === 0 ? w : w.replace(/^its /, '')));
  return `Matches ${joinWords(tidy)}`;
}

/** "1 fork", "3 forks", or empty for none. */
export function forkText(count: number): string {
  if (count <= 0) return '';
  return count === 1 ? '1 fork' : `${count} forks`;
}

/** "1 repository", "12 repositories". */
export function resultCountText(total: number, shared: boolean): string {
  const noun = total === 1 ? 'repository' : 'repositories';
  return shared ? `${total} ${noun} shared with you` : `${total} ${noun}`;
}

/** Joins a list for display: "Finance, Sales and Operations". */
export function listText(values: readonly string[]): string {
  return joinWords(values);
}

/** "4.3 out of 5 from 12 reviews", for a card (change request 046). */
export function ratingText(rating: { average: number; count: number } | undefined): string | null {
  if (!rating || rating.count === 0) return null;
  const average = Number.isInteger(rating.average)
    ? String(rating.average)
    : rating.average.toFixed(1);
  return `${average} out of 5 from ${rating.count} ${rating.count === 1 ? 'review' : 'reviews'}`;
}
