/**
 * Publish a release: a numbered version of the repository's current content, with notes, that
 * people outside the organisation can then read and fork. Releases never change.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { REPOSITORY_KIND_RULES, TERMS } from '@playbook/contracts';
import { appDatabase, compareRepositoryVersions, listEntries } from '@playbook/core';
import { EmptyState, Panel, Section } from '../../ui';
import { roleAllows, suggestReleaseNumber } from './labels';
import { ReleaseForm } from './release-form';
import { repositoryHref } from './screens';
import { repositoryContext } from './server';

export async function NewReleaseScreen({ id }: { id: string }) {
  const { repository, actor, role, outsider } = await repositoryContext(id);
  if (outsider || !REPOSITORY_KIND_RULES[repository.kind].releases) notFound();
  const db = appDatabase();
  const base = repositoryHref(repository.id);
  const latest = repository.latestRelease?.version ?? null;
  const listing = await listEntries(db, actor, { repositoryId: repository.id });

  let body;
  if (!roleAllows(role, 'releaseCreate') || repository.status !== 'active')
    body = (
      <EmptyState
        title="You cannot publish releases"
        explanation={
          repository.status === 'active'
            ? 'Owners, admins and approvers publish releases. Ask one of them when the repository is ready.'
            : 'This repository is archived.'
        }
      />
    );
  else if (listing.release)
    body = (
      <EmptyState
        title="Everything is already released"
        explanation={`The repository's current content is ${TERMS.release.label.toLowerCase()} ${listing.release.version}. Publish a draft with changes, then come back.`}
        action={<Link href={base}>Back to the repository</Link>}
      />
    );
  else if (listing.entries.length === 0)
    body = (
      <EmptyState
        title="Nothing to release yet"
        explanation="Write some entries in a draft and publish it to the repository first."
        action={<Link href={base}>Back to the repository</Link>}
      />
    );
  else {
    const summary = latest
      ? (
          await compareRepositoryVersions(db, actor, {
            repositoryId: repository.id,
            from: latest,
            to: listing.versionId,
          })
        ).summary
      : [
          `${listing.entries.length} ${listing.entries.length === 1 ? 'entry' : 'entries'}, as the repository holds them now.`,
        ];
    body = (
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Panel>
          <ReleaseForm
            repositoryId={repository.id}
            versionId={listing.versionId}
            suggested={suggestReleaseNumber(latest)}
            latest={latest}
          />
        </Panel>
        <Section title={latest ? `Changes since ${latest}` : 'What it contains'}>
          {summary.length === 0 ? (
            <p className="text-sm text-ink-muted">No changes since the last release.</p>
          ) : (
            <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-muted" data-user-content>
              {summary.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    );
  }

  return (
    <Section title="Publish a release" description={TERMS.release.explanation}>
      {body}
    </Section>
  );
}
