/**
 * Citations for proposed entries (WP-24). The model quotes the words of the source material an
 * item rests on; a quote counts only when it is found in that source's text, and it is then
 * stored as a position (C4 sources-are-pointers), never as text. Documents are offered to the
 * model in pieces no longer than an excerpt, so each piece is one source with its own position.
 */
import type { SourceLocation } from '@hub/contracts';
import { MAX_EXCERPT_LENGTH } from '../provenance/index.js';

/** Shortest quote, in characters other than spaces, that counts as a citation. */
export const MIN_QUOTE_LENGTH = 10;

export interface TextPiece {
  start: number;
  end: number;
}

/**
 * Splits a document's text into pieces of at most `size` characters, breaking at a blank line, a
 * line end or a space where it can. Pieces cover the text without gaps; empty pieces are left out.
 */
export function splitText(text: string, size = MAX_EXCERPT_LENGTH): TextPiece[] {
  const pieces: TextPiece[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const window = text.slice(start, end);
      const floor = Math.floor(size / 2);
      for (const separator of ['\n\n', '\n', ' ']) {
        const at = window.lastIndexOf(separator);
        if (at >= floor) {
          end = start + at + separator.length;
          break;
        }
      }
    }
    if (text.slice(start, end).trim()) pieces.push({ start, end });
    start = end;
  }
  return pieces;
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' };

/** Undoes the escaping source blocks use, in case the model copied it into a quote. */
function unescape(text: string): string {
  return text.replace(/&(amp|lt|gt|quot);/g, (m) => ENTITIES[m] ?? m);
}

const FOLDED: Record<string, string> = {
  '‘': "'",
  '’': "'",
  '‚': "'",
  '‛': "'",
  '“': '"',
  '”': '"',
  '„': '"',
  '–': '-',
  '—': '-',
  '−': '-',
  ' ': ' ',
};

/**
 * The text folded for matching (lower case, one space for any run of white space, plain quotes
 * and dashes), with the position in the original of every folded character.
 */
function fold(text: string): { folded: string; positions: number[] } {
  let folded = '';
  const positions: number[] = [];
  let space = false;
  for (let i = 0; i < text.length; i += 1) {
    const raw = text[i]!;
    const ch = FOLDED[raw] ?? raw;
    if (/\s/.test(ch)) {
      if (!space && folded.length > 0) {
        folded += ' ';
        positions.push(i);
      }
      space = true;
      continue;
    }
    space = false;
    const lower = ch.toLowerCase();
    // Lower-casing can lengthen a character; every part maps back to the same position.
    for (const part of lower) {
      folded += part;
      positions.push(i);
    }
  }
  if (folded.endsWith(' ')) {
    folded = folded.slice(0, -1);
    positions.pop();
  }
  return { folded, positions };
}

/** Strips quotation marks and white space the model may have put around a quote. */
function cleanQuote(quote: string): string {
  return unescape(quote)
    .trim()
    .replace(/^["'‘’“”]+|["'‘’“”]+$/g, '')
    .trim();
}

/**
 * Where a quote appears in a text, as character positions, or null when it does not appear.
 * Matching ignores case, runs of white space, and curly against straight quotes and dashes.
 * Quotes shorter than MIN_QUOTE_LENGTH (unless they are the whole text) never match.
 */
export function locateQuote(text: string, quote: string): Required<TextPiece> | null {
  const wanted = cleanQuote(quote);
  const length = wanted.replace(/\s/g, '').length;
  if (length === 0) return null;
  if (length < MIN_QUOTE_LENGTH && length < text.replace(/\s/g, '').length) return null;
  const exact = text.indexOf(wanted);
  if (exact >= 0) return { start: exact, end: exact + wanted.length };
  const haystack = fold(text);
  const needle = fold(wanted).folded;
  const at = haystack.folded.indexOf(needle);
  if (at < 0 || needle.length === 0) return null;
  const start = haystack.positions[at]!;
  const end = haystack.positions[at + needle.length - 1]! + 1;
  return { start, end };
}

/** A location inside a piece of text that starts at `offset` in the whole. */
export function shiftLocation(found: TextPiece, offset: number): SourceLocation {
  return { start: found.start + offset, end: found.end + offset };
}
