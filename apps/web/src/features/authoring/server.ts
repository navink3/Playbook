/**
 * What the capture screens need on the server: the repository (through the repository frame's
 * context), whether the person may capture into it, and the interview they are looking at.
 * Everything goes through @playbook/core.
 */
import { cache } from 'react';
import { notFound } from 'next/navigation';
import { PlaybookError } from '@playbook/contracts';
import { appDatabase, getCaptureSession, isAuthoringAiConnected } from '@playbook/core';
import { roleAllows } from '../repository/labels';
import {
  orNotFound,
  repositoryContext,
  requireUuid,
  type RepositoryContext,
} from '../repository/server';

/** Where the capture screens of a repository live. */
export const capturePaths = {
  capture: (repositoryId: string) => `/repositories/${encodeURIComponent(repositoryId)}/capture`,
  interview: (repositoryId: string, sessionId: string) =>
    `/repositories/${encodeURIComponent(repositoryId)}/capture?session=${encodeURIComponent(sessionId)}`,
  review: (repositoryId: string, sessionId: string) =>
    `/repositories/${encodeURIComponent(repositoryId)}/capture/${encodeURIComponent(sessionId)}`,
  draft: (repositoryId: string, draftId: string) =>
    `/repositories/${encodeURIComponent(repositoryId)}/drafts/${encodeURIComponent(draftId)}`,
};

/** Whether the person may capture expertise into this repository: an editor of a playbook of their own. */
export function canCapture(context: RepositoryContext): boolean {
  return (
    !context.outsider &&
    context.repository.kind === 'knowledge' &&
    context.repository.status === 'active' &&
    roleAllows(context.role, 'authoringUse')
  );
}

/**
 * The repository, for the capture screens. Interviews are company material: outside the
 * organisation, and for repositories nobody can capture into, these screens do not exist.
 */
export async function captureContext(id: string): Promise<RepositoryContext> {
  const context = await repositoryContext(id);
  if (context.outsider || context.repository.kind !== 'knowledge') notFound();
  return context;
}

/** An interview of the repository, or the not-found screen. */
export async function sessionFor(context: RepositoryContext, sessionId: string) {
  const session = await orNotFound(
    getCaptureSession(appDatabase(), context.actor, { sessionId: requireUuid(sessionId) }),
  );
  if (session.repositoryId !== context.repository.id) notFound();
  return session;
}

/** Whether AI is connected, once per request. Any problem reading it counts as not connected. */
export const aiConnected = cache(async (): Promise<boolean> => {
  try {
    return await isAuthoringAiConnected();
  } catch (error) {
    if (!(error instanceof PlaybookError)) console.error(error);
    return false;
  }
});
