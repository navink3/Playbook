/**
 * Run services people and programs call (C9 getRun, listRuns, cancelRun, listPendingApprovals,
 * decideApproval), the schedule registration the life cycle (WP-31) calls on activation, and the
 * organisation's pause switch (change request 027).
 */
import { and, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { HubError, type Actor, type RunMode, type Recipients } from '@hub/contracts';
import { schema, withActor, type Database, type Transaction } from '@hub/db';
import { principalFor, type AccessResource } from '../access/index.js';
import { ownOrganisation, type OrganisationResource } from '../files/files.js';
import { defineService, type Service, type ServiceOptions } from '../service/index.js';
import {
  cancelAction,
  loadAutomationResource,
  organisationPauseOf,
  runnerIn,
  type AutomationResource,
  type OrganisationPause,
} from './checks.js';
import { loadRunResource, type RunResource } from './execution.js';
import { removeSchedule, setSchedule, wakeRun } from './queue.js';
import {
  FINISHED_RUN_STATUSES,
  approvalViewOf,
  readStepRows,
  runViewOf,
  type ApprovalRow,
  type ApprovalView,
  type RunView,
} from './rows.js';
import { readApprovedSpec, type AutomationRow } from './spec.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const PAGE = {
  cursor: { type: 'string', maxLength: 500 },
  limit: { type: 'integer', minimum: 1, maximum: 200 },
} as const;

export interface Page<T> {
  items: T[];
  nextCursor?: string;
}

