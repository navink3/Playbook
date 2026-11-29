/**
 * Fixtures for the runner tests. A fresh database per file; organisations and people are made with
 * the owner connection, as sign-up would. An automation is a real hub.automation entry, written
 * through the repository services, and an automations row set up with the owner connection
 * (approving and activating it is the automation lifecycle's job). Everything under test runs as
 * hub_app through core services.
 *
 * Test executors stand in for the real steps: they count what they do, so tests can prove a step
 * ran once, and can be told to fail, wait or hang.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type {
  Actor,
  AutomationSpec,
  OrgRole,
  Step,
  StepExecutor,
  StepResult,
} from '@playbook/contracts';
import {
  createDraft,
  createRepository,
  publishDraft,
  putDraftEntry,
  saveVersion,
  specHash,
  stopJobQueue,
} from '@playbook/core';
import { createDatabase, type Database } from '@playbook/db';
import type { AnyStepExecutor } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from '@playbook/db/testing';
import { seedPlatformData } from '@playbook/ontology';

export type Person = Actor & { kind: 'user' };

export interface Organisation {
  id: string;
  owner: Person;
  admin: Person;
  approver: Person;
  editor: Person;
  viewer: Person;
}

export interface Automation {
  id: string;
  orgId: string;
  repositoryId: string;
  entryId: string;
  commitId: string;
  spec: AutomationSpec;
}

export interface RunnerHarness {
  tdb: TestDatabase;
  owner: pg.Pool;
  db: Database;
  organisation(name: string): Promise<Organisation>;
  member(orgId: string, role: OrgRole, name?: string): Promise<Person>;
  /** Writes the spec as a hub.automation entry and sets up an approved, active automation for it. */
  automation(
    org: Organisation,
    spec: AutomationSpec,
    opts?: { state?: string; activatedBy?: Person; builtBy?: Person },
  ): Promise<Automation>;
  /** Changes an automations row with the owner connection, as the life cycle would. */
  setAutomation(id: string, values: Record<string, unknown>): Promise<void>;
  /** A run's row, read with the owner connection. */
  runRow(runId: string): Promise<Record<string, unknown>>;
  /** A run's step rows, oldest first, read with the owner connection. */
  stepRows(runId: string): Promise<StepRowView[]>;
  close(): Promise<void>;
}

export interface StepRowView {
  step_id: string;
  item_index: number | null;
  attempt: number;
  status: string;
  record: Record<string, unknown>;
}

export async function createRunnerHarness(): Promise<RunnerHarness> {
  const tdb = await createTestDatabase();
  const owner = new pg.Pool({ connectionString: tdb.ownerUrl, max: 2 });
  const seeder = createDatabase(tdb.ownerUrl, { max: 1 });
  try {
    await seedPlatformData(seeder.db);
  } finally {
    await seeder.close();
  }
  const app = createDatabase(tdb.appUrl, { max: 6 });
  const db = app.db;

  const harness: RunnerHarness = {
    tdb,
    owner,
    db,

    async member(orgId, role, name = `Runner ${role}`) {
      const id = randomUUID();
      await owner.query(`insert into "user" (id, name, email) values ($1, $2, $3)`, [
        id,
        name,
        `${id}@example.test`,
      ]);
      await owner.query(`insert into member (organization_id, user_id, role) values ($1, $2, $3)`, [
        orgId,
        id,
        role,
      ]);
      return { kind: 'user', id, orgId };
    },

    async organisation(name) {
      const id = randomUUID();
      await owner.query(`insert into organization (id, name, slug) values ($1, $2, $3)`, [
        id,
        name,
        `wp29-${id}`,
      ]);
      return {
        id,
        owner: await harness.member(id, 'owner'),
        admin: await harness.member(id, 'admin'),
        approver: await harness.member(id, 'approver'),
        editor: await harness.member(id, 'editor'),
        viewer: await harness.member(id, 'viewer'),
      };
    },

    async automation(org, spec, opts = {}) {
      const builder = opts.builtBy ?? org.editor;
      const repository = await createRepository(db, org.owner, {
        name: `Automations ${randomUUID().slice(0, 8)}`,
      });
      const draft = await createDraft(db, builder, {
        repositoryId: repository.id,
        title: 'Automation',
      });
      const put = await putDraftEntry(db, builder, {
        repositoryId: repository.id,
        draftId: draft.id,
        entry: { typeId: 'hub.automation', data: { name: spec.name, spec } },
      });
      await saveVersion(db, builder, {
        repositoryId: repository.id,
        draftId: draft.id,
        message: 'Automation',
      });
      const published = await publishDraft(db, org.owner, {
        repositoryId: repository.id,
        draftId: draft.id,
      });
      const id = randomUUID();
      const activator = opts.activatedBy ?? org.approver;
      await owner.query(
        `insert into automations (id, org_id, repository_id, entry_id, name, state,
           approved_commit_id, approved_spec_hash, approved_by, approved_at, activated_by,
           activated_at, created_by_kind, created_by_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10, now(), 'user', $11)`,
        [
          id,
          org.id,
          repository.id,
          put.entryId,
          spec.name,
          opts.state ?? 'active',
          published.version.id,
          specHash(spec),
          org.approver.id,
          activator.id,
          builder.id,
        ],
      );
      return {
        id,
        orgId: org.id,
        repositoryId: repository.id,
        entryId: put.entryId,
        commitId: published.version.id,
        spec,
      };
    },

    async setAutomation(id, values) {
      const keys = Object.keys(values);
      await owner.query(
        `update automations set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} where id = $1`,
        [id, ...keys.map((k) => values[k])],
      );
    },

    async runRow(runId) {
      const { rows } = await owner.query(`select * from automation_runs where id = $1`, [runId]);
      return rows[0];
    },

    async stepRows(runId) {
      const { rows } = await owner.query<StepRowView>(
        `select step_id, item_index, attempt, status::text as status, record
           from automation_run_steps where run_id = $1
          order by coalesce(started_at, ended_at), attempt, step_id`,
        [runId],
      );
      return rows;
    },

    async close() {
      await stopJobQueue(db);
      await app.close();
      await owner.end();
      await tdb.drop();
    },
  };
  return harness;
}

