/**
 * Shared metrics (C9 listSharedMetrics, shareMetric, revokeSharedMetric). A member organisation
 * chooses metric values from its own Company Brain to share with a portfolio's owner. The value
 * is copied into shared_metric_values at the moment of sharing (C8: copied, not read live), so
 * the owner never reads the member's Company Brain. Revoking hides the metric and its copied
 * values from the owner at once: row-level security shows the owner a shared metric only while
 * it is not revoked. Every share and revocation is audited.
 */
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { validationError, type Entry, type QuantityValue } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { accessError, can } from '../access/index.js';
import type { AccessResource } from '../access/index.js';
import { entriesOf, loadBrain, readBrainMain } from '../brain/load.js';
import { defineService } from '../service/index.js';
import { organisationResource, personOf } from '../repositories/load.js';
import type { OrganisationResource } from '../repositories/load.js';
import { activeMembers, loadPortfolio, organisationNames, type PortfolioResource } from './load.js';
import type { MetricChoice, SharedMetric, SharedMetricValue } from './model.js';

/** The Company Brain type whose entries can be shared: a measured value at a date. */
export const SHAREABLE_METRIC_TYPE = 'hub.company.metric';

const UUID = { type: 'string', format: 'uuid' } as const;

type MetricRow = typeof schema.sharedMetrics.$inferSelect;

function isQuantity(value: unknown): value is QuantityValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as QuantityValue).value === 'number' &&
    typeof (value as QuantityValue).unit === 'string'
  );
}

/** A metric value entry as a choice, or null when it is not one that can be shared. */
function choiceOf(entry: Entry): MetricChoice | null {
  if (entry.typeId !== SHAREABLE_METRIC_TYPE) return null;
  const { name, value, asOf } = entry.data as { name?: unknown; value?: unknown; asOf?: unknown };
  if (typeof name !== 'string' || !isQuantity(value) || typeof asOf !== 'string') return null;
  return { brainEntryId: entry.id, name, value: { value: value.value, unit: value.unit }, asOf };
}

/** The metric values in the actor's own Company Brain main version, by name. */
async function metricChoices(
  tx: Transaction,
  actor: Parameters<typeof loadBrain>[1],
): Promise<MetricChoice[]> {
  const brain = await loadBrain(tx, actor);
  if (!brain) return [];
  const { state } = await readBrainMain(tx, brain.id);
  return entriesOf(state)
    .map(choiceOf)
    .filter((c): c is MetricChoice => c !== null)
    .sort((a, b) => a.name.localeCompare(b.name, 'en-GB') || a.asOf.localeCompare(b.asOf));
}

async function valuesOf(
  tx: Transaction,
  metricIds: readonly string[],
): Promise<Map<string, SharedMetricValue[]>> {
  const out = new Map<string, SharedMetricValue[]>();
  if (metricIds.length === 0) return out;
  const v = schema.sharedMetricValues;
  const rows = await tx
    .select({ id: v.sharedMetricId, asOf: v.asOf, value: v.value })
    .from(v)
    .where(inArray(v.sharedMetricId, [...metricIds]))
    .orderBy(desc(v.asOf));
  for (const row of rows) {
    if (!isQuantity(row.value)) continue;
    const list = out.get(row.id) ?? [];
    list.push({ asOf: row.asOf, value: { value: row.value.value, unit: row.value.unit } });
    out.set(row.id, list);
  }
  return out;
}

async function toSharedMetrics(
  tx: Transaction,
  rows: readonly MetricRow[],
  options: { withEntry: boolean },
): Promise<SharedMetric[]> {
  const values = await valuesOf(
    tx,
    rows.map((r) => r.id),
  );
  const names = await organisationNames(
    tx,
    rows.map((r) => r.orgId),
  );
  return rows.map((row) => ({
    id: row.id,
    groupId: row.groupId,
    orgId: row.orgId,
    orgName: names.get(row.orgId) ?? '',
    label: row.label,
    ...(options.withEntry ? { brainEntryId: row.brainEntryId } : {}),
    values: values.get(row.id) ?? [],
    sharedBy: row.sharedBy,
    sharedAt: new Date(row.sharedAt).toISOString(),
  }));
}