function encodeCursor(at: string, id: string): string {
  return Buffer.from(`${at}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string): { at: string; id: string } {
  const [at, id, extra] = Buffer.from(cursor, 'base64url').toString().split('|');
  if (!at || !id || extra !== undefined || Number.isNaN(Date.parse(at)))
    throw new HubError('VALIDATION_FAILED', {
      field: '/cursor',
      details: {
        issues: [{ field: '/cursor', code: 'invalid', message: 'This page marker is not valid.' }],
      },
    });
  return { at, id };
}

// ------------------------------------------------------------------ read

/** One run with every step, input, output and decision (C9 getRun). */
export const getRun = defineService<{ runId: string }, RunResource, RunView>({
  action: 'run.view',
  resourceKind: 'automation-run',
  input: {
    type: 'object',
    required: ['runId'],
    additionalProperties: false,
    properties: { runId: UUID },
  },
  load: (tx, input) => loadRunResource(tx, input.runId),
  act: async ({ tx, resource }) =>
    runViewOf(resource.run, resource.automationName, await readStepRows(tx, resource.run.id)),
  auditDetails: (out) => ({ runId: out.id }),
});

export interface ListRunsInput {
  automationId: string;
  mode?: RunMode;
  cursor?: string;
  limit?: number;
}

/** An automation's runs, newest first, paged (C9 listRuns). */
export const listRuns = defineService<ListRunsInput, AutomationResource, Page<RunView>>({
  action: 'run.view',
  resourceKind: 'automation',
  input: {
    type: 'object',
    required: ['automationId'],
    additionalProperties: false,
    properties: { automationId: UUID, mode: { enum: ['live', 'test'] }, ...PAGE },
  },
  load: (tx, input) => loadAutomationResource(tx, input.automationId),
  act: async ({ tx, input, resource }) => {
    const r = schema.automationRuns;
    const limit = input.limit ?? 50;
    const after = input.cursor ? decodeCursor(input.cursor) : null;
    const rows = await tx
      .select()
      .from(r)
      .where(
        and(
          eq(r.automationId, resource.id),
          input.mode ? eq(r.mode, input.mode) : undefined,
          after
            ? or(lt(r.queuedAt, after.at), and(eq(r.queuedAt, after.at), lt(r.id, after.id)))
            : undefined,
        ),
      )
      .orderBy(desc(r.queuedAt), desc(r.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const items = [];
    for (const row of page)
      items.push(runViewOf(row, resource.row.name, await readStepRows(tx, row.id)));
    const last = page.at(-1);
    return {
      items,
      ...(rows.length > limit && last
        ? { nextCursor: encodeCursor(new Date(last.queuedAt).toISOString(), last.id) }
        : {}),
    };
  },
  auditDetails: (out, { input }) => ({ automationId: input.automationId, count: out.items.length }),
});

// ------------------------------------------------------------------ cancel

function defineCancel(mode: RunMode): Service<{ runId: string }, RunView> {
  return defineService<{ runId: string }, RunResource, RunView>({
    action: cancelAction(mode),
    resourceKind: 'automation-run',
    input: {
      type: 'object',
      required: ['runId'],
      additionalProperties: false,
      properties: { runId: UUID },
    },
    load: async (tx, input) => {
      // Locked: a cancellation and an approval decision on the same run happen one at a time.
      const resource = await loadRunResource(tx, input.runId, { forUpdate: true });
      return resource && resource.run.mode === mode ? resource : null;
    },
    act: async ({ tx, resource }) => {
      const run = resource.run;
      if (FINISHED_RUN_STATUSES.includes(run.status))
        throw new HubError('CONFLICT_STALE', { message: 'This run has already ended.' });
      const [row] = await tx
        .update(schema.automationRuns)
        .set({
          status: 'cancelled',
          endedAt: new Date().toISOString(),
          error: { code: 'AUTOMATION_PAUSED', message: 'Someone cancelled this run.' },
        })
        .where(eq(schema.automationRuns.id, run.id))
        .returning();
      const p = schema.automationApprovals;
      await tx
        .update(p)
        .set({ status: 'expired' })
        .where(and(eq(p.runId, run.id), eq(p.status, 'pending')));
      return runViewOf(row!, resource.automationName, await readStepRows(tx, run.id));
    },
    auditDetails: (out) => ({ runId: out.id, mode: out.mode }),
  });
}

const cancellers: Record<RunMode, Service<{ runId: string }, RunView>> = {
  live: defineCancel('live'),
  test: defineCancel('test'),
};

/**
 * Cancels a run that has not ended (C9 cancelRun): a live run as `automation.pause`, a test run
 * as `automation.test-run`. The runner stops before its next step; waiting approvals lapse.
 */
export async function cancelRun(
  db: Database,
  actor: Actor,
  input: { runId: string },
  options?: ServiceOptions,
): Promise<RunView> {
  let mode: RunMode = 'live';
  if (actor.kind !== 'system' && actor.orgId && typeof input?.runId === 'string')
    mode =
      (await withActor(db, runnerIn(actor.orgId), async (tx) => {
        const [row] = await tx
          .select({ mode: schema.automationRuns.mode })
          .from(schema.automationRuns)
          .where(sql`${schema.automationRuns.id}::text = ${input.runId}`)
          .limit(1);
        return row?.mode;
      })) ?? 'live';
  return cancellers[mode](db, actor, input, options);
}

// ------------------------------------------------------------------ approvals

/** Whether the person is one of an approval's approvers (anyone allowed to decide, when none are named). */
async function isApprover(
  tx: Transaction,
  actor: Actor,
  orgId: string,
  approvers: Recipients,
): Promise<boolean> {
  const roles = approvers.roles ?? [];
  const userIds = approvers.userIds ?? [];
  if (roles.length === 0 && userIds.length === 0) return true;
  if (actor.kind === 'user' && userIds.includes(actor.id)) return true;
  if (roles.length === 0) return false;
  const principal = await principalFor(tx, actor, orgId);
  return !!principal && roles.includes(principal.role);
}

export interface ListApprovalsInput {
  orgId?: string;
  cursor?: string;
  limit?: number;
}

/** Approvals waiting for the person, oldest first (C9 listPendingApprovals). */
export const listPendingApprovals = defineService<
  ListApprovalsInput,
  OrganisationResource,
  Page<ApprovalView>
>({
  action: 'run.view',
  resourceKind: 'organization',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: { orgId: { type: 'string', minLength: 1 }, ...PAGE },
  },
  load: async (_tx, input, actor) => ownOrganisation(actor, input.orgId),
  act: async ({ tx, actor, input, resource }) => {
    const p = schema.automationApprovals;
    const r = schema.automationRuns;
    const a = schema.automations;
    const limit = input.limit ?? 50;
    const after = input.cursor ? decodeCursor(input.cursor) : null;
    const rows = await tx
      .select({ approval: p, run: { automationId: r.automationId, spec: r.spec }, name: a.name })
      .from(p)
      .innerJoin(r, eq(r.id, p.runId))
      .innerJoin(a, eq(a.id, r.automationId))
      .where(
        and(
          eq(p.orgId, resource.id),
          eq(p.status, 'pending'),
          eq(r.status, 'waiting-for-approval'),
          after
            ? or(
                sql`${p.requestedAt} > ${after.at}`,
                and(eq(p.requestedAt, after.at), sql`${p.id} > ${after.id}`),
              )
            : undefined,
        ),
      )
      .orderBy(p.requestedAt, p.id);
    const mine = [];
    for (const row of rows) {
      if (await isApprover(tx, actor, resource.id, row.approval.approvers as Recipients))
        mine.push(row);
      if (mine.length > limit) break;
    }
    const page = mine.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => approvalViewOf(row.approval, row.run, row.name)),
      ...(mine.length > limit && last
        ? {
            nextCursor: encodeCursor(
              new Date(last.approval.requestedAt).toISOString(),
              last.approval.id,
            ),
          }
        : {}),
    };
  },
  auditDetails: (out) => ({ count: out.items.length }),
});

export interface DecideApprovalInput {
  approvalId: string;
  decision: 'approved' | 'rejected';
  comment?: string;
}

interface ApprovalResource extends AccessResource {
  kind: 'automation-approval';
  run: RunResource['run'];
  automationName: string;
  approval: ApprovalRow;
}

function defineDecide(db: Database): Service<DecideApprovalInput, ApprovalView> {
  return defineService<DecideApprovalInput, ApprovalResource, ApprovalView>({
    action: 'run.decide-approval',
    resourceKind: 'automation-approval',
    input: {
      type: 'object',
      required: ['approvalId', 'decision'],
      additionalProperties: false,
      properties: {
        approvalId: UUID,
        decision: { enum: ['approved', 'rejected'] },
        comment: { type: 'string', maxLength: 2000 },
      },
    },
    load: async (tx, input) => {
      const p = schema.automationApprovals;
      const [found] = await tx
        .select({ runId: p.runId })
        .from(p)
        .where(eq(p.id, input.approvalId))
        .limit(1);
      if (!found) return null;
      // The run first, then the approval, both held to the end: two decisions sent at the same
      // moment are taken one after the other, and the second sees the first (review after
      // Wave 9, finding 1). The same order as cancelling and expiry, so they cannot block each other.
      const run = await loadRunResource(tx, found.runId, { forUpdate: true });
      const [approval] = await tx
        .select()
        .from(p)
        .where(eq(p.id, input.approvalId))
        .limit(1)
        .for('update');
      if (!approval) return null;
      return run
        ? {
            kind: 'automation-approval',
            id: approval.id,
            orgId: approval.orgId,
            run: run.run,
            automationName: run.automationName,
            approval,
          }
        : null;
    },
    act: async ({ tx, actor, input, resource }) => {
      const { approval, run } = resource;
      if (approval.status !== 'pending' || run.status !== 'waiting-for-approval')
        throw new HubError('CONFLICT_STALE', {
          message: 'This approval has already been decided.',
        });
      if (approval.expiresAt && Date.parse(approval.expiresAt) <= Date.now())
        throw new HubError('CONFLICT_STALE', {
          message: 'This approval has expired, so it counts as rejected.',
        });
      if (!(await isApprover(tx, actor, run.orgId, approval.approvers as Recipients)))
        throw new HubError('FORBIDDEN', {
          message: 'You are not one of the approvers of this step.',
        });

      const now = new Date().toISOString();
      const [decided] = await tx
        .update(schema.automationApprovals)
        .set({
          status: input.decision,
          decidedBy: actor.id,
          decidedAt: now,
          comment: input.comment ?? null,
        })
        .where(
          and(
            eq(schema.automationApprovals.id, approval.id),
            eq(schema.automationApprovals.status, 'pending'),
          ),
        )
        .returning();
      if (!decided)
        throw new HubError('CONFLICT_STALE', {
          message: 'This approval has already been decided.',
        });

      // The step that waits for this approval, at whichever item it waits.
      const s = schema.automationRunSteps;
      const [step] = await tx
        .select()
        .from(s)
        .where(
          and(
            eq(s.runId, run.id),
            eq(s.stepId, approval.stepId),
            eq(s.status, 'waiting-for-approval'),
            sql`${s.record}->'output'->>'approvalId' = ${approval.id}`,
          ),
        )
        .limit(1);
      if (step) {
        const approved = input.decision === 'approved';
        await tx
          .update(s)
          .set({
            status: approved ? 'succeeded' : 'failed',
            endedAt: now,
            record: {
              ...step.record,
              status: approved ? 'succeeded' : 'failed',
              endedAt: now,
              output: { approvalId: approval.id, decision: input.decision },
              approval: {
                decidedBy: { kind: actor.kind, id: actor.id, orgId: actor.orgId },
                decision: input.decision,
                at: now,
                ...(input.comment ? { comment: input.comment } : {}),
              },
              ...(approved
                ? {}
                : {
                    error: {
                      code: 'AUTOMATION_NOT_APPROVED',
                      message: 'An approver rejected this step.',
                    },
                  }),
            },
          })
          .where(eq(s.id, step.id));
      }
      await tx
        .update(schema.automationRuns)
        .set({ status: 'running' })
        .where(
          and(
            eq(schema.automationRuns.id, run.id),
            eq(schema.automationRuns.status, 'waiting-for-approval'),
          ),
        );
      await wakeRun(db, tx, { orgId: run.orgId, runId: run.id });
      return approvalViewOf(decided, run, resource.automationName);
    },
    auditDetails: (out) => ({ approvalId: out.id, runId: out.runId, decision: out.status }),
  });
}

const deciders = new WeakMap<Database, Service<DecideApprovalInput, ApprovalView>>();

/**
 * Approves or rejects a waiting approval step (C9 decideApproval), as `run.decide-approval`, by
 * one of the step's approvers (FORBIDDEN otherwise). The run carries on: past the step when
 * approved, down its error path (or to its end) when rejected.
 */
export function decideApproval(
  db: Database,
  actor: Actor,
  input: DecideApprovalInput,
  options?: ServiceOptions,
): Promise<ApprovalView> {
  let service = deciders.get(db);
  if (!service) {
    service = defineDecide(db);
    deciders.set(db, service);
  }
  return service(db, actor, input, options);
}

// ------------------------------------------------------------------ schedules

/** Registers or removes an automation's schedule in the job queue to match its row and spec. */
export async function syncScheduleFor(
  db: Database,
  tx: Transaction,
  automation: AutomationRow,
): Promise<{ cron: string; timezone: string } | null> {
  let schedule: { cron: string; timezone: string } | null = null;
  if (automation.state === 'active') {
    const { spec } = await readApprovedSpec(tx, automation);
    if (spec.trigger.kind === 'schedule')
      schedule = { cron: spec.trigger.cron, timezone: spec.trigger.timezone };
  }
  if (schedule)
    await setSchedule(db, { orgId: automation.orgId, automationId: automation.id, ...schedule });
  else await removeSchedule(db, automation.id);
  return schedule;
}

function defineSync(
  db: Database,
): Service<{ automationId: string }, { schedule: { cron: string; timezone: string } | null }> {
  return defineService<
    { automationId: string },
    AutomationResource,
    { schedule: { cron: string; timezone: string } | null }
  >({
    action: 'automation.pause',
    resourceKind: 'automation',
    input: {
      type: 'object',
      required: ['automationId'],
      additionalProperties: false,
      properties: { automationId: UUID },
    },
    load: (tx, input) => loadAutomationResource(tx, input.automationId),
    act: async ({ tx, resource }) => ({ schedule: await syncScheduleFor(db, tx, resource.row) }),
    auditDetails: (out, { input }) => ({
      automationId: input.automationId,
      scheduled: !!out.schedule,
    }),
  });
}

const syncers = new WeakMap<Database, ReturnType<typeof defineSync>>();

/**
 * Makes the job queue's schedule for an automation match it: registered while it is active with a
 * schedule trigger, removed otherwise. The life cycle (WP-31) calls it after activating, pausing,
 * retiring or sending an automation back to draft. A schedule left behind does no harm: when it
 * fires for an automation that is not active, the runner removes it and starts nothing.
 */
export function syncAutomationSchedule(
  db: Database,
  actor: Actor,
  input: { automationId: string },
  options?: ServiceOptions,
): Promise<{ schedule: { cron: string; timezone: string } | null }> {
  let service = syncers.get(db);
  if (!service) {
    service = defineSync(db);
    syncers.set(db, service);
  }
  return service(db, actor, input, options);
}

// ------------------------------------------------------------------ the organisation's pause switch

const ORGANISATION_INPUT = {
  type: 'object',
  additionalProperties: false,
  properties: { orgId: { type: 'string', minLength: 1 } },
} as const;

/** Sets or clears the organisation's pause switch (organization_settings, change request 027). */
async function setOrganisationPause(
  tx: Transaction,
  orgId: string,
  pausedBy: string | null,
): Promise<OrganisationPause> {
  const o = schema.organizationSettings;
  const now = new Date().toISOString();
  const values = { automationsPausedAt: pausedBy ? now : null, automationsPausedBy: pausedBy };
  await tx
    .insert(o)
    .values({ orgId, ...values })
    .onConflictDoUpdate({ target: o.orgId, set: { ...values, updatedAt: now } });
  return organisationPauseOf(tx, orgId);
}

/** The person behind an actor: the user, or the person an agent acts for. */
function personOf(actor: Actor): string | null {
  return actor.kind === 'user'
    ? actor.id
    : actor.kind === 'agent'
      ? (actor.onBehalfOf ?? null)
      : null;
}

/**
 * Turns on the organisation's pause switch (C9 pauseOrganisationAutomations), as
 * `automation.pause-all`: owners and admins only. While it is on no live run starts and runs under
 * way stop before their next step. Each automation keeps its own state, so resuming leaves every
 * automation as it was. Turning it on again changes nothing.
 */
export const pauseOrganisationAutomations = defineService<
  { orgId?: string },
  OrganisationResource,
  OrganisationPause
>({
  action: 'automation.pause-all',
  resourceKind: 'organization',
  input: ORGANISATION_INPUT,
  load: async (_tx, input, actor) => ownOrganisation(actor, input.orgId),
  act: async ({ tx, actor, resource }) => {
    const current = await organisationPauseOf(tx, resource.id);
    if (current.paused) return current;
    return setOrganisationPause(tx, resource.id, personOf(actor));
  },
  auditDetails: (out) => ({ paused: out.paused, pausedAt: out.pausedAt }),
});

/**
 * Turns off the organisation's pause switch (C9 resumeOrganisationAutomations), as
 * `automation.pause-all`. Automations that were switched on run again; paused ones stay paused.
 */
export const resumeOrganisationAutomations = defineService<
  { orgId?: string },
  OrganisationResource,
  OrganisationPause
>({
  action: 'automation.pause-all',
  resourceKind: 'organization',
  input: ORGANISATION_INPUT,
  load: async (_tx, input, actor) => ownOrganisation(actor, input.orgId),
  act: async ({ tx, resource }) => {
    const current = await organisationPauseOf(tx, resource.id);
    if (!current.paused) return current;
    return setOrganisationPause(tx, resource.id, null);
  },
  auditDetails: (out) => ({ paused: out.paused }),
});

/**
 * Whether the organisation's pause switch is on, and since when and by whom, for its own members
 * (automation.view). For the screens and C9 Organisation.automationsPaused.
 */
export const getOrganisationAutomationsPause = defineService<
  { orgId?: string },
  OrganisationResource,
  OrganisationPause
>({
  action: 'automation.view',
  resourceKind: 'organization',
  input: ORGANISATION_INPUT,
  load: async (_tx, input, actor) => ownOrganisation(actor, input.orgId),
  act: async ({ tx, resource }) => organisationPauseOf(tx, resource.id),
  auditDetails: (out) => ({ paused: out.paused }),
});

/** Ids of an organisation's active automations (for the trigger handling), read as the platform. */
export async function activeAutomations(db: Database, orgId: string): Promise<AutomationRow[]> {
  return withActor(db, runnerIn(orgId), (tx) =>
    tx
      .select()
      .from(schema.automations)
      .where(
        and(eq(schema.automations.orgId, orgId), inArray(schema.automations.state, ['active'])),
      ),
  );
}
