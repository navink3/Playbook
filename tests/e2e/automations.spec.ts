/**
 * WP-32 browser tests: the automation screens. An owner builds an automation by hand with the
 * step editor, tests it, has it approved by a colleague, switches it on, runs it and reads the
 * run record; there is no way to run one before approval; a run waiting at an approval step
 * appears in the approver's inbox and carries on once approved; a failed run shows the failing
 * step and why.
 *
 * Runs are queued by the screens and taken to the end here by the worker's runner (the WP-30
 * steps and step services, as apps/worker registers them), in this test process. Set-up the
 * screens do not cover (a colleague joining, automations for the later tests) is made through
 * @hub/core as the people signed in in each browser.
 */
import { createRequire } from 'node:module';
import { test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  builtInStepExecutors,
  createRunner,
  createStepServices,
  type AnyStepExecutor,
} from '@hub/automation';
import { findBannedTerms, type Actor, type AutomationSpec } from '@hub/contracts';
import {
  acceptInvitation,
  activateAutomation,
  appDatabase,
  approveAutomation,
  createAutomation,
  ensureBrain,
  getAutomation,
  getRun,
  getSignedInPerson,
  inviteMember,
  startRun,
  stopJobQueue,
  testRunAutomation,
} from '@hub/core';
import { actorOf, expect, run, signUpWithOrganisation, visit } from './history-fixtures.js';

/** A unique address: Mailpit and the database are shared with other runs and other agents. */
function address(label: string): string {
  return `wp32-e2e-${label}-${run}@example.test`;
}

const runner = createRunner({
  executors: builtInStepExecutors() as AnyStepExecutor[],
  createServices: (db, actor, record) => createStepServices(db, actor, record),
});

test.afterAll(async () => {
  await stopJobQueue(appDatabase());
});

/** Takes a run as far as it goes, as the worker would, and says where it stopped. */
async function advance(orgId: string, runId: string): Promise<string> {
  return (await runner.advance(appDatabase(), { orgId, runId })).outcome;
}

/** The run id of the run screen the browser is on. */
function runIdOf(page: Page): string {
  const match = /\/runs\/([0-9a-f-]{36})/.exec(page.url());
  if (!match) throw new Error(`Not on a run screen: ${page.url()}`);
  return match[1]!;
}

async function cookieOf(context: BrowserContext): Promise<string> {
  return (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
}

interface Person {
  context: BrowserContext;
  page: Page;
  actor: Actor;
}

/** The owner of a new organisation, signed up through the screens. */
async function owner(browser: Browser, name: string, label: string, organisation: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signUpWithOrganisation(page, name, address(label), organisation);
  return { context, page, actor: await actorOf(context) } satisfies Person;
}

/** A colleague who joins the owner's organisation as an approver. */
async function approver(browser: Browser, of: Actor, name: string, label: string): Promise<Person> {
  const email = address(label);
  const context = await browser.newContext();
  const page = await context.newPage();
  await signUpWithOrganisation(page, name, email, `${name} home ${run}`);
  const invitation = await inviteMember(appDatabase(), of, {
    organizationId: of.orgId,
    email,
    role: 'approver',
  });
  const person = await getSignedInPerson(new Headers({ cookie: await cookieOf(context) }));
  await acceptInvitation(
    appDatabase(),
    { kind: 'user', id: person!.userId, sessionToken: person!.sessionToken },
    { invitationId: invitation.id },
  );
  const actor = await actorOf(context);
  expect(actor.orgId).toBe(of.orgId);
  return { context, page, actor };
}

async function productText(page: Page): Promise<string> {
  return page.evaluate(() => {
    type Node = {
      querySelectorAll(selector: string): Iterable<Node>;
      remove(): void;
      cloneNode(deep: boolean): Node;
      getAttribute(name: string): string | null;
      textContent: string | null;
    };
    const document = (globalThis as unknown as { document: { body: Node } }).document;
    const clone = document.body.cloneNode(true);
    for (const n of clone.querySelectorAll('[data-user-content], script, style, template'))
      n.remove();
    const attributes: string[] = [];
    for (const n of clone.querySelectorAll('[aria-label], [title], [placeholder], [alt]'))
      for (const name of ['aria-label', 'title', 'placeholder', 'alt']) {
        const value = n.getAttribute(name);
        if (value) attributes.push(value);
      }
    return `${clone.textContent ?? ''}\n${attributes.join('\n')}`;
  });
}

async function axeViolations(page: Page) {
  const require = createRequire(import.meta.url);
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const browser = globalThis as unknown as {
      axe: { run: (context: unknown) => Promise<unknown> };
      document: unknown;
    };
    const result = (await browser.axe.run(browser.document)) as {
      violations: { id: string; help: string; nodes: { target: string[] }[] }[];
    };
    return result.violations.map((v) => ({
      id: v.id,
      help: v.help,
      targets: v.nodes.map((n) => n.target.join(' ')),
    }));
  });
}