// ------------------------------------------------------------ choosing

/**
 * The metric values in the organisation's own Company Brain that it could share (metrics.share:
 * owners and admins). Read from its main version, by name.
 */
export const listMetricChoices = defineService<
  { orgId?: string },
  OrganisationResource,
  MetricChoice[]
>({
  action: 'metrics.share',
  resourceKind: 'organisation',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: { orgId: UUID },
  },
  load: async (_tx, input, actor) => organisationResource(actor, input.orgId),
  act: ({ tx, actor }) => metricChoices(tx, actor),
  auditDetails: (output) => ({ choices: output.length }),
});

// ------------------------------------------------------------ sharing

export interface ShareMetricInput {
  groupId: string;
  brainEntryId: string;
  label: string;
}

/**
 * Shares a metric value from the organisation's Company Brain with a portfolio's owner
 * (metrics.share). Its current value is copied; sharing a metric already shared copies its
 * current value again and keeps the label given. Only an active member can share.
 */
export const shareMetric = defineService<ShareMetricInput, PortfolioResource, SharedMetric>({
  action: 'metrics.share',
  input: {
    type: 'object',
    required: ['groupId', 'brainEntryId', 'label'],
    additionalProperties: false,
    properties: {
      groupId: UUID,
      brainEntryId: UUID,
      label: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' },
    },
  },
  load: (tx, input, actor) => loadPortfolio(tx, input.groupId, actor.orgId),
  act: async ({ tx, actor, input, resource }) => {
    if (resource.status !== 'active')
      throw validationError([
        {
          field: '/groupId',
          code: 'invalid',
          message: 'Your organisation can share metrics once it has joined this portfolio.',
        },
      ]);
    const choice = (await metricChoices(tx, actor)).find(
      (c) => c.brainEntryId === input.brainEntryId,
    );
    if (!choice)
      throw validationError([
        {
          field: '/brainEntryId',
          code: 'invalid',
          message: 'Choose a metric value from your Company Brain.',
        },
      ]);
    const m = schema.sharedMetrics;
    const label = input.label.trim();
    const [existing] = await tx
      .select()
      .from(m)
      .where(
        and(
          eq(m.groupId, resource.id),
          eq(m.orgId, actor.orgId),
          eq(m.brainEntryId, choice.brainEntryId),
          isNull(m.revokedAt),
        ),
      )
      .limit(1);
    let row: MetricRow;
    if (existing) {
      [row] = (await tx.update(m).set({ label }).where(eq(m.id, existing.id)).returning()) as [
        MetricRow,
      ];
    } else {
      [row] = (await tx
        .insert(m)
        .values({
          groupId: resource.id,
          orgId: actor.orgId,
          ownerOrgId: resource.ownerOrgId,
          brainEntryId: choice.brainEntryId,
          label,
          sharedBy: personOf(actor),
        })
        .returning()) as [MetricRow];
    }
    const v = schema.sharedMetricValues;
    await tx
      .insert(v)
      .values({
        sharedMetricId: row.id,
        orgId: actor.orgId,
        ownerOrgId: resource.ownerOrgId,
        asOf: choice.asOf,
        value: choice.value,
      })
      .onConflictDoUpdate({ target: [v.sharedMetricId, v.asOf], set: { value: choice.value } });
    const [shared] = await toSharedMetrics(tx, [row], { withEntry: true });
    return shared!;
  },
  auditDetails: (output) => ({
    groupId: output.groupId,
    sharedMetricId: output.id,
    brainEntryId: output.brainEntryId,
  }),
});

