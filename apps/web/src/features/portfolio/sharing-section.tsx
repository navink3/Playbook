/**
 * The member's sharing choices: a small section on /settings/portfolios where an organisation
 * chooses which metric values from its Company Brain to share with the owner of each portfolio it
 * belongs to, and stops sharing them. A server component; every read goes through @playbook/core.
 */
import {
  appDatabase,
  listGroups,
  listMetricChoices,
  listSharedMetrics,
  listUnits,
  type MetricChoice,
} from '@playbook/core';
import type { UnitsRegistry } from '@playbook/contracts';
import {
  ButtonLink,
  DataTable,
  EmptyState,
  Panel,
  Section,
  formatDate,
  formatQuantity,
} from '../../ui';
import { requireOrganisation } from '../identity/server';
import { RevokeMetricForm, ShareMetricForm, type MetricOption } from './forms';
import { SHARING_EXPLANATION, portfolioAllows } from './labels';

function option(units: UnitsRegistry, choice: MetricChoice): MetricOption {
  return {
    brainEntryId: choice.brainEntryId,
    name: choice.name,
    description: `${formatQuantity(units, choice.value)} as of ${formatDate(choice.asOf)}`,
  };
}

/** Which metrics the organisation shares with each portfolio it belongs to. */
export async function MetricSharingSection() {
  const { actor, organisation } = await requireOrganisation('/settings/portfolios');
  const db = appDatabase();
  // Portfolios it belongs to, and any it left while still sharing something with them.
  const candidates = (await listGroups(db, actor, { organizationId: actor.orgId })).filter(
    (g) => !g.owned && (g.status === 'active' || g.status === 'left'),
  );
  const listed = await Promise.all(
    candidates.map((g) => listSharedMetrics(db, actor, { groupId: g.id })),
  );
  const panels = candidates
    .map((group, i) => ({ group, metrics: listed[i]! }))
    .filter((p) => p.group.status === 'active' || p.metrics.length > 0);
  if (panels.length === 0) return null;
  const canShare = portfolioAllows(organisation.role, 'share');
  const [units, choices] = await Promise.all([
    listUnits(db, actor),
    canShare ? listMetricChoices(db, actor, {}) : Promise.resolve([]),
  ]);
  const options = choices.map((c) => option(units, c));
  return (
    <div className="mt-8">
      <Section title="Metrics you share" description={SHARING_EXPLANATION}>
        <div className="space-y-3">
          {panels.map(({ group, metrics }) => (
            <Panel key={group.id} className="space-y-3">
              <h3 className="text-base font-semibold text-ink">
                With <span data-user-content>{group.name}</span>
                <span className="font-normal text-ink-muted">
                  {' '}
                  run by <span data-user-content>{group.ownerName}</span>
                </span>
              </h3>
              <DataTable
                caption={`Metrics shared with ${group.name}`}
                captionHidden
                rowKey={(m) => m.id}
                rows={metrics}
                empty={<p className="text-sm text-ink-muted">Nothing shared yet.</p>}
                columns={[
                  {
                    key: 'metric',
                    header: 'Name the owner sees',
                    cell: (m) => <span data-user-content>{m.label}</span>,
                  },
                  {
                    key: 'value',
                    header: 'Value shared',
                    cell: (m) =>
                      m.values[0]
                        ? `${formatQuantity(units, m.values[0].value)} as of ${formatDate(m.values[0].asOf)}`
                        : 'No value yet',
                  },
                  {
                    key: 'actions',
                    header: <span className="sr-only">Actions</span>,
                    align: 'right',
                    cell: (m) =>
                      canShare ? (
                        <RevokeMetricForm
                          groupId={group.id}
                          sharedMetricId={m.id}
                          label={m.label}
                        />
                      ) : null,
                  },
                ]}
              />
              {group.status === 'left' ? (
                <p className="text-sm text-ink-muted">
                  Your organisation has left this portfolio. Stop sharing anything still shared with
                  it.
                </p>
              ) : canShare ? (
                options.length > 0 ? (
                  <details className="rounded-md border border-line p-3">
                    <summary className="cursor-pointer text-base font-medium text-ink">
                      Share a metric
                    </summary>
                    <div className="pt-3">
                      <ShareMetricForm
                        groupId={group.id}
                        groupName={group.name}
                        options={options}
                      />
                    </div>
                  </details>
                ) : (
                  <EmptyState
                    title="No metric values to share yet"
                    explanation="Add metric values to your Company Brain, then choose which to share."
                    action={<ButtonLink href="/company">Open the Company Brain</ButtonLink>}
                  />
                )
              ) : (
                <p className="text-sm text-ink-muted">
                  Owners and admins choose which metrics to share.
                </p>
              )}
            </Panel>
          ))}
        </div>
      </Section>
    </div>
  );
}