// ------------------------------------------------------------------ specs

export function spec(
  name: string,
  steps: Step[],
  extra: Partial<AutomationSpec> = {},
): AutomationSpec {
  return { specVersion: 1, name, trigger: { kind: 'manual' }, inputs: [], steps, ...extra };
}

export const calc = (id: string, expression: string, extra: Partial<Step> = {}): Step =>
  ({ id, kind: 'calculate', label: `Work out ${id}`, config: { expression }, ...extra }) as Step;

export const note = (id: string, message: string, extra: Partial<Step> = {}): Step =>
  ({
    id,
    kind: 'notify',
    label: `Tell the team (${id})`,
    config: { recipients: { roles: ['owner'] }, message },
    ...extra,
  }) as Step;

export const approval = (id: string, covers: string[] = [], extra: Partial<Step> = {}): Step =>
  ({
    id,
    kind: 'approval',
    label: `Approve (${id})`,
    config: {
      approvers: { roles: ['approver'] },
      message: 'Please check the figures.',
      show: { total: { expr: 'steps.total.output' } },
      covers,
    },
    ...extra,
  }) as Step;

// ------------------------------------------------------------------ test executors

/** How often each step ran, and what the test wants each step to do. */
export interface Script {
  calls: Map<string, number>;
  /** Steps that fail this many times (retryable) before succeeding. */
  failTimes: Map<string, number>;
  /** Steps that call this before finishing (for pausing mid-run). */
  during: Map<string, () => Promise<void>>;
}

export function script(): Script {
  return { calls: new Map(), failTimes: new Map(), during: new Map() };
}

function count(s: Script, stepId: string, itemIndex?: unknown): number {
  const key = itemIndex === undefined ? stepId : `${stepId}#${String(itemIndex)}`;
  const n = (s.calls.get(key) ?? 0) + 1;
  s.calls.set(key, n);
  return n;
}

/** Calculate, choose a path, for each and notify, as simple test executors. */
export function testExecutors(s: Script): AnyStepExecutor[] {
  const calculate: StepExecutor<'calculate'> = {
    kind: 'calculate',
    async execute(step, ctx): Promise<StepResult> {
      const n = count(s, step.id);
      await s.during.get(step.id)?.();
      const fails = s.failTimes.get(step.id) ?? 0;
      if (n <= fails)
        return {
          status: 'failed',
          error: { code: 'CONNECTION_FAILED', message: `Attempt ${n} could not reach the app.` },
          retryable: true,
        };
      return {
        status: 'succeeded',
        output: await ctx.services.evaluate(step.config.expression, ctx.scope),
      };
    },
  };
  const branch: StepExecutor<'branch'> = {
    kind: 'branch',
    async execute(step, ctx): Promise<StepResult> {
      count(s, step.id);
      for (const c of step.config.cases)
        if (await ctx.services.evaluate(c.when, ctx.scope))
          return {
            status: 'succeeded',
            output: c.label ?? c.goto,
            decision: { matched: c.label ?? c.goto, explanation: `"${c.when}" was true.` },
            next: c.goto,
          };
      return {
        status: 'succeeded',
        output: 'otherwise',
        decision: { matched: 'Otherwise', explanation: 'No case matched.' },
        next: step.config.otherwise,
      };
    },
  };
  const forEach: StepExecutor<'for-each'> = {
    kind: 'for-each',
    async execute(step, ctx): Promise<StepResult> {
      count(s, step.id);
      return {
        status: 'succeeded',
        output: await ctx.services.evaluate(step.config.items, ctx.scope),
      };
    },
  };
  const notify: StepExecutor<'notify'> = {
    kind: 'notify',
    async execute(step, ctx): Promise<StepResult> {
      count(s, step.id, ctx.scope.item);
      await s.during.get(step.id)?.();
      if (ctx.mode === 'test')
        return { status: 'simulated', output: null, description: 'Would tell the owners.' };
      return { status: 'succeeded', output: { told: step.config.recipients } };
    },
  };
  return [calculate, branch, forEach, notify];
}

/** Waits until a condition holds, polling. */
export async function eventually<T>(
  check: () => Promise<T | undefined | null | false>,
  timeoutMs = 20_000,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) throw new Error('Timed out waiting.');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** The run's step statuses, as `stepId:status` (with `#item` inside a for-each). */
export function statuses(rows: StepRowView[]): string[] {
  return rows.map(
    (r) =>
      `${r.step_id}${r.item_index === null ? '' : `#${r.item_index}`}:${r.attempt}:${r.status}`,
  );
}