interface SharedMetricResource extends AccessResource {
  kind: 'shared-metric';
  orgId: string;
  row: MetricRow;
}

/**
 * Stops sharing a metric (metrics.share). The portfolio owner can no longer read the metric or
 * any value copied for it, from the moment this returns. Stopping one already stopped changes
 * nothing.
 */
export const revokeSharedMetric = defineService<
  { groupId: string; sharedMetricId: string },
  SharedMetricResource,
  { revoked: true; revokedAt: string }
>({
  action: 'metrics.share',
  input: {
    type: 'object',
    required: ['groupId', 'sharedMetricId'],
    additionalProperties: false,
    properties: { groupId: UUID, sharedMetricId: UUID },
  },
  load: async (tx, input, actor) => {
    const m = schema.sharedMetrics;
    const [row] = await tx
      .select()
      .from(m)
      .where(
        and(
          eq(m.id, input.sharedMetricId),
          eq(m.groupId, input.groupId),
          // Only the sharing organisation's own rows: the owner reads them but never revokes.
          eq(m.orgId, actor.orgId),
        ),
      )
      .limit(1);
    return row ? { kind: 'shared-metric', id: row.id, orgId: row.orgId, row } : null;
  },
  act: async ({ tx, resource }) => {
    if (resource.row.revokedAt)
      return { revoked: true, revokedAt: new Date(resource.row.revokedAt).toISOString() };
    const revokedAt = new Date().toISOString();
    const m = schema.sharedMetrics;
    await tx.update(m).set({ revokedAt }).where(eq(m.id, resource.id));
    return { revoked: true, revokedAt };
  },
  auditDetails: (_output, { resource }) => ({
    groupId: resource.row.groupId,
    sharedMetricId: resource.id,
  }),
});

// ------------------------------------------------------------ reading

/**
 * The metrics shared in a portfolio (C9 listSharedMetrics), each with its copied values, newest
 * first. For the owner organisation (portfolio.view-adoption): what its active members chose to
 * share and have not revoked. For a member organisation (group.view): its own shares, not
 * revoked, with the Company Brain entry each is copied from.
 */
export const listSharedMetrics = defineService<
  { groupId: string },
  PortfolioResource,
  SharedMetric[]
>({
  action: 'group.view',
  input: {
    type: 'object',
    required: ['groupId'],
    additionalProperties: false,
    properties: { groupId: UUID },
  },
  load: (tx, input, actor) => loadPortfolio(tx, input.groupId, actor.orgId, { allowOwner: true }),
  act: async ({ tx, actor, resource }) => {
    const m = schema.sharedMetrics;
    if (resource.owned) {
      const decision = await can(tx, actor, 'portfolio.view-adoption', resource);
      if (!decision.allowed) throw accessError(decision);
      const members = (await activeMembers(tx, resource.id)).map((x) => x.orgId);
      if (members.length === 0) return [];
      const rows = await tx
        .select()
        .from(m)
        .where(
          and(
            eq(m.groupId, resource.id),
            eq(m.ownerOrgId, actor.orgId),
            inArray(m.orgId, members),
            isNull(m.revokedAt),
          ),
        );
      const shared = await toSharedMetrics(tx, rows, { withEntry: false });
      return shared.sort(
        (a, b) =>
          a.orgName.localeCompare(b.orgName, 'en-GB') ||
          a.label.localeCompare(b.label, 'en-GB') ||
          a.id.localeCompare(b.id),
      );
    }
    const rows = await tx
      .select()
      .from(m)
      .where(and(eq(m.groupId, resource.id), eq(m.orgId, actor.orgId), isNull(m.revokedAt)));
    const shared = await toSharedMetrics(tx, rows, { withEntry: true });
    return shared.sort(
      (a, b) => a.label.localeCompare(b.label, 'en-GB') || a.id.localeCompare(b.id),
    );
  },
  auditDetails: (output, { resource }) => ({ groupId: resource.id, metrics: output.length }),
});
