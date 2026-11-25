/** Change request 043: the Opportunities screens say how much of what a playbook needs a company has. */
import { describe, expect, it } from 'vitest';
import { findBannedTerms } from '@hub/contracts';
import { FIT_LABELS, MATCH_LABELS, needsSentence } from './labels';

describe('opportunity wording', () => {
  it('says how many of the things a playbook needs the company has', () => {
    expect(needsSentence({ total: 4, met: 3, likely: 0 })).toBe(
      'You have 3 of the 4 things it needs.',
    );
    expect(needsSentence({ total: 2, met: 1, likely: 1 })).toBe(
      'You have 1 of the 2 things it needs, and probably 1 more.',
    );
    expect(needsSentence({ total: 1, met: 0, likely: 0 })).toBe(
      'You have 0 of the 1 thing it needs.',
    );
    expect(needsSentence({ total: 0, met: 0, likely: 0 })).toBe('It lists no data it needs.');
  });

  it('uses no banned word', () => {
    const text = [...Object.values(FIT_LABELS), ...Object.values(MATCH_LABELS)].join(' ');
    expect(findBannedTerms(text)).toEqual([]);
  });
});
