/**
 * Capturing expertise with AI help (C9 Authoring) to core/authoring (WP-24, change request 022 A).
 * Interviews and their material stay in their organisation: outside it every operation is
 * NOT_FOUND and the list is empty. Organising the material asks a model through the AI gateway;
 * without one it is AI_NOT_CONNECTED, and writeProposalItem is the manual path.
 */
import {
  acceptCitedItems,
  addCaptureMaterial,
  answerCaptureQuestion,
  createCaptureSession,
  createDraftFromProposal,
  decideProposalItem,
  extractProposals,
  getCaptureSession,
  getProposal,
  listCaptureSessions,
  listProposals,
  writeProposalItem,
} from '@hub/core';
import { operations } from '../types';
import { paged } from '../wire';
import { wireDraft } from './convert';

export const authoringOperations = operations({
  listCaptureSessions: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(
        await listCaptureSessions(db, actor, { repositoryId: path.repositoryId }, options),
        query,
      ),
  },

  createCaptureSession: {
    handle: ({ db, actor, path, options }) =>
      createCaptureSession(db, actor, { repositoryId: path.repositoryId }, options),
  },

  getCaptureSession: {
    handle: ({ db, actor, path, options }) =>
      getCaptureSession(db, actor, { sessionId: path.sessionId }, options),
  },

  answerCaptureQuestion: {
    handle: ({ db, actor, path, body, options }) =>
      answerCaptureQuestion(db, actor, { ...body, sessionId: path.sessionId }, options),
  },

  addCaptureMaterial: {
    handle: ({ db, actor, path, body, options }) =>
      addCaptureMaterial(db, actor, { ...body, sessionId: path.sessionId }, options),
  },

  extractProposals: {
    handle: ({ db, actor, path, options }) =>
      extractProposals(db, actor, { sessionId: path.sessionId }, options),
  },

  listProposals: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(await listProposals(db, actor, { sessionId: path.sessionId }, options), query),
  },

  getProposal: {
    handle: ({ db, actor, path, options }) =>
      getProposal(db, actor, { sessionId: path.sessionId, proposalId: path.proposalId }, options),
  },

  decideProposalItem: {
    handle: ({ db, actor, path, body, options }) =>
      decideProposalItem(
        db,
        actor,
        {
          ...body,
          sessionId: path.sessionId,
          proposalId: path.proposalId,
          itemId: path.itemId,
        },
        options,
      ),
  },

  acceptCitedItems: {
    handle: ({ db, actor, path, options }) =>
      acceptCitedItems(
        db,
        actor,
        { sessionId: path.sessionId, proposalId: path.proposalId },
        options,
      ),
  },

  writeProposalItem: {
    handle: ({ db, actor, path, body, options }) =>
      writeProposalItem(db, actor, { ...body, sessionId: path.sessionId }, options),
  },

  createDraftFromProposal: {
    handle: async ({ db, actor, path, options }) =>
      wireDraft(
        await createDraftFromProposal(
          db,
          actor,
          { sessionId: path.sessionId, proposalId: path.proposalId },
          options,
        ),
      ),
  },
});