/** Product text has no banned word, and the screen passes the accessibility checks. */
async function screenIsClean(page: Page) {
  await page.waitForLoadState('networkidle');
  expect(findBannedTerms(await productText(page))).toEqual([]);
  expect(await axeViolations(page)).toEqual([]);
}

/** A step card in the editor, by its legend ("Step 2: Apply rules"). */
function stepCard(page: Page, legend: string) {
  return page.getByRole('group', { name: legend, exact: true });
}

/** Adds a step of a kind at the end of the workflow. */
async function addStep(page: Page, kind: string) {
  await page.getByLabel('Kind of step', { exact: true }).selectOption({ label: kind });
  await page.getByRole('button', { name: 'Add the step' }).click();
}

/** Built by an owner through core, tested, approved by the approver and switched on. */
async function activeAutomation(
  builder: Actor,
  approverActor: Actor,
  spec: AutomationSpec,
): Promise<string> {
  const db = appDatabase();
  const brain = await ensureBrain(db, builder);
  const created = await createAutomation(db, builder, {
    repositoryId: brain.id,
    name: spec.name,
    spec,
  });
  const tested = await testRunAutomation(db, builder, { automationId: created.id });
  expect(await advance(builder.orgId, tested.id)).toBe('succeeded');
  await approveAutomation(db, approverActor, { automationId: created.id });
  await activateAutomation(db, approverActor, { automationId: created.id });
  return created.id;
}

