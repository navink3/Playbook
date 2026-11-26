/**
 * Reviews (C9 Reviews, change request 046) to core/reviews: ratings and reviews of playbooks by
 * the companies that use them, the publisher's replies, and operators hiding a review. No MCP
 * tool: an AI agent never writes a review (AGENT_FORBIDDEN).
 */
import {
  deleteMyReview,
  deleteReviewReply,
  getReviewSummary,
  hideReview,
  listPlaybookReviews,
  replyToReview,
  saveMyReview,
  showReview,
} from '@hub/core';
import { operations } from '../types';
import { paged } from '../wire';

const repository = (path: Record<string, unknown>) => ({
  repositoryId: path.repositoryId as string,
});
const review = (path: Record<string, unknown>) => ({
  repositoryId: path.repositoryId as string,
  reviewId: path.reviewId as string,
});

export const reviewOperations = operations({
  getReviewSummary: {
    handle: ({ db, actor, path, options }) =>
      getReviewSummary(db, actor, repository(path), options),
  },

  listPlaybookReviews: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(
        await listPlaybookReviews(
          db,
          actor,
          {
            ...repository(path),
            ...(query.rating !== undefined ? { rating: query.rating as number } : {}),
          },
          options,
        ),
        query,
      ),
  },

  saveMyReview: {
    handle: ({ db, actor, path, body, options }) =>
      saveMyReview(
        db,
        actor,
        {
          ...repository(path),
          rating: body.rating as number,
          showNames: body.showNames as boolean,
          ...(body.text !== undefined ? { text: body.text as string } : {}),
        },
        options,
      ),
  },

  deleteMyReview: {
    handle: async ({ db, actor, path, options }) => {
      await deleteMyReview(db, actor, repository(path), options);
    },
  },

  replyToReview: {
    handle: ({ db, actor, path, body, options }) =>
      replyToReview(db, actor, { ...review(path), text: body.text as string }, options),
  },

  deleteReviewReply: {
    handle: async ({ db, actor, path, options }) => {
      await deleteReviewReply(db, actor, review(path), options);
    },
  },

  hideReview: {
    handle: ({ db, actor, path, body, options }) =>
      hideReview(db, actor, { ...review(path), reason: body.reason as string }, options),
  },

  showReview: {
    handle: ({ db, actor, path, options }) => showReview(db, actor, review(path), options),
  },
});
