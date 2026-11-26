/**
 * Ratings and reviews of playbooks (change request 046, C9 Reviews): what a review looks like to
 * the person reading it.
 */

/** The fewest and most stars a review gives. */
export const MIN_RATING = 1;
export const MAX_RATING = 5;
/** The longest review text and reply, in characters. */
export const MAX_REVIEW_TEXT = 5000;
export const MAX_REPLY_TEXT = 2000;
/** The most reviews one list returns. */
export const MAX_LISTED_REVIEWS = 1000;

/** Who wrote a review, as it is shown. Names only when the writer chose to show them. */
export interface ReviewWriter {
  /** "Writer, Company", or "A company in {industry}". */
  label: string;
  named: boolean;
  companyName?: string;
  writerName?: string;
  /** The company's industry code when it wrote the review. */
  industry?: string;
}

/** C9 PlaybookReview. */
export interface PlaybookReview {
  id: string;
  repositoryId: string;
  rating: number;
  text?: string;
  /** The release the company's fork was on when it wrote this. */
  release: { id: string; version: string };
  writer: ReviewWriter;
  /** The publisher's reply. */
  reply?: { text: string; createdAt: string; updatedAt: string };
  /** Only for the company that wrote it and for operators: hidden by an operator, and why. */
  hidden?: { reason: string; at: string };
  /** Written by the reader's own company. */
  mine: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Why a reader may not write a review, when they may not. */
export type WhyNoReview = 'not-a-playbook' | 'own-playbook' | 'no-fork' | 'role';

/** C9 ReviewSummary. */
export interface ReviewSummary {
  repositoryId: string;
  /** Visible reviews: hidden ones are never counted. */
  count: number;
  average?: number;
  byRating: Record<'1' | '2' | '3' | '4' | '5', number>;
  /** The reader's company's own review, hidden or not. */
  mine?: PlaybookReview;
  /** A released playbook that is not itself a fork: the only kind reviewed. */
  reviewable: boolean;
  mayReview: boolean;
  whyNot?: WhyNoReview;
}

/** C9 ReviewRating: a playbook's average and how many reviews it has. */
export interface ReviewRating {
  average: number;
  count: number;
}
