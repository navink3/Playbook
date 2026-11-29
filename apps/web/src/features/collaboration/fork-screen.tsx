/**
 * The fork screen: a company takes its own private copy of a released repository. It chooses the
 * release, names its fork and accepts the licence; the fork then records its source and release.
 */
import { TERMS } from '@playbook/contracts';
import { appDatabase, listReleases } from '@playbook/core';
import { EmptyState, Panel, Section, formatDate } from '../../ui';
import { LICENCE_OPTIONS, licenceLabel, roleAllows } from '../repository/labels';
import { orNotFound, repositoryContext } from '../repository/server';
import { ForkForm } from './fork-form';
import { releaseName } from './labels';

export async function ForkScreen({ id }: { id: string }) {
  const context = await repositoryContext(id);
  const { repository, actor, organisation } = context;
  const releases =
    repository.kind === 'knowledge'
      ? await orNotFound(listReleases(appDatabase(), actor, { repositoryId: repository.id }))
      : [];
  const licence = {
    label: licenceLabel(repository.licence),
    description: LICENCE_OPTIONS.find((l) => l.value === repository.licence)?.description ?? '',
  };

  let body;
  if (repository.kind !== 'knowledge')
    body = (
      <EmptyState
        title="This repository cannot be forked"
        explanation={
          repository.kind === 'industry'
            ? `${TERMS.industryPack.label} is used by reference, so it is never copied.`
            : `A ${TERMS.brain.label} is never copied.`
        }
      />
    );
  else if (releases.length === 0)
    body = (
      <EmptyState
        title="Nothing has been released yet"
        explanation="A fork is always taken from a release. You can fork this repository once its author publishes one."
      />
    );
  else if (!roleAllows(organisation.role, 'repoCreate'))
    body = (
      <p className="text-base text-ink-muted">
        Forking creates a repository in {organisation.name}. Ask an editor, approver, admin or owner
        there to fork it.
      </p>
    );
  else
    body = (
      <Panel>
        <ForkForm
          repositoryId={repository.id}
          releases={releases.map((r) => ({
            id: r.id,
            label: `${releaseName(r.version)}, published ${formatDate(r.createdAt)}`,
          }))}
          defaultName={repository.name}
          licence={licence}
          organisation={organisation.name}
        />
      </Panel>
    );

  return (
    <div className="max-w-3xl space-y-6">
      <Section
        title={`${TERMS.fork.label} into ${organisation.name}`}
        description={TERMS.fork.explanation}
      >
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-muted">
          <li>Your fork is private to {organisation.name}. The author never sees what is in it.</li>
          <li>
            It holds the release you choose, not the author&rsquo;s earlier versions. Its history
            starts there.
          </li>
          <li>
            When the author publishes a new release, you see every change it brings and choose what
            to take. Nothing changes in your fork until you do.
          </li>
        </ul>
        {body}
      </Section>
    </div>
  );
}
