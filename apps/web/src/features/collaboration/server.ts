/**
 * What the collaboration screens need on the server: the repository (from the repository
 * feature's per-request context) and, for a fork, where it came from. Everything goes through
 * @playbook/core with the request's actor.
 */
import { cache } from 'react';
import { notFound } from 'next/navigation';
import { PlaybookError } from '@playbook/contracts';
import { appDatabase, getForkSource, listReleases, type ForkSourceDetails } from '@playbook/core';
import { repositoryContext, type RepositoryContext } from '../repository/server';

export interface ForkContext extends RepositoryContext {
  fork: ForkSourceDetails;
}

/**
 * Where a fork of the person's organisation came from, once per request (the frame and the page
 * share it). Null for a repository that is not one of the organisation's forks.
 */
export const forkSourceOf = cache(async (id: string): Promise<ForkSourceDetails | null> => {
  const context = await repositoryContext(id);
  if (context.outsider || !context.repository.forkOf) return null;
  try {
    return await getForkSource(appDatabase(), context.actor, {
      repositoryId: context.repository.id,
    });
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
});

/** The fork and its source; anything that is not the person's organisation's fork is not found. */
export async function requireFork(id: string): Promise<ForkContext> {
  const context = await repositoryContext(id);
  const fork = await forkSourceOf(id);
  if (!fork) notFound();
  return { ...context, fork };
}

/** Release numbers of a repository by release id, or an empty map when it cannot be read. */
export async function releaseNumbers(
  context: RepositoryContext,
  repositoryId: string,
): Promise<Map<string, string>> {
  try {
    const releases = await listReleases(appDatabase(), context.actor, { repositoryId });
    return new Map(releases.map((r) => [r.id, r.version]));
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') return new Map();
    throw error;
  }
}
