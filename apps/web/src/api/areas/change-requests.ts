/**
 * Change requests, reviews, comments and contributions (C9) to core/change-requests (WP-15).
 * The review rules (no approving your own change, no AI agent reviewing or accepting, approvals
 * on the latest version) are all decided in core, for people and agents alike.
 */
import type { Actor } from '@hub/contracts';
import {
  acceptChangeRequest,
  closeChangeRequest,
  createChangeRequest,
  createComment,
  createContribution,
  createReview,
  getChangeRequest,
  getChangeRequestChanges,
  getRepository,
  listChangeRequests,
  listComments,
  listReviews,
  previewContribution,
  updateChangeRequest,
  type ChangeRequestDetails,
  type ReviewView,
} from '@hub/core';
import { operations, type ApiContext } from '../types';
import { paged } from '../wire';
import { wireVersion } from './convert';

/** C9 ChangeRequest. The contributor's fork is not named to the source. */
function wireChangeRequest(request: ChangeRequestDetails) {
  const { contributor, reviewPolicy: _reviewPolicy, ...rest } = request;
  return {
    ...rest,
    ...(contributor ? { contributor: { orgId: contributor.orgId, name: contributor.name } } : {}),
  };
}

/**
 * The organisation reviewers act in: the repository's owner, the only organisation whose members
 * may review. Empty when the caller can no longer see the repository.
 */
async function reviewerOrganisation(context: ApiContext): Promise<string> {
  try {
    const repository = await getRepository(
      context.db,
      context.actor,
      { repositoryId: context.path.repositoryId },
      context.options,
    );
    return repository.orgId;
  } catch {
    return '';
  }
}

/** C9 Review: the reviewer as an actor. */
function wireReview(review: ReviewView, orgId: string) {
  const reviewer: Actor = { kind: 'user', id: review.reviewer, orgId };
  return { ...review, reviewer };
}

function request(context: ApiContext) {
  return { repositoryId: context.path.repositoryId, number: context.path.number };
}

export const changeRequestOperations = operations({
  listChangeRequests: {
    handle: async (context) => {
      const { query } = context;
      const page = await listChangeRequests(
        context.db,
        context.actor,
        {
          repositoryId: context.path.repositoryId,
          ...(query.status !== undefined ? { status: query.status } : {}),
          ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
          ...(query.limit !== undefined ? { limit: query.limit } : {}),
        },
        context.options,
      );
      return { ...page, items: page.items.map(wireChangeRequest) };
    },
  },

  createChangeRequest: {
    handle: async ({ db, actor, path, body, options }) =>
      wireChangeRequest(
        await createChangeRequest(db, actor, { ...body, repositoryId: path.repositoryId }, options),
      ),
  },

  getChangeRequest: {
    handle: async (context) =>
      wireChangeRequest(
        await getChangeRequest(context.db, context.actor, request(context), context.options),
      ),
  },

  updateChangeRequest: {
    handle: async (context) =>
      wireChangeRequest(
        await updateChangeRequest(
          context.db,
          context.actor,
          { ...context.body, ...request(context) },
          context.options,
        ),
      ),
  },

  getChangeRequestChanges: {
    handle: (context) =>
      getChangeRequestChanges(context.db, context.actor, request(context), context.options),
  },

  listReviews: {
    handle: async (context) => {
      const reviews = await listReviews(
        context.db,
        context.actor,
        request(context),
        context.options,
      );
      const orgId = await reviewerOrganisation(context);
      return paged(
        reviews.map((r) => wireReview(r, orgId)),
        context.query,
      );
    },
  },

  createReview: {
    handle: async (context) => {
      const review = await createReview(
        context.db,
        context.actor,
        { ...context.body, ...request(context) },
        context.options,
      );
      return wireReview(review, context.actor.orgId);
    },
  },

  listComments: {
    handle: async (context) =>
      paged(
        await listComments(context.db, context.actor, request(context), context.options),
        context.query,
      ),
  },

  createComment: {
    handle: (context) =>
      createComment(
        context.db,
        context.actor,
        { ...context.body, ...request(context) },
        context.options,
      ),
  },

  acceptChangeRequest: {
    handle: async (context) => {
      const accepted = await acceptChangeRequest(
        context.db,
        context.actor,
        { ...context.body, ...request(context) },
        context.options,
      );
      return {
        ...wireVersion(accepted.version as Parameters<typeof wireVersion>[0]),
        changedEntryIds: accepted.changedEntryIds,
      };
    },
  },

  closeChangeRequest: {
    handle: async (context) =>
      wireChangeRequest(
        await closeChangeRequest(context.db, context.actor, request(context), context.options),
      ),
  },

  previewContribution: {
    handle: ({ db, actor, path, body, options }) =>
      previewContribution(db, actor, { ...body, repositoryId: path.repositoryId }, options),
  },

  createContribution: {
    handle: async ({ db, actor, path, body, options }) =>
      wireChangeRequest(
        await createContribution(db, actor, { ...body, repositoryId: path.repositoryId }, options),
      ),
  },
});
