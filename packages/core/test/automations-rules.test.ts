/**
 * The automation lifecycle's wider rules: how core reaches @playbook/automation (the lint rule and the
 * import graph), checking specs before they are stored, isolation between organisations, the
 * Company Brain, retiring and pausing, and a workflow changed outside the life cycle.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { count } from 'drizzle-orm';
import type { Actor, AutomationSpec, Step } from '@playbook/contracts';
import { schema, withActor } from '@playbook/db';
import {
  builtInStepExecutors,
  createRunner,
  createStepServices,
  type AnyStepExecutor,
} from '@playbook/automation';
import {
  acceptChangeRequest,
  activateAutomation,
  approveAutomation,
  automationsAffectedBy,
  createAutomation,
  createChangeRequest,
  createDraft,
  createReview,
  explainAutomation,
  getAutomation,
  getEntry,
  getOrganisationAutomationsPause,
  listAutomations,
  listVersions,
  pauseAutomation,
  pauseOrganisationAutomations,
  putDraftEntry,
  resumeOrganisationAutomations,
  retireAutomation,
  saveVersion,
  startRun,
  stopJobQueue,
  testRunAutomation,
  updateAutomationSpec,
  validateAutomation,
  type AutomationView,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

let h: RepositoryHarness;
let home: string;

beforeAll(async () => {
  h = await createRepositoryHarness();
  home = (await h.newRepository(h.org.owner, { name: 'Operations automations' })).id;
});
afterAll(async () => {
  if (h) await stopJobQueue(h.db);
  await h?.close();
});

const calc = (id: string, expression: string): Step =>
  ({ id, kind: 'calculate', label: `Work out ${id}`, config: { expression } }) as Step;
const tell = (id: string): Step =>
  ({
    id,
    kind: 'notify',
    label: 'Tell the owners',
    config: { recipients: { roles: ['owner'] }, message: 'Done.' },
  }) as Step;
const workflow = (name: string, steps: Step[] = [calc('total', '2 + 3'), tell('tell')]) =>
  ({ specVersion: 1, name, trigger: { kind: 'manual' }, inputs: [], steps }) as AutomationSpec;

const runner = createRunner({
  executors: builtInStepExecutors() as AnyStepExecutor[],
  createServices: (db, actor, run) => createStepServices(db, actor, run),
});

async function switchedOn(repositoryId: string, spec: AutomationSpec): Promise<AutomationView> {
  const created = await createAutomation(h.db, h.org.editor, {
    repositoryId,
    name: spec.name,
    spec,
  });
  const run = await testRunAutomation(h.db, h.org.editor, { automationId: created.id });
  expect((await runner.advance(h.db, { orgId: h.org.id, runId: run.id })).outcome).toBe(
    'succeeded',
  );
  await approveAutomation(h.db, h.org.approver, { automationId: created.id });
  return activateAutomation(h.db, h.org.approver, { automationId: created.id });
}

const automationRows = (actor: Actor) =>
  withActor(h.db, actor, async (tx) => {
    const [row] = await tx.select({ n: count() }).from(schema.automations);
    return row!.n;
  });

describe('how core reaches @playbook/automation', () => {
  it('the lint rule lets core import only the validator subpaths of @playbook/automation', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const lint = async (code: string, filePath = 'packages/core/src/automations/probe.ts') => {
      const [result] = await eslint.lintText(code, { filePath });
      return result!.messages.filter(
        (m) =>
          (m.ruleId === 'no-restricted-imports' || m.ruleId === 'no-restricted-syntax') &&
          m.message.includes('@playbook/automation'),
      ).length;
    };
    const refused = [
      "import { createRunner } from '@playbook/automation';\nexport const x = createRunner;\n",
      "import type { Runner } from '@playbook/automation';\nexport type X = Runner;\n",
      "export { createRunner } from '@playbook/automation';\n",
      "export * from '@playbook/automation';\n",
      "import { x } from '@playbook/automation/runner';\nexport const y = x;\n",
      "import { x } from '@playbook/automation/validate/other';\nexport const y = x;\n",
      "export const load = () => import('@playbook/automation');\n",
      "export const load = () => import('@playbook/automation/steps');\n",
      "export type R = typeof import('@playbook/automation');\n",
    ];
    for (const code of refused) expect(await lint(code), code).toBe(1);
    const allowed = [
      "import { validateSpec } from '@playbook/automation/validate';\nexport const x = validateSpec;\n",
      "import { loadToolAccess } from '@playbook/automation/validate/tools';\nexport const x = loadToolAccess;\n",
      "import { explain } from '@playbook/automation/explain';\nexport const x = explain;\n",
      "export const load = () => import('@playbook/automation/validate');\n",
    ];
    for (const code of allowed) expect(await lint(code), code).toBe(0);
    // Elsewhere the root is fine (the worker, the web app's tests).
    expect(await lint(refused[0]!, 'apps/worker/src/probe.ts')).toBe(0);
    // And core as it stands has none.
    const results = await eslint.lintFiles(['packages/core/src']);
    expect(
      results
        .flatMap((r) => r.messages)
        .filter((m) => m.message.includes('@playbook/automation'))
        .map((m) => m.message),
    ).toEqual([]);
  });

  it('has no load-order cycle: nothing core loads reaches @playbook/core again or the runner', () => {
    const manifests = new Map(
      readdirSync(join(ROOT, 'packages')).flatMap((dir) => {
        const file = join(ROOT, 'packages', dir, 'package.json');
        if (!existsSync(file)) return [];
        const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
          name: string;
          exports: Record<string, string>;
        };
        return [[manifest.name, { dir: join(ROOT, 'packages', dir), manifest }] as const];
      }),
    );
    /** A workspace specifier to its file, through the package's exports (subpaths included). */
    const resolvePackage = (spec: string): string | undefined => {
      const name = spec.split('/').slice(0, 2).join('/');
      const pkg = manifests.get(name);
      if (!pkg) return undefined;
      const subpath = `.${spec.slice(name.length)}`;
      const target = pkg.manifest.exports[subpath];
      if (!target) throw new Error(`${spec} is not exported by ${name}`);
      return join(pkg.dir, target);
    };
    const resolveLocal = (from: string, spec: string): string | undefined => {
      const base = resolve(dirname(from), spec);
      return [base.replace(/\.js$/, '.ts'), base, `${base}.ts`, join(base, 'index.ts')].find(
        (c) => existsSync(c) && /\.(ts|tsx|mts|js|mjs)$/.test(c),
      );
    };
    /** Imports that run when the module loads: not type-only ones, not import(). */
    const loadedBy = (file: string): string[] => {
      const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
      const out: string[] = [];
      for (const node of source.statements) {
        if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly)
          out.push((node.moduleSpecifier as ts.StringLiteral).text);
        if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly)
          out.push((node.moduleSpecifier as ts.StringLiteral).text);
      }
      return out;
    };

    const core = manifests.get('@playbook/core')!;
    const automation = manifests.get('@playbook/automation')!;
    // Declared: core depends on @playbook/automation for its validator.
    expect(
      (
        JSON.parse(readFileSync(join(core.dir, 'package.json'), 'utf8')) as {
          dependencies: Record<string, string>;
        }
      ).dependencies['@playbook/automation'],
    ).toBe('1.0.0');
    expect(automation.manifest.exports['./validate']).toBe('./src/validate/validate.ts');

    const entry = join(core.dir, 'src', 'index.ts');
    const seen = new Set<string>();
    const backToCore: string[] = [];
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const spec of loadedBy(file)) {
        if (spec === '@playbook/core' || spec.startsWith('@playbook/core/')) {
          backToCore.push(file);
          continue;
        }
        const target = spec.startsWith('.')
          ? resolveLocal(file, spec)
          : spec.startsWith('@playbook/')
            ? resolvePackage(spec)
            : undefined;
        if (target) visit(target);
      }
    };
    visit(entry);

    const inAutomation = [...seen].filter((f) => f.startsWith(automation.dir));
    // Core loads the validator, its tools and the explanation, and nothing else of the package.
    expect(inAutomation).toContain(join(automation.dir, 'src/validate/validate.ts'));
    expect(inAutomation).toContain(join(automation.dir, 'src/explain/explain.ts'));
    expect(
      inAutomation.filter(
        (f) =>
          f === join(automation.dir, 'src/index.ts') ||
          f.includes('/src/runner/') ||
          f.includes('/src/steps/'),
      ),
    ).toEqual([]);
    // No module core loads imports core again, so modules load in one order.
    expect(backToCore).toEqual([]);
  });
});