test('1. Build by hand, test, approve, activate, run, read the run record', async ({ browser }) => {
  test.setTimeout(600_000);
  const builder = await owner(browser, 'Olive Owner', 'owner-1', `Kestrel Freight ${run}`);
  const checker = await approver(browser, builder.actor, 'Abe Approver', 'approver-1');
  const page = builder.page;

  // The owner builds the automation in the step editor.
  await visit(page, '/automations');
  await expect(page.getByRole('heading', { level: 1, name: 'Automations' })).toBeVisible();
  await expect(page.getByText('No automations yet')).toBeVisible();
  await screenIsClean(page);
  await page.getByRole('link', { name: 'New automation' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'New automation' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Automation name').fill('Invoice VAT check');
  await page
    .getByLabel('What it is for')
    .fill('Works out the VAT on an invoice and who signs it off.');

  await page.getByRole('button', { name: 'Add an input' }).click();
  const input = page.getByRole('group', { name: /^Input 1/ });
  await input.getByRole('textbox', { name: 'Name', exact: true }).fill('Invoice total');
  await expect(input.getByRole('textbox', { name: 'Name in formulas', exact: true })).toHaveValue(
    'invoiceTotal',
  );
  await expect(input.getByLabel('Comes from')).toHaveValue('run-input');

  await addStep(page, 'Calculate');
  const vat = stepCard(page, 'Step 1: Calculate');
  await vat.getByRole('textbox', { name: 'Name', exact: true }).fill('Work out the VAT');
  await vat.getByRole('textbox', { name: 'Name in formulas', exact: true }).fill('vat');
  await vat
    .getByRole('textbox', { name: 'Formula', exact: true })
    .fill('inputs.invoiceTotal * 0.2');

  await addStep(page, 'Apply rules');
  const signOff = stepCard(page, 'Step 2: Apply rules');
  await signOff.getByRole('textbox', { name: 'Name', exact: true }).fill('Decide who signs off');
  await signOff.getByRole('textbox', { name: 'Name in formulas', exact: true }).fill('signOff');
  await signOff.getByLabel('Rule 1: name').fill('Large invoice');
  await signOff.getByLabel('Rule 1: condition').fill('inputs.invoiceTotal > 1000');
  await signOff
    .getByRole('textbox', { name: 'Rule 1: result', exact: true })
    .fill('Finance director');
  await signOff.getByLabel('Give a result when no rule holds').check();
  await signOff
    .getByRole('textbox', { name: 'Result when no rule holds', exact: true })
    .fill('Team lead');

  await addStep(page, 'Notify');
  const tell = stepCard(page, 'Step 3: Notify');
  await tell.getByRole('textbox', { name: 'Name', exact: true }).fill('Tell the owners');
  await expect(tell.getByRole('checkbox', { name: 'Owners' })).toBeChecked();
  await tell.getByLabel('Message is').selectOption({ label: 'Worked out with a formula' });
  await tell
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('"VAT due: " & $string(steps.vat.output) & ". Signed off by: " & steps.signOff.output');
  await screenIsClean(page);

  await page.getByRole('button', { name: 'Save the automation' }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}\?created=1$/);
  const automationId = /\/automations\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await expect(page.getByRole('heading', { level: 1, name: 'Invoice VAT check' })).toBeVisible();
  await expect(page.getByText(/^Saved as a draft/)).toBeVisible();
  await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();

  // The visual workflow, with a plain-language explanation of each step.
  const diagram = page.getByTestId('workflow-diagram');
  await expect(diagram).toContainText('Work out the VAT');
  await expect(diagram).toContainText('Decide who signs off');
  await expect(diagram).toContainText('Tell the owners');
  const steps = page.getByRole('list', { name: 'Step by step' });
  await expect(steps.getByRole('listitem')).toHaveCount(3);
  await expect(steps.getByRole('listitem').nth(0)).toContainText('Calculate');
  await expect(steps.getByRole('listitem').nth(1)).toContainText('Apply rules');
  await expect(steps.getByRole('listitem').nth(2)).toContainText('Notify');
  // Step kinds are named in screen words, never by their internal names.
  expect(await steps.innerText()).not.toMatch(/\b(read-data|ai-task|connector-tool|for-each)\b/);
  await expect(page.locator('p', { hasText: 'Runs when someone starts it.' })).toBeVisible();
  // Not approved: nothing runs it for real.
  await expect(page.getByRole('button', { name: 'Run now' })).toHaveCount(0);
  await screenIsClean(page);

  // A test run, with results per step.
  await page.getByLabel('Invoice total').fill('1500');
  await page.getByRole('button', { name: 'Run a test' }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}\?started=1$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Test run of Invoice VAT check' }),
  ).toBeVisible();
  const testRunId = runIdOf(page);
  await expect(page.getByText('This page updates by itself as each step completes.')).toBeVisible();
  expect(await advance(builder.actor.orgId, testRunId)).toBe('succeeded');
  // No reload: the record updates by itself while the run is in progress, then stops.
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText('This page updates by itself', { exact: false })).toHaveCount(0);
  const ran = page.getByRole('list', { name: 'Steps as they ran' });
  await expect(ran.getByRole('listitem')).toHaveCount(3);
  await expect(ran.getByRole('listitem').nth(0)).toContainText('Work out the VAT');
  await expect(ran.getByRole('listitem').nth(0)).toContainText('300');
  await expect(ran.getByRole('listitem').nth(0)).toContainText('invoiceTotal: 1,500');
  await expect(ran.getByRole('listitem').nth(1)).toContainText('("Large invoice") applied');
  await expect(ran.getByRole('listitem').nth(1)).toContainText('Finance director');
  await expect(ran.getByRole('listitem').nth(2)).toContainText('Simulated in a test run');
  await expect(ran.getByRole('listitem').nth(2)).toContainText('Test run: would');
  await screenIsClean(page);

  // Ready for approval; its builder cannot approve it.
  await visit(page, `/automations/${automationId}`);
  await expect(page.getByText('Ready for approval', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/You built or changed this automation/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Run now' })).toHaveCount(0);

  // The approver approves and switches it on.
  const apage = checker.page;
  await visit(apage, `/automations/${automationId}`);
  await expect(apage.getByRole('heading', { level: 1, name: 'Invoice VAT check' })).toBeVisible();
  await expect(apage.getByRole('button', { name: 'Run now' })).toHaveCount(0);
  await apage.waitForLoadState('networkidle');
  await apage.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(apage.getByText('Approved. It can be switched on now.')).toBeVisible();
  await expect(apage.getByRole('button', { name: 'Run now' })).toHaveCount(0);
  await apage.getByRole('button', { name: 'Switch on' }).click();
  await expect(apage.getByText('Switched on. It now runs as approved.')).toBeVisible();
  await expect(apage.getByText('Active', { exact: true }).first()).toBeVisible();

  // The owner runs it.
  await visit(page, `/automations/${automationId}`);
  await expect(page.getByText('Active', { exact: true }).first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  const runForm = page
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Run now' }) });
  await runForm.getByLabel('Invoice total').fill('800');
  await runForm.getByRole('button', { name: 'Run now' }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}\?started=1$/);
  const liveRunId = runIdOf(page);
  expect(await advance(builder.actor.orgId, liveRunId)).toBe('succeeded');

  // The run record: inputs, outputs, decisions, who started and approved it, and the versions.
  await page.reload();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Live run of Invoice VAT check' }),
  ).toBeVisible();
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
  const record = page.getByRole('complementary', { name: 'About this run' });
  await expect(record).toContainText('Started by hand');
  await expect(record).toContainText('Olive Owner');
  await expect(record).toContainText(/Workflow approved by\s*Abe Approver/);
  await expect(record.getByRole('link', { name: /^Version [0-9a-f]{8}$/ }).first()).toBeVisible();
  const liveSteps = page.getByRole('list', { name: 'Steps as they ran' });
  await expect(liveSteps.getByRole('listitem').nth(0)).toContainText('invoiceTotal: 800');
  await expect(liveSteps.getByRole('listitem').nth(0)).toContainText('160');
  await expect(liveSteps.getByRole('listitem').nth(1)).toContainText('the default result was used');
  await expect(liveSteps.getByRole('listitem').nth(1)).toContainText('Team lead');
  await expect(liveSteps.getByRole('listitem').nth(2)).toContainText('Completed');
  await screenIsClean(page);
  const stored = await getRun(appDatabase(), builder.actor, { runId: liveRunId });
  expect(stored).toMatchObject({
    mode: 'live',
    status: 'succeeded',
    startedBy: { id: builder.actor.id },
  });

  // The runs appear on the automation, and the list shows its last run.
  await visit(page, `/automations/${automationId}`);
  await expect(page.getByRole('link', { name: /^Version [0-9a-f]{8}$/ }).first()).toBeVisible();
  await expect(page.getByText('Approved version', { exact: true })).toBeVisible();
  await visit(page, '/automations');
  const row = page.getByRole('row').filter({ hasText: 'Invoice VAT check' });
  await expect(row).toContainText('Active');
  await expect(row).toContainText('Completed');
  await screenIsClean(page);
  await checker.context.close();
  await builder.context.close();
});

