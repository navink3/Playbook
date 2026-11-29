/**
 * Reading automations as the actor: their rows, the workflow as it stands in the repository's
 * main version, who authored it, and the view services return.
 */
import { and, desc, eq } from 'drizzle-orm';
import { PlaybookError, type Actor, type AutomationSpec, type Entry } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { entryHistory, readEntryAt, readRef } from '@playbook/vcs';
import type { AccessResource } from '../access/index.js';
import { isSpecShaped, organisationPauseOf, specHash, type RunView } from '../runs/index.js';
import { readStepRows, runViewOf } from '../runs/rows.js';
import type { AutomationView, RunSummary } from './model.js';

export type AutomationRow = typeof schema.automations.$inferSelect;
type RunRow = typeof schema.automationRuns.$inferSelect;

/** An automation as the resource its life-cycle actions are decided on. */
export interface LifecycleResource extends AccessResource {
  kind: 'automation';
  orgId: string;
  row: AutomationRow;
}

/** The automations row as the actor sees it, locked for the rest of the transaction when asked. */
export async function readAutomationRow(
  tx: Transaction,
  automationId: string,
  options: { forUpdate?: boolean } = {},
): Promise<AutomationRow | null> {
  const query = tx
    .select()
    .from(schema.automations)
    .where(eq(schema.automations.id, automationId))
    .limit(1);
  const rows = options.forUpdate ? await query.for('update') : await query;
  return rows[0] ?? null;
}

/**
 * Everyone who authored a version of the automation's entry: each version's author and, for an
 * agent, the person it acted for. Used by the N cell of automation.approve (never the person who
 * built it).
 */
export async function authorsOf(tx: Transaction, row: AutomationRow): Promise<string[]> {
  const ids = new Set<string>([row.createdById]);
  let versions: Awaited<ReturnType<typeof entryHistory>> = [];
  try {
    versions = await entryHistory(tx, row.repositoryId, { ref: 'main' }, row.entryId);
  } catch (error) {
    if (!(error instanceof PlaybookError && error.code === 'NOT_FOUND')) throw error;
  }
  for (const v of versions) {
    ids.add(v.commit.author.id);
    if (v.commit.author.onBehalfOf) ids.add(v.commit.author.onBehalfOf);
  }
  return [...ids];
}

/** Loads an automation as an access resource; with `authors`, everyone who authored it. */
export async function loadAutomation(
  tx: Transaction,
  automationId: string,
  options: { forUpdate?: boolean; authors?: boolean } = {},
): Promise<LifecycleResource | null> {
  const row = await readAutomationRow(tx, automationId, options);
  if (!row) return null;
  return {
    kind: 'automation',
    id: row.id,
    orgId: row.orgId,
    createdBy: row.createdById,
    ...(options.authors ? { authors: await authorsOf(tx, row) } : {}),
    row,
  };
}

/** The workflow as it stands: the automation's entry in its repository's main version. */
export interface CurrentSpec {
  /** The main version. */
  commitId: string;
  entry: Entry | null;
  spec: AutomationSpec | null;
  hash: string | null;
}

export async function currentSpecOf(tx: Transaction, row: AutomationRow): Promise<CurrentSpec> {
  const main = await readRef(tx, row.repositoryId, 'main');
  let entry: Entry | null = null;
  try {
    entry = await readEntryAt(tx, row.repositoryId, main.commitId, row.entryId);
  } catch (error) {
    if (!(error instanceof PlaybookError && error.code === 'NOT_FOUND')) throw error;
  }
  const spec = entry && isSpecShaped(entry.data.spec) ? entry.data.spec : null;
  return { commitId: main.commitId, entry, spec, hash: spec ? specHash(spec) : null };
}

/** The workflow as it stands, or AUTOMATION_INVALID when the entry holds none. */
export function requireSpec(current: CurrentSpec): {
  spec: AutomationSpec;
  hash: string;
  entry: Entry;
} {
  if (!current.spec || !current.hash || !current.entry)
    throw new PlaybookError('AUTOMATION_INVALID', {
      message: 'This automation has no workflow in its repository. It may have been removed.',
    });
  return { spec: current.spec, hash: current.hash, entry: current.entry };
}

export async function readRunRow(tx: Transaction, runId: string): Promise<RunRow | null> {
  const [row] = await tx
    .select()
    .from(schema.automationRuns)
    .where(eq(schema.automationRuns.id, runId))
    .limit(1);
  return row ?? null;
}

/**
 * Records that a draft automation is tested (draft, then a test run, then ready for approval) once
 * its latest test run has succeeded on the workflow as it stands. Runs finish in the worker, so
 * this is settled whenever a life-cycle service next reads the automation.
 */
