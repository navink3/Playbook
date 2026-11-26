/** Change request 046: the words for ratings and reviews, and the stars a review can give. */
import { describe, expect, it } from 'vitest';
import { findBannedTerms } from '@hub/contracts';
import { ratingText } from '../library/labels';
import { STAR_CHOICES, WHY_NOT_TEXT, ratingSentence, reviewsPath, starsText } from './labels';

describe('review wording', () => {
  it('says how a playbook is rated, in plain words', () => {
    expect(starsText(1)).toBe('1 star');
    expect(starsText(4)).toBe('4 stars');
    expect(ratingSentence({ count: 0 })).toBe('No reviews yet');
    expect(ratingSentence({ average: 4.25, count: 12 })).toBe('4.3 out of 5 from 12 reviews');
    expect(ratingSentence({ average: 5, count: 1 })).toBe('5 out of 5 from 1 review');
    expect(ratingText(undefined)).toBeNull();
    expect(ratingText({ average: 4.5, count: 2 })).toBe('4.5 out of 5 from 2 reviews');
    expect(STAR_CHOICES.map((c) => c.value)).toEqual(['5', '4', '3', '2', '1']);
    expect(reviewsPath('abc')).toBe('/repositories/abc/reviews');
  });

  it('uses no banned word', () => {
    const text = [...Object.values(WHY_NOT_TEXT), ...STAR_CHOICES.map((c) => c.label)].join(' ');
    expect(findBannedTerms(text)).toEqual([]);
  });
});