describe('automation rules', () => {
  it('refuses a spec with problems, listing every issue, and stores nothing', async () => {
    const before = await automationRows(h.org.owner);
    const versions = (await listVersions(h.db, h.org.owner, { repositoryId: home })).length;
    const error = await expectPlaybookError(
      createAutomation(h.db, h.org.editor, {
        repositoryId: home,
        name: 'Unsafe',
        spec: workflow('Unsafe', [
          calc('total', 'inputs.profit * 2'),
          { ...calc('again', '1 + 1'), id: 'total' },
        ]),
      }),
      'AUTOMATION_INVALID',
    );
    const issues = (error.details as unknown as { issues: { rule: string }[] }).issues;
    expect(issues.map((i) => i.rule).sort()).toEqual(['inputs-resolve', 'step-ids-unique']);
    expect(await automationRows(h.org.owner)).toBe(before);
    expect((await listVersions(h.db, h.org.owner, { repositoryId: home })).length).toBe(versions);

    // Editing to an unsafe workflow is refused the same way and changes nothing.
    const fine = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Fine',
      spec: workflow('Fine'),
    });
    await expectPlaybookError(
      updateAutomationSpec(h.db, h.org.editor, {
        automationId: fine.id,
        spec: workflow('Fine', [calc('total', 'inputs.missing')]),
      }),
      'AUTOMATION_INVALID',
    );
    expect((await getAutomation(h.db, h.org.viewer, { automationId: fine.id })).versionId).toBe(
      fine.versionId,
    );
    expect(await validateAutomation(h.db, h.org.viewer, { automationId: fine.id })).toEqual({
      valid: true,
      issues: [],
    });
    const explained = await explainAutomation(h.db, h.org.viewer, { automationId: fine.id });
    expect(explained.steps.map((s) => s.stepId)).toEqual(['total', 'tell']);
    expect(explained.trigger).toEqual(expect.any(String));
  });

  it('keeps automations inside their organisation', async () => {
    const own = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Private',
      spec: workflow('Private'),
    });
    const outsider = h.outside.owner;
    const id = { automationId: own.id };
    for (const call of [
      () => getAutomation(h.db, outsider, id),
      () => validateAutomation(h.db, outsider, id),
      () => explainAutomation(h.db, outsider, id),
      () => testRunAutomation(h.db, outsider, id),
      () => approveAutomation(h.db, outsider, id),
      () => activateAutomation(h.db, outsider, id),
      () => pauseAutomation(h.db, outsider, id),
      () => retireAutomation(h.db, outsider, id),
      () => updateAutomationSpec(h.db, outsider, { ...id, spec: workflow('Taken') }),
    ])
      await expectPlaybookError(call(), 'NOT_FOUND');
    expect((await listAutomations(h.db, outsider, {})).map((a) => a.id)).not.toContain(own.id);
    await expectPlaybookError(listAutomations(h.db, outsider, { orgId: h.org.id }), 'NOT_FOUND');
    // Not into another organisation's repository either, even a public one.
    const open = await h.newRepository(h.org.owner, {
      name: 'Open playbook',
      visibility: 'public',
    });
    await expectPlaybookError(
      createAutomation(h.db, outsider, {
        repositoryId: open.id,
        name: 'Planted',
        spec: workflow('Planted'),
      }),
      'NOT_FOUND',
    );
    // An automation holds company information, so a public repository cannot hold one.
    await expectPlaybookError(
      createAutomation(h.db, h.org.editor, {
        repositoryId: open.id,
        name: 'Public',
        spec: workflow('Public'),
      }),
      'VISIBILITY_NOT_ALLOWED',
    );
    // Viewers read automations but cannot build or test them.
    expect((await getAutomation(h.db, h.org.viewer, id)).id).toBe(own.id);
    await expectPlaybookError(
      createAutomation(h.db, h.org.viewer, {
        repositoryId: home,
        name: 'Viewer',
        spec: workflow('Viewer'),
      }),
      'FORBIDDEN',
    );
    await expectPlaybookError(testRunAutomation(h.db, h.org.viewer, id), 'FORBIDDEN');
  });

  it('names the recipe it was built from, and says which automations a change affects', async () => {
    // A recipe that is not in the repository is refused at the field the caller gave.
    const missing = await expectPlaybookError(
      createAutomation(h.db, h.org.editor, {
        repositoryId: home,
        name: 'From a recipe',
        recipeEntryId: '00000000-0000-4000-8000-000000000001',
        spec: workflow('From a recipe'),
      }),
      'VALIDATION_FAILED',
    );
    expect(missing.field).toBe('/recipeEntryId');

    const written = await h.write(h.org.editor, home, [
      { typeId: 'hub.principle', data: { name: 'Cash first', statement: 'Cash before profit.' } },
    ]);
    const principleId = written.entryIds[0]!;
    const based = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Cash watch',
      spec: {
        ...workflow('Cash watch'),
        basedOn: [{ repositoryId: home, entryId: principleId, commitId: written.version.id }],
      },
    });
    const affected = await withActor(h.db, h.org.viewer, (tx) =>
      automationsAffectedBy(tx, h.org.viewer, {
        repositoryId: home,
        entryIds: [principleId, based.entryId],
      }),
    );
    expect(affected.get(principleId)?.map((a) => [a.row.id, a.own])).toEqual([[based.id, false]]);
    expect(affected.get(based.entryId)?.map((a) => [a.row.id, a.own])).toEqual([[based.id, true]]);
    // Another organisation's automations are never among them.
    const outside = await withActor(h.db, h.outside.owner, (tx) =>
      automationsAffectedBy(tx, h.outside.owner, { repositoryId: home, entryIds: [principleId] }),
    );
    expect(outside.size).toBe(0);
  });

  it('builds automations in the Company Brain, with a person as the source', async () => {
    const brain = await h.newRepository(h.org.owner, { name: 'Company Brain', kind: 'brain' });
    const created = await createAutomation(h.db, h.org.editor, {
      repositoryId: brain.id,
      name: 'Stock check',
      spec: workflow('Stock check'),
    });
    expect(created.state).toBe('draft');
    const entry = await getEntry(h.db, h.org.viewer, {
      repositoryId: brain.id,
      entryId: created.entryId,
    });
    expect(entry.provenance).toMatchObject({
      basis: 'assumption',
      ai: 'none',
      sources: [expect.objectContaining({ kind: 'person', userId: h.org.editor.id })],
    });
    expect(
      (await listAutomations(h.db, h.org.viewer, { repositoryId: brain.id })).map((a) => a.id),
    ).toEqual([created.id]);
  });

  it('pauses, switches on again and retires, and a retired automation never runs', async () => {
    const draft = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Not yet',
      spec: workflow('Not yet'),
    });
    await expectPlaybookError(
      pauseAutomation(h.db, h.org.editor, { automationId: draft.id }),
      'CONFLICT_STALE',
    );

    const on = await switchedOn(home, workflow('Daily summary'));
    expect(on.organisationPaused).toBe(false);
    expect(on.pausedReason).toBeUndefined();
    const paused = await pauseAutomation(h.db, h.org.editor, { automationId: on.id });
    // Why it is paused is kept with it.
    expect(paused).toMatchObject({ state: 'paused', pausedReason: 'by-person' });
    await expectPlaybookError(
      startRun(h.db, h.org.editor, { automationId: on.id, mode: 'live' }),
      'AUTOMATION_PAUSED',
    );
    expect(
      (await listAutomations(h.db, h.org.viewer, { state: 'paused' })).map((a) => a.id),
    ).toContain(on.id);
    const again = await activateAutomation(h.db, h.org.admin, { automationId: on.id });
    expect(again).toMatchObject({ state: 'active', activatedBy: h.org.admin.id });
    // Cleared when it is switched on again.
    expect(again.pausedReason).toBeUndefined();
    const { rows } = await h.owner.query(`select paused_reason from automations where id = $1`, [
      on.id,
    ]);
    expect(rows[0]).toEqual({ paused_reason: null });

    // While the organisation's pause switch is on, an automation that is on shows why it does
    // not run, keeping its own state; a paused one keeps its own reason.
    await pauseOrganisationAutomations(h.db, h.org.owner, {});
    try {
      expect(await getOrganisationAutomationsPause(h.db, h.org.viewer, {})).toMatchObject({
        paused: true,
        pausedBy: h.org.owner.id,
      });
      expect(await getAutomation(h.db, h.org.viewer, { automationId: on.id })).toMatchObject({
        state: 'active',
        organisationPaused: true,
        pausedReason: 'organisation-paused',
      });
      await expectPlaybookError(
        startRun(h.db, h.org.editor, { automationId: on.id, mode: 'live' }),
        'AUTOMATION_PAUSED',
      );
      // Agents never use the switch.
      const agent = await h.agentFor(h.org.owner, 'admin');
      await expectPlaybookError(
        resumeOrganisationAutomations(h.db, agent, {}),
        'AGENT_NOT_ALLOWED',
      );
    } finally {
      await resumeOrganisationAutomations(h.db, h.org.admin, {});
    }
    expect(await getAutomation(h.db, h.org.viewer, { automationId: on.id })).toMatchObject({
      state: 'active',
      organisationPaused: false,
    });
    // Switching on what is already on changes nothing.
    expect((await activateAutomation(h.db, h.org.owner, { automationId: on.id })).activatedBy).toBe(
      h.org.admin.id,
    );

    // Only owners and admins retire.
    await expectPlaybookError(
      retireAutomation(h.db, h.org.approver, { automationId: on.id }),
      'FORBIDDEN',
    );
    const gone = await retireAutomation(h.db, h.org.admin, { automationId: on.id });
    expect(gone.state).toBe('retired');
    for (const call of [
      () => activateAutomation(h.db, h.org.owner, { automationId: on.id }),
      () => testRunAutomation(h.db, h.org.editor, { automationId: on.id }),
      () => startRun(h.db, h.org.editor, { automationId: on.id, mode: 'live' }),
      () =>
        updateAutomationSpec(h.db, h.org.editor, {
          automationId: on.id,
          spec: workflow('Daily summary', [calc('total', '9 + 9')]),
        }),
    ])
      await expectPlaybookError(call(), 'AUTOMATION_NOT_APPROVED');
  });

  it('a workflow changed through the repository needs approval again', async () => {
    const on = await switchedOn(home, workflow('Weekly margin'));
    const changed = workflow('Weekly margin', [calc('total', '7 * 6'), tell('tell')]);
    // Someone changes the entry through the repository (a draft applied to the main version),
    // not through the automation: in the same transaction it goes back to draft.
    const current = await getEntry(h.db, h.org.editor, {
      repositoryId: home,
      entryId: on.entryId,
    });
    await h.write(h.org.editor, home, [
      {
        entryId: on.entryId,
        typeId: 'hub.automation',
        data: { ...current.data, spec: changed },
      },
    ]);
    const seen = await getAutomation(h.db, h.org.viewer, { automationId: on.id });
    expect(seen).toMatchObject({ state: 'draft', invalidatedReason: 'edited', spec: changed });
    expect(seen.approvedVersionId).toBeUndefined();
    expect(seen.activatedBy).toBeUndefined();
    await expectPlaybookError(
      startRun(h.db, h.org.editor, { automationId: on.id, mode: 'live' }),
      'AUTOMATION_NOT_APPROVED',
    );
    await expectPlaybookError(
      activateAutomation(h.db, h.org.approver, { automationId: on.id }),
      'AUTOMATION_NOT_APPROVED',
    );
    const audit = await h.owner.query<{ actor_id: string; details: Record<string, unknown> }>(
      `select actor_id, details from audit_log
        where action = 'automation.edit' and resource_id = $1 and details->>'reason' = 'edited'`,
      [on.id],
    );
    expect(audit.rows).toEqual([
      {
        actor_id: h.org.editor.id,
        details: expect.objectContaining({ from: 'active', to: 'draft', repositoryId: home }),
      },
    ]);

    // The way back: test the workflow as it now stands, approve it, switch it on.
    const run = await testRunAutomation(h.db, h.org.editor, { automationId: on.id });
    await runner.advance(h.db, { orgId: h.org.id, runId: run.id });
    await approveAutomation(h.db, h.org.approver, { automationId: on.id });
    const back = await activateAutomation(h.db, h.org.approver, { automationId: on.id });
    expect(back).toMatchObject({
      state: 'active',
      approvedSpecHash: seen.specHash,
      changedSinceApproval: false,
    });

    // An accepted change request that changes it does the same.
    const draft = await createDraft(h.db, h.org.editor, { repositoryId: home, title: 'Margin' });
    await putDraftEntry(h.db, h.org.editor, {
      repositoryId: home,
      draftId: draft.id,
      entryId: on.entryId,
      entry: {
        typeId: 'hub.automation',
        data: {
          ...current.data,
          spec: workflow('Weekly margin', [calc('total', '6 * 6'), tell('tell')]),
        },
      },
    });
    await saveVersion(h.db, h.org.editor, {
      repositoryId: home,
      draftId: draft.id,
      message: 'Margin',
    });
    const request = await createChangeRequest(h.db, h.org.editor, {
      repositoryId: home,
      draftId: draft.id,
      title: 'A different margin',
    });
    const ref = { repositoryId: home, number: request.number };
    await createReview(h.db, h.org.owner, { ...ref, decision: 'approve' });
    await acceptChangeRequest(h.db, h.org.owner, ref);
    expect(await getAutomation(h.db, h.org.viewer, { automationId: on.id })).toMatchObject({
      state: 'draft',
      invalidatedReason: 'edited',
    });
  });
});