export async function settleTested(
  tx: Transaction,
  row: AutomationRow,
  current: CurrentSpec,
): Promise<AutomationRow> {
  if (row.state !== 'draft' || !row.lastTestRunId || !current.hash) return row;
  const run = await readRunRow(tx, row.lastTestRunId);
  if (!run || run.mode !== 'test' || run.status !== 'succeeded' || run.specHash !== current.hash)
    return row;
  // Only while it is still the draft waiting on that test run: the row was read without a lock,
  // so an approval (or an edit) may have committed since, and must never be overwritten.
  const [updated] = await tx
    .update(schema.automations)
    .set({ state: 'tested', invalidatedReason: null, updatedAt: new Date().toISOString() })
    .where(
      and(
        eq(schema.automations.id, row.id),
        eq(schema.automations.state, 'draft'),
        eq(schema.automations.lastTestRunId, run.id),
      ),
    )
    .returning();
  return updated ?? (await readAutomationRow(tx, row.id)) ?? row;
}

function iso(value: string | Date | null | undefined): string | undefined {
  return value === null || value === undefined ? undefined : new Date(value).toISOString();
}

function summaryOf(run: RunRow): RunSummary {
  const endedAt = iso(run.endedAt);
  return {
    id: run.id,
    mode: run.mode,
    status: run.status,
    specHash: run.specHash,
    queuedAt: iso(run.queuedAt)!,
    ...(endedAt ? { endedAt } : {}),
  };
}

async function latestRun(tx: Transaction, automationId: string): Promise<RunView | undefined> {
  const r = schema.automationRuns;
  const [row] = await tx
    .select()
    .from(r)
    .where(eq(r.automationId, automationId))
    .orderBy(desc(r.queuedAt), desc(r.id))
    .limit(1);
  return row ? runViewOf(row, '', await readStepRows(tx, row.id)) : undefined;
}

/** The view of an automation as it stands. */
export async function automationViewOf(
  tx: Transaction,
  row: AutomationRow,
  current: CurrentSpec,
): Promise<AutomationView> {
  const data = (current.entry?.data ?? {}) as {
    description?: unknown;
    recipe?: { entryId?: unknown };
  };
  const testRun = row.lastTestRunId ? await readRunRow(tx, row.lastTestRunId) : null;
  const lastRun = await latestRun(tx, row.id);
  const createdBy: Actor = { kind: row.createdByKind, id: row.createdById, orgId: row.orgId };
  const approvedAt = iso(row.approvedAt);
  const activatedAt = iso(row.activatedAt);
  const organisationPaused = (await organisationPauseOf(tx, row.orgId)).paused;
  const pausedReason =
    row.state === 'paused' && row.pausedReason
      ? row.pausedReason
      : row.state === 'active' && organisationPaused
        ? ('organisation-paused' as const)
        : undefined;
  return {
    id: row.id,
    name: row.name,
    state: row.state,
    ...(row.invalidatedReason
      ? { invalidatedReason: row.invalidatedReason as AutomationView['invalidatedReason'] }
      : {}),
    ...(pausedReason ? { pausedReason } : {}),
    organisationPaused,
    repositoryId: row.repositoryId,
    entryId: row.entryId,
    ...(typeof data.description === 'string' ? { description: data.description } : {}),
    ...(typeof data.recipe?.entryId === 'string' ? { recipeEntryId: data.recipe.entryId } : {}),
    ...(current.spec ? { spec: current.spec } : {}),
    versionId: current.commitId,
    ...(current.hash ? { specHash: current.hash } : {}),
    ...(row.testedCommitId ? { testedVersionId: row.testedCommitId } : {}),
    ...(testRun ? { lastTestRun: summaryOf(testRun) } : {}),
    ...(row.approvedCommitId ? { approvedVersionId: row.approvedCommitId } : {}),
    ...(row.approvedSpecHash ? { approvedSpecHash: row.approvedSpecHash } : {}),
    ...(row.approvedBy ? { approvedBy: row.approvedBy } : {}),
    ...(approvedAt ? { approvedAt } : {}),
    ...(row.activatedBy ? { activatedBy: row.activatedBy } : {}),
    ...(activatedAt ? { activatedAt } : {}),
    changedSinceApproval: !!row.approvedSpecHash && row.approvedSpecHash !== current.hash,
    generated: row.generated,
    createdBy,
    ...(lastRun ? { lastRun: { ...lastRun, automationName: row.name } } : {}),
    createdAt: iso(row.createdAt)!,
    updatedAt: iso(row.updatedAt)!,
  };
}
