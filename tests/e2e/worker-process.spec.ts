/**
 * A run is carried out by the worker started as its own process (`npm run worker`), with the same
 * settings as the browser tests' server (playwright.config.ts gives this process the browser-test
 * database; the worker inherits them and reads the rest from .env). Nothing in this test process
 * works the job queue: the screen queues the run, the worker takes it to the end, and the run
 * record on screen shows it completed. A schedule switched on is carried out by the worker at the
 * minute it names, with nobody starting it.
 *
 * The owner of Penrose Cooperage signs up through the screens; the colleague who approves and the
 * automation are made through @playbook/core as those people, as tests/e2e/automations.spec.ts does.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { test, type Page } from '@playwright/test';
import {
  acceptInvitation,
  activateAutomation,
  appDatabase,
  approveAutomation,
  createAutomation,
  ensureBrain,
  getRun,
  getSignedInPerson,
  inviteMember,
  listRuns,
  pauseAutomation,
  stopJobQueue,
  testRunAutomation,
} from '@playbook/core';
import { actorOf, expect, run, signUpWithOrganisation, visit } from './history-fixtures.js';

function address(label: string): string {
  return `wp36-worker-${label}-${run}@example.test`;
}

/** The worker, started as its own process group so it can be stopped with everything it runs. */
function startWorker(): { child: ChildProcess; output: () => string } {
  let output = '';
  const child = spawn('npm', ['run', 'worker'], {
    cwd: resolve(import.meta.dirname, '..', '..'),
    env: process.env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()));
  return { child, output: () => output };
}

async function stopWorker(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  process.kill(-child.pid, 'SIGTERM');
  await Promise.race([exited, new Promise((done) => setTimeout(done, 40_000))]);
  if (child.exitCode === null) process.kill(-child.pid, 'SIGKILL');
}

// A step that cannot find what it is looking for fails after a minute, rather than waiting for
// the whole test's time.
test.use({ actionTimeout: 60_000, navigationTimeout: 90_000 });

test.afterAll(async () => {
  await stopJobQueue(appDatabase());
});

function runIdOf(page: Page): string {
  const match = /\/runs\/([0-9a-f-]{36})/.exec(page.url());
  if (!match) throw new Error(`Not on a run screen: ${page.url()}`);
  return match[1]!;
}

test('a run is carried out by the worker started as its own process', async ({ browser }) => {
  test.setTimeout(1_200_000);
  const db = appDatabase();
  const context = await browser.newContext();
  const page = await context.newPage();
  await signUpWithOrganisation(page, 'Petra Penrose', address('owner'), `Penrose Cooperage ${run}`);
  const owner = await actorOf(context);

  // A colleague joins as an approver.
  const approverContext = await browser.newContext();
  const approverPage = await approverContext.newPage();
  const approverEmail = address('approver');
  await signUpWithOrganisation(approverPage, 'Abel Approver', approverEmail, `Abel's ${run}`);
  const invitation = await inviteMember(db, owner, {
    organizationId: owner.orgId,
    email: approverEmail,
    role: 'approver',
  });
  const cookie = (await approverContext.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const signedIn = await getSignedInPerson(new Headers({ cookie }));
  await acceptInvitation(
    db,
    { kind: 'user', id: signedIn!.userId, sessionToken: signedIn!.sessionToken },
    { invitationId: invitation.id },
  );
  const approver = await actorOf(approverContext);

  // An automation, approved and switched on. Its test run is not needed: an automation counts as
  // tested only after one, so it is carried out by the worker too.
  const brain = await ensureBrain(db, owner);
  const created = await createAutomation(db, owner, {
    repositoryId: brain.id,
    name: 'Barrel stock count',
    spec: {
      specVersion: 1,
      name: 'Barrel stock count',
      trigger: { kind: 'manual' },
      inputs: [],
      steps: [
        {
          id: 'count',
          kind: 'calculate',
          label: 'Count the barrels',
          config: { expression: '120 + 36' },
        },
      ],
    },
  });

  const worker = startWorker();
  try {
    await expect
      .poll(() => worker.output(), { timeout: 120_000, message: 'the worker starts' })
      .toContain('Playbook worker: working the automation queues.');

    // The test run, queued on screen, is carried out by the worker.
    await visit(page, `/automations/${created.id}`);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Run a test' }).click();
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}\?started=1$/);
    const testRunId = runIdOf(page);
    await expect
      .poll(async () => (await getRun(db, owner, { runId: testRunId })).status, {
        timeout: 120_000,
        message: `the worker carries out the test run\n${worker.output()}`,
      })
      .toBe('succeeded');

    await approveAutomation(db, approver, { automationId: created.id });
    await activateAutomation(db, approver, { automationId: created.id });

    // A live run, started on screen, carried out by the worker, shown completed on screen.
    await visit(page, `/automations/${created.id}`);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Run now' }).click();
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}\?started=1$/);
    const liveRunId = runIdOf(page);
    await expect
      .poll(async () => (await getRun(db, owner, { runId: liveRunId })).status, {
        timeout: 120_000,
        message: `the worker carries out the live run\n${worker.output()}`,
      })
      .toBe('succeeded');
    await page.reload();
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Steps as they ran' }).getByRole('listitem').first(),
    ).toContainText('156');
    expect(await getRun(db, owner, { runId: liveRunId })).toMatchObject({
      mode: 'live',
      startedBy: { id: owner.id },
    });

    // A schedule: switched on, it is carried out by the worker at the minute it names, with no
    // one starting it, and recorded as started by its schedule. Schedules run at most once an
    // hour, so it names a minute three minutes ahead (UTC, so no time zone moves it).
    const minute = new Date(Date.now() + 3 * 60_000).getUTCMinutes();
    const scheduled = await createAutomation(db, owner, {
      repositoryId: brain.id,
      name: 'Minute stock check',
      spec: {
        specVersion: 1,
        name: 'Minute stock check',
        trigger: { kind: 'schedule', cron: `${minute} * * * *`, timezone: 'UTC' },
        inputs: [],
        steps: [
          {
            id: 'check',
            kind: 'calculate',
            label: 'Check the stock',
            config: { expression: '40 + 2' },
          },
        ],
      },
    });
    const scheduledTest = await testRunAutomation(db, owner, { automationId: scheduled.id });
    await expect
      .poll(async () => (await getRun(db, owner, { runId: scheduledTest.id })).status, {
        timeout: 120_000,
        message: `the worker carries out the test run of the schedule\n${worker.output()}`,
      })
      .toBe('succeeded');
    await approveAutomation(db, approver, { automationId: scheduled.id });
    await activateAutomation(db, approver, { automationId: scheduled.id });
    let fired: Awaited<ReturnType<typeof listRuns>>['items'][number] | undefined;
    await expect
      .poll(
        async () => {
          const runs = await listRuns(db, owner, { automationId: scheduled.id, mode: 'live' });
          fired = runs.items.find((r) => r.trigger.kind === 'schedule' && r.status === 'succeeded');
          return !!fired;
        },
        { timeout: 360_000, message: `the schedule fires in the worker\n${worker.output()}` },
      )
      .toBe(true);
    expect(fired).toMatchObject({ mode: 'live', trigger: { kind: 'schedule' } });
    // Paused, it fires no more.
    await pauseAutomation(db, owner, { automationId: scheduled.id });
  } finally {
    await stopWorker(worker.child);
    await approverContext.close();
    await context.close();
  }
  expect(worker.output()).toContain('Playbook worker: stopped.');
});
