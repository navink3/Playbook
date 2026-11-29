/**
 * What the collaboration screens add to the repository frame: the Fork action for readers of a
 * released repository, a line saying where a fork came from, and the Change requests, Updates and
 * Contribute tabs.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { GitFork } from 'lucide-react';
import { TERMS } from '@playbook/contracts';
import type { ForkSourceDetails } from '@playbook/core';
import { Badge, ButtonLink } from '../../ui';
import { roleAllows } from '../repository/labels';
import type { RepositoryTab } from '../repository/repository-tabs';
import { repositoryContext, type RepositoryContext } from '../repository/server';
import { collaborationPaths, releaseName } from './labels';
import { forkSourceOf } from './server';

export interface CollaborationFrame {
  /** Tabs to add before Settings. */
  tabs: RepositoryTab[];
  /** Header actions. */
  actions: ReactNode;
  /** A line under the header, for a fork. */
  notice: ReactNode;
}

/** Whether the person may fork this repository into their own organisation. */
export function canFork(context: RepositoryContext): boolean {
  const { repository, outsider, organisation } = context;
  return (
    outsider &&
    repository.kind === 'knowledge' &&
    repository.status === 'active' &&
    repository.latestRelease !== null &&
    roleAllows(organisation.role, 'repoCreate')
  );
}

/** Where a fork came from and which release it is on, in one line. */
export function ForkNotice({ id, fork }: { id: string; fork: ForkSourceDetails }) {
  const source = fork.repository;
  return (
    <div
      role="note"
      className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-muted"
      aria-label="Where this fork came from"
    >
      <GitFork aria-hidden className="size-4 text-ink-subtle" />
      {source ? (
        <>
          <span>
            {TERMS.fork.label} of{' '}
            <Link
              href={`/repositories/${source.id}`}
              className="font-medium text-accent underline-offset-2 hover:underline"
            >
              <span data-user-content>{source.name}</span>
            </Link>
            {fork.forkedRelease
              ? `, taken from ${releaseName(fork.forkedRelease.version).toLowerCase()}`
              : ''}
            {fork.currentRelease && fork.currentRelease.id !== fork.forkedRelease?.id
              ? `, now on ${releaseName(fork.currentRelease.version).toLowerCase()}`
              : ''}
            .
          </span>
          {fork.updateAvailable && fork.latestRelease ? (
            <Link href={collaborationPaths.updates(id)} className="no-underline">
              <Badge tone="accent">{releaseName(fork.latestRelease.version)} is available</Badge>
            </Link>
          ) : null}
        </>
      ) : (
        <span>
          {TERMS.fork.label} of a repository: the original is no longer available. Your fork keeps
          its current version.
        </span>
      )}
    </div>
  );
}

/** The frame additions for a repository, read once per request. */
export async function collaborationFrame(id: string): Promise<CollaborationFrame> {
  const context = await repositoryContext(id);
  const { repository, outsider } = context;
  const fork = await forkSourceOf(id);
  const tabs: RepositoryTab[] = [];
  if (!outsider || repository.acceptsContributions)
    tabs.push({
      id: 'changes',
      label: TERMS.changeRequest.plural,
      href: collaborationPaths.changes(repository.id),
    });
  if (fork) {
    tabs.push({ id: 'updates', label: 'Updates', href: collaborationPaths.updates(repository.id) });
    tabs.push({
      id: 'contribute',
      label: 'Contribute',
      href: collaborationPaths.contribute(repository.id),
    });
  }
  return {
    tabs,
    actions: canFork(context) ? (
      <ButtonLink href={collaborationPaths.fork(repository.id)} variant="primary">
        <GitFork aria-hidden className="size-4" />
        {TERMS.fork.label}
      </ButtonLink>
    ) : null,
    notice: fork ? <ForkNotice id={repository.id} fork={fork} /> : null,
  };
}
