/**
 * Words for ratings and reviews (change request 046). Product text: British English, no banned
 * term.
 */
import type { WhyNoReview } from '@hub/core';

/** The Reviews screen of a playbook. */
export function reviewsPath(repositoryId: string): string {
  return `/repositories/${encodeURIComponent(repositoryId)}/reviews`;
}

/** "1 star", "4 stars". */
export function starsText(stars: number): string {
  return `${stars} ${stars === 1 ? 'star' : 'stars'}`;
}

/** "4.3 out of 5 from 12 reviews", or "No reviews yet". */
export function ratingSentence(rating: { average?: number; count: number }): string {
  if (rating.count === 0 || rating.average === undefined) return 'No reviews yet';
  const average = Number.isInteger(rating.average)
    ? String(rating.average)
    : rating.average.toFixed(1);
  return `${average} out of 5 from ${rating.count} ${rating.count === 1 ? 'review' : 'reviews'}`;
}

/** Why the reader cannot write a review, in a sentence; nothing when it can. */
export const WHY_NOT_TEXT: Record<WhyNoReview, string> = {
  'not-a-playbook':
    'Only released playbooks are reviewed, not forks or repositories with no release.',
  'own-playbook': 'This is your organisation’s own playbook, so you can reply to reviews instead.',
  'no-fork':
    'Only companies that use a playbook review it. Fork it to use it, and you can review it here.',
  role: 'Ask someone in your organisation who can fork playbooks to write your company’s review.',
};

/** The stars a review can give, highest first, for the form. */
export const STAR_CHOICES = [5, 4, 3, 2, 1].map((n) => ({
  value: String(n),
  label: starsText(n),
}));