test('2. No "run" action exists before approval', async ({ browser }) => {
  test.setTimeout(300_000);
  const builder = await owner(browser, 'Nora Owner', 'owner-2', `Plover Mills ${run}`);
  const checker = await approver(browser, builder.actor, 'Ned Approver', 'approver-2');
  const db = appDatabase();
  const brain = await ensureBrain(db, builder.actor);
  const created = await createAutomation(db, builder.actor, {
    repositoryId: brain.id,
    name: 'Monthly stock count',
    spec: {
      specVersion: 1,
      name: 'Monthly stock count',
      trigger: { kind: 'manual' },
      inputs: [],
      steps: [
        {
          id: 'count',
          kind: 'calculate',
          label: 'Count the stock',
          config: { expression: '40 + 2' },
        },
      ],
    },
  });
  const path = `/automations/${created.id}`;
  const noRunAction = async (page: Page, state: string) => {
    await visit(page, path);
    await expect(page.getByText(state, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run now' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Run now' })).toHaveCount(0);
  };

  // A draft: a test run is offered, never a real one, to the owner or the approver.
  await noRunAction(builder.page, 'Draft');
  await expect(builder.page.getByRole('button', { name: 'Run a test' })).toBeVisible();
  await expect(builder.page.getByRole('button', { name: 'Switch on' })).toHaveCount(0);
  await screenIsClean(builder.page);
  await noRunAction(checker.page, 'Draft');
  await expect(checker.page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);

  // Tested, then approved: still no run, until it is switched on.
  const tested = await testRunAutomation(db, builder.actor, { automationId: created.id });
  expect(await advance(builder.actor.orgId, tested.id)).toBe('succeeded');
  await noRunAction(checker.page, 'Ready for approval');
  await expect(checker.page.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
  await approveAutomation(db, checker.actor, { automationId: created.id });
  await noRunAction(builder.page, 'Approved');
  await expect(builder.page.getByRole('button', { name: 'Switch on' })).toBeVisible();
  await noRunAction(checker.page, 'Approved');

  // Switched on, it can be run; the list itself never offers a run.
  await activateAutomation(db, checker.actor, { automationId: created.id });
  await visit(builder.page, path);
  await expect(builder.page.getByRole('button', { name: 'Run now' })).toBeVisible();
  await visit(builder.page, '/automations');
  await expect(
    builder.page.getByRole('row').filter({ hasText: 'Monthly stock count' }),
  ).toContainText('Active');
  await expect(builder.page.getByRole('button', { name: 'Run now' })).toHaveCount(0);

  // The organisation's pause switch: the approver may not use it; with it on, nothing runs and
  // the automation says why; turned off, the automation is as it was.
  await visit(checker.page, '/automations');
  await expect(
    checker.page.getByText('Only owners and admins use the pause switch.'),
  ).toBeVisible();
  const opage = builder.page;
  await opage.waitForLoadState('networkidle');
  await opage.getByRole('button', { name: 'Pause all automations' }).click();
  await expect(opage.getByText('All automations are paused.')).toBeVisible();
  await expect(opage.getByRole('row').filter({ hasText: 'Monthly stock count' })).toContainText(
    'Paused for the organisation',
  );
  await visit(opage, path);
  await expect(opage.getByText('Why it is paused')).toBeVisible();
  await expect(
    opage.getByText(/The organisation's automations are paused\. It keeps its own state/),
  ).toBeVisible();
  await expect(opage.getByRole('button', { name: 'Run now' })).toHaveCount(0);
  await screenIsClean(opage);
  await visit(opage, '/automations');
  await opage.waitForLoadState('networkidle');
  await opage.getByRole('button', { name: 'Resume all automations' }).click();
  await expect(opage.getByText('Automations that are switched on are running.')).toBeVisible();
  await visit(opage, path);
  await expect(opage.getByText('Active', { exact: true }).first()).toBeVisible();
  await expect(opage.getByRole('button', { name: 'Run now' })).toBeVisible();

  // Its name and description change without touching the workflow (change request 039): it
  // stays switched on and can still be run.
  await opage.getByRole('link', { name: 'Change the name or description' }).click();
  await expect(
    opage.getByRole('heading', { level: 1, name: 'Name and description' }),
  ).toBeVisible();
  const details = opage.getByRole('form', { name: 'Name and description' });
  await expect(details.getByLabel('Name')).toHaveValue('Monthly stock count');
  await screenIsClean(opage);
  await details.getByLabel('Name').fill('');
  await details.getByRole('button', { name: 'Save' }).click();
  await expect(details.getByText('Give the automation a name.')).toBeVisible();
  await details.getByLabel('Name').fill('Monthly warehouse stock count');
  await details.getByLabel('Description').fill('Counts the stock in every warehouse.');
  await details.getByRole('button', { name: 'Save' }).click();
  await expect(
    opage.getByRole('heading', { level: 1, name: 'Monthly warehouse stock count' }),
  ).toBeVisible();
  await expect(
    opage.getByText('The name and description are saved.', { exact: false }),
  ).toBeVisible();
  await expect(opage.getByText('Counts the stock in every warehouse.').first()).toBeVisible();
  await expect(opage.getByText('Active', { exact: true }).first()).toBeVisible();
  await expect(opage.getByRole('button', { name: 'Run now' })).toBeVisible();
  await screenIsClean(opage);
  await checker.context.close();
  await builder.context.close();
});

test('3. A waiting approval appears in the inbox and resumes the run when approved', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const builder = await owner(browser, 'Petra Owner', 'owner-3', `Heron Supplies ${run}`);
  const checker = await approver(browser, builder.actor, 'Quinn Approver', 'approver-3');
  const automationId = await activeAutomation(builder.actor, checker.actor, {
    specVersion: 1,
    name: 'Supplier payment run',
    trigger: { kind: 'manual' },
    inputs: [],
    steps: [
      {
        id: 'total',
        kind: 'calculate',
        label: 'Add up the payments',
        config: { expression: '4200 + 800' },
      },
      {
        id: 'ask',
        kind: 'approval',
        label: 'Ask finance to approve',
        config: {
          approvers: { roles: ['approver'] },
          message: 'Approve this week’s supplier payment run.',
          show: { total: { expr: 'steps.total.output' } },
          covers: ['tell'],
        },
      },
      {
        id: 'tell',
        kind: 'notify',
        label: 'Tell the owners it is approved',
        config: { recipients: { roles: ['owner'] }, message: 'The payment run is approved.' },
      },
    ],
  });

  // The owner starts a run; it stops at the approval step.
  const page = builder.page;
  await visit(page, `/automations/${automationId}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Run now' }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}\?started=1$/);
  const runId = runIdOf(page);
  expect(await advance(builder.actor.orgId, runId)).toBe('waiting-for-approval');
  await page.reload();
  await expect(page.getByText('Waiting for an approval.')).toBeVisible();

  // The approver finds it in the inbox, with what it shows and what approving allows.
  const apage = checker.page;
  await visit(apage, '/approvals');
  await expect(apage.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible();
  const waiting = apage
    .getByRole('list', { name: 'Waiting for your approval' })
    .getByRole('listitem')
    .filter({
      hasText: 'Supplier payment run',
    });
  await expect(waiting).toHaveCount(1);
  await expect(waiting).toContainText('Approve this week’s supplier payment run.');
  await expect(waiting).toContainText('5,000');
  await expect(waiting).toContainText('Tell the owners it is approved');
  await screenIsClean(apage);
  await waiting.getByLabel('Comment on Supplier payment run').fill('Checked against the ledger.');
  await waiting.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(apage.getByText('Approved. The run carries on.')).toBeVisible();

  // The run carries on to the end, with the approver and their comment in the record.
  expect(await advance(builder.actor.orgId, runId)).toBe('succeeded');
  await page.reload();
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
  const ask = page
    .getByRole('list', { name: 'Steps as they ran' })
    .getByRole('listitem')
    .filter({ hasText: 'Ask finance to approve' })
    .last();
  await expect(ask).toContainText('Approved by');
  await expect(ask).toContainText('Quinn Approver');
  await expect(ask).toContainText('Checked against the ledger.');
  await expect(
    page
      .getByRole('list', { name: 'Steps as they ran' })
      .getByRole('listitem')
      .filter({ hasText: 'Tell the owners it is approved' }),
  ).toContainText('Completed');
  await screenIsClean(page);

  // Nothing is waiting any more.
  await visit(apage, '/approvals');
  await expect(apage.getByText('Nothing is waiting for your approval')).toBeVisible();
  await checker.context.close();
  await builder.context.close();
});

test('4. A failed run shows the failing step and reason', async ({ browser }) => {
  test.setTimeout(300_000);
  const builder = await owner(browser, 'Rosa Owner', 'owner-4', `Curlew Bakery ${run}`);
  const db = appDatabase();
  const brain = await ensureBrain(db, builder.actor);
  const created = await createAutomation(db, builder.actor, {
    repositoryId: brain.id,
    name: 'Discount sign-off',
    spec: {
      specVersion: 1,
      name: 'Discount sign-off',
      trigger: { kind: 'manual' },
      inputs: [
        {
          key: 'discount',
          label: 'Discount asked for',
          kind: 'number',
          binding: { kind: 'run-input' },
        },
      ],
      steps: [
        {
          id: 'level',
          kind: 'rule',
          label: 'Decide who signs it off',
          config: {
            rules: [
              {
                when: 'inputs.discount > 20',
                output: 'Managing director',
                label: 'Large discount',
              },
            ],
          },
        },
        {
          id: 'tell',
          kind: 'notify',
          label: 'Tell the owners',
          config: { recipients: { roles: ['owner'] }, message: { expr: 'steps.level.output' } },
        },
      ],
    },
  });

  // A test run with a discount no rule covers.
  const page = builder.page;
  await visit(page, `/automations/${created.id}`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Discount asked for').fill('5');
  await page.getByRole('button', { name: 'Run a test' }).click();
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}\?started=1$/);
  const runId = runIdOf(page);
  expect(await advance(builder.actor.orgId, runId)).toBe('failed');

  // The run record says which step failed and why; the steps after it did not run.
  await page.reload();
  await expect(page.getByText('Failed', { exact: true }).first()).toBeVisible();
  const reason = 'None of the 1 rules applied, and this step has no default result.';
  await expect(page.getByText('This run failed.')).toBeVisible();
  await expect(
    page.getByText(`Decide who signs it off: Some information is missing or not valid. ${reason}`),
  ).toBeVisible();
  const failed = page
    .getByRole('list', { name: 'Steps as they ran' })
    .getByRole('listitem')
    .filter({ hasText: 'Decide who signs it off' });
  await expect(failed).toContainText('Failed');
  await expect(failed).toContainText('Why it failed');
  await expect(failed).toContainText(reason);
  await expect(
    page
      .getByRole('list', { name: 'Steps as they ran' })
      .getByRole('listitem')
      .filter({ hasText: 'Tell the owners' }),
  ).toHaveCount(0);
  await screenIsClean(page);

  // The automation's runs and the list show the failure too.
  await visit(page, `/automations/${created.id}`);
  const runRow = page.getByRole('row').filter({ hasText: 'Test run' });
  await expect(runRow).toContainText('Failed');
  await expect(runRow).toContainText('Decide who signs it off: Some information is missing');
  await expect(runRow).toContainText(reason);
  await visit(page, '/automations');
  const attention = page.getByRole('list', { name: 'Automations that need attention' });
  await expect(attention).toContainText('Discount sign-off');
  await expect(attention).toContainText('Its last run failed');
  await screenIsClean(page);
  expect((await getAutomation(db, builder.actor, { automationId: created.id })).state).toBe(
    'draft',
  );
  await builder.context.close();
});

test('5. Progress: live runs are counted and charted, and a goal is set without touching the approval', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const builder = await owner(browser, 'Ines Owner', 'owner-5', `Dunlin Joinery ${run}`);
  const colleague = await approver(browser, builder.actor, 'Omar Approver', 'approver-5');
  const db = appDatabase();
  const brain = await ensureBrain(db, builder.actor);
  const created = await createAutomation(db, builder.actor, {
    repositoryId: brain.id,
    name: 'Overdue invoices',
    spec: {
      specVersion: 1,
      name: 'Overdue invoices',
      trigger: { kind: 'manual' },
      inputs: [
        {
          key: 'overdue',
          label: 'Overdue invoices',
          kind: 'number',
          required: true,
          binding: { kind: 'run-input' },
        },
      ],
      steps: [
        {
          id: 'count',
          kind: 'calculate',
          // "Branch" is a word the Hub never uses on screen, but people may: their words are
          // marked as theirs (review after the plumbing, progress and scan, finding 10).
          label: 'Invoices overdue per branch',
          config: { expression: 'inputs.overdue', outputKind: 'number' },
        },
      ],
    },
  });
  const tested = await testRunAutomation(db, builder.actor, {
    automationId: created.id,
    inputs: { overdue: 40 },
  });
  expect(await advance(builder.actor.orgId, tested.id)).toBe('succeeded');
  await approveAutomation(db, colleague.actor, { automationId: created.id });
  await activateAutomation(db, colleague.actor, { automationId: created.id });
  for (const overdue of [12, 9]) {
    const live = await startRun(db, builder.actor, {
      automationId: created.id,
      mode: 'live',
      inputs: { overdue },
    });
    expect(await advance(builder.actor.orgId, live.id)).toBe('succeeded');
  }

  // The Progress screen counts the two live runs, never the test run.
  const page = builder.page;
  await visit(page, '/automations/progress');
  await expect(page.getByRole('heading', { level: 1, name: 'Progress' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'Overdue invoices' });
  await expect(row.getByText('2 runs: 2 succeeded')).toBeVisible();
  await expect(row.getByText('None set')).toBeVisible();
  await screenIsClean(page);

  // The automation's Progress section charts the numbers it worked out.
  await row.getByRole('link', { name: 'Overdue invoices' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Progress' })).toBeVisible();
  await expect(
    page.getByRole('img', { name: /^Invoices overdue per branch 2 values from .*, latest 9\.$/ }),
  ).toBeVisible();

  // A goal: down to 3 overdue invoices.
  await page.getByRole('link', { name: 'Set a goal' }).click();
  const form = page.getByRole('form', { name: 'Goal' });
  await form.getByLabel('Number to track').selectOption({ label: 'Invoices overdue per branch' });
  await form.getByLabel('Better when it is').selectOption('lower');
  await form.getByRole('textbox', { name: /^Target/ }).fill('3');
  await form.getByRole('button', { name: 'Save goal' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Goal saved.' })).toBeVisible();
  await expect(page.getByText('0% of the way').first()).toBeVisible();
  await expect(page.getByText('Started at 9. Now 9. Target 3, lower is better.')).toBeVisible();
  await expect(
    page.getByRole('img', { name: /^Invoices overdue per branch .*, latest 9, target 3\.$/ }),
  ).toBeVisible();
  await screenIsClean(page);

  // Setting a goal changed nothing about the automation itself.
  expect(await getAutomation(db, builder.actor, { automationId: created.id })).toMatchObject({
    state: 'active',
    changedSinceApproval: false,
  });

  await colleague.context.close();
  await builder.context.close();
});
