/**
 * Repository settings: details, licence, review rule, what others may do, who can see it and
 * the portfolios it is shared with. Only inside the owning organisation.
 */
import { notFound } from 'next/navigation';
import { REPOSITORY_KIND_RULES, TERMS } from '@playbook/contracts';
import { appDatabase, listGroups, listShares, type GroupForOrganisation } from '@playbook/core';
import { DataTable, Panel, Section } from '../../ui';
import { VISIBILITY_DESCRIPTIONS, roleAllows } from './labels';
import { AddShareForm, RemoveShareForm, SettingsForm, VisibilityForm } from './settings-forms';
import { catalogue, repositoryContext } from './server';

function visibilityNote(
  kind: keyof typeof REPOSITORY_KIND_RULES,
  containsPrivateClass: boolean,
): string | null {
  if (REPOSITORY_KIND_RULES[kind].visibilities.length === 1)
    return 'This kind of repository always has the same visibility.';
  if (containsPrivateClass)
    return 'This repository has held company information, so it can never be shared or made public.';
  return null;
}

export async function SettingsScreen({ id }: { id: string }) {
  const { repository, actor, role, outsider } = await repositoryContext(id);
  if (outsider) notFound();
  const db = appDatabase();
  const canEdit = repository.status === 'active' && roleAllows(role, 'repoUpdateSettings');
  const canChangeVisibility =
    repository.status === 'active' && roleAllows(role, 'repoChangeVisibility');
  const canShare = repository.status === 'active' && roleAllows(role, 'repoShare');
  const [shares, groups] = await Promise.all([
    listShares(db, actor, { repositoryId: repository.id }),
    listGroups(db, actor, { organizationId: actor.orgId }).catch(
      () => [] as GroupForOrganisation[],
    ),
  ]);
  const { industries } = await catalogue(actor);
  const industryOptions = industries.industries
    .map((i) => ({ value: i.code, label: i.label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));
  // Portfolios it can be shared with: those the organisation runs or has joined.
  const portfolios = groups.filter((g) => g.owned || g.status === 'active');
  const groupName = (granteeId: string) =>
    groups.find((g) => g.id === granteeId)?.name ?? 'A portfolio you are no longer part of';
  const unshared = portfolios
    .filter((g) => !shares.some((s) => s.granteeKind === 'group' && s.granteeId === g.id))
    .map((g) => ({ value: g.id, label: g.name }));
  const note = visibilityNote(repository.kind, repository.containsPrivateClass);
  const shareRows = shares.map((s) => ({
    ...s,
    name: s.granteeKind === 'group' ? groupName(s.granteeId) : 'An organisation',
  }));

  return (
    <div className="space-y-8">
      <Section title="Details and rules">
        <Panel>
          <SettingsForm
            values={{
              repositoryId: repository.id,
              name: repository.name,
              summary: repository.summary ?? '',
              objective: repository.objective ?? '',
              industryCodes: repository.industryCodes,
              functions: repository.functions,
              useCases: repository.useCases,
              licence: repository.licence,
              reviewRequired: repository.reviewRequired,
              requiredApprovals: repository.reviewPolicy.requiredApprovals,
              acceptsContributions: repository.acceptsContributions,
              allowExportAndAgents: repository.allowExportAndAgents,
              forkable: REPOSITORY_KIND_RULES[repository.kind].forkable,
            }}
            industries={industryOptions}
            canEdit={canEdit}
          />
        </Panel>
      </Section>
      <Section
        title="Who can see it"
        description={`Now: ${VISIBILITY_DESCRIPTIONS[repository.visibility]}`}
      >
        <Panel className="space-y-3">
          {note ? <p className="text-sm text-ink-muted">{note}</p> : null}
          {canChangeVisibility ? (
            <VisibilityForm
              repositoryId={repository.id}
              visibility={repository.visibility}
              allowed={note === null}
            />
          ) : (
            <p className="text-sm text-ink-muted">Only owners and admins can change this.</p>
          )}
        </Panel>
      </Section>
      {REPOSITORY_KIND_RULES[repository.kind].visibilities.includes('shared') ? (
        <Section
          title={`Shared with`}
          description={`While it is shared, these ${TERMS.group.plural.toLowerCase()} see its releases.`}
        >
          <Panel className="space-y-4">
            <DataTable
              caption="Shared with"
              captionHidden
              rows={shareRows}
              rowKey={(s) => `${s.granteeKind}:${s.granteeId}`}
              empty={<p className="text-sm text-ink-muted">Not shared with anyone yet.</p>}
              columns={[
                {
                  key: 'name',
                  header: 'Shared with',
                  cell: (s) => <span data-user-content>{s.name}</span>,
                },
                {
                  key: 'actions',
                  header: <span className="sr-only">Actions</span>,
                  align: 'right',
                  cell: (s) =>
                    canShare ? (
                      <RemoveShareForm
                        repositoryId={repository.id}
                        granteeKind={s.granteeKind}
                        granteeId={s.granteeId}
                        name={s.name}
                      />
                    ) : null,
                },
              ]}
            />
            {canShare && note === null && unshared.length > 0 ? (
              <AddShareForm repositoryId={repository.id} portfolios={unshared} />
            ) : null}
            {canShare && note === null && portfolios.length === 0 ? (
              <p className="text-sm text-ink-muted">
                Your organisation is not part of any {TERMS.group.label.toLowerCase()} yet. Create
                or join one in Settings.
              </p>
            ) : null}
          </Panel>
        </Section>
      ) : null}
    </div>
  );
}
