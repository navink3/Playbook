/**
 * WP-37 acceptance test 1: restore from a backup reproduces a repository, its history and a run
 * record (and the uploaded files).
 *
 * The source is a test database of its own (createTestDatabase, hub_test_*), filled through the
 * core services and the worker. It is backed up with scripts/backup.mjs and restored with
 * scripts/restore.mjs into a new database named hub_restore_test_*, which this test drops by its
 * exact name afterwards. The shared `hub` database is never opened.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  configureFileStorage,
  createDraft,
  createLocalFileStorage,
  createRelease,
  getRepository,
  getRun,
  listReleases,
  listVersions,
  publishDraft,
  putDraftEntry,
  readFileContent,
  saveVersion,
  startRun,
  stopJobQueue,
  uploadFile,
} from '@hub/core';
import { createDatabase } from '@hub/db';
import {
  calc,
  createRunnerHarness,
  eventually,
  script,
  spec,
  testExecutors,
  type Automation,
  type Organisation,
  type RunnerHarness,
} from '../../packages/automation/test/runner-fixtures.js';
import { startWorker } from '../../apps/worker/src/worker.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const run = randomBytes(5).toString('hex');
// Everything on disk stays inside this working copy, under the ignored storage folder.
const scratch = join(ROOT, 'storage', `wp37-restore-${run}`);
const sourceFiles = join(scratch, 'source-files');
const restoredFiles = join(scratch, 'restored-files');
const backups = join(scratch, 'backups');
const target = `hub_restore_test_${run}`;

let h: RunnerHarness;
let org: Organisation;
let automation: Automation;
let runId: string;
let fileId: string;
let restoredCreated = false;

const FILE_TEXT = 'Restore check: the supplier terms agreed in March.\n';

function node(script: string, args: string[]) {
  const result = spawnSync('node', [join(ROOT, 'scripts', script), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: process.env,
  });
  return { code: result.status, out: `${result.stdout}\n${result.stderr}` };
}

/** The views a person sees of the repository, its history, the run and the file. */
async function snapshot(db: RunnerHarness['db']) {
  const repository = await getRepository(db, org.viewer, { repositoryId: automation.repositoryId });
  const versions = await listVersions(db, org.viewer, {
    repositoryId: automation.repositoryId,
    mode: 'full',
  });
  const releases = await listReleases(db, org.viewer, { repositoryId: automation.repositoryId });
  const runView = await getRun(db, org.viewer, { runId });
  const file = await readFileContent(db, org.viewer, { fileId });
  return {
    repository,
    versions,
    releases,
    run: runView,
    file: { record: file.file, text: new TextDecoder().decode(file.bytes) },
  };
}

beforeAll(async () => {
  mkdirSync(sourceFiles, { recursive: true });
  configureFileStorage(createLocalFileStorage(sourceFiles));
  h = await createRunnerHarness();
  org = await h.organisation('WP-37 Restore Check Ltd');

  // A repository with history: the automation's first version, a release, a second entry and a
  // second release.
  automation = await h.automation(
    org,
    spec('WP-37 restore check', [
      calc('total', '20 + 22'),
      calc('double', 'steps.total.output * 2'),
    ]),
  );
  await createRelease(h.db, org.owner, { repositoryId: automation.repositoryId, version: '1.0' });
  const draft = await createDraft(h.db, org.editor, {
    repositoryId: automation.repositoryId,
    title: 'Second automation',
  });
  await putDraftEntry(h.db, org.editor, {
    repositoryId: automation.repositoryId,
    draftId: draft.id,
    entry: {
      typeId: 'hub.automation',
      data: {
        name: 'WP-37 second automation',
        spec: spec('WP-37 second automation', [calc('one', '1')]),
      },
    },
  });
  await saveVersion(h.db, org.editor, {
    repositoryId: automation.repositoryId,
    draftId: draft.id,
    message: 'Adds a second automation',
  });
  await publishDraft(h.db, org.owner, { repositoryId: automation.repositoryId, draftId: draft.id });
  await createRelease(h.db, org.owner, { repositoryId: automation.repositoryId, version: '1.1' });

  // An uploaded document.
  fileId = (
    await uploadFile(h.db, org.editor, {
      fileName: 'supplier-terms.txt',
      bytes: new TextEncoder().encode(FILE_TEXT),
    })
  ).id;

  // A finished run, carried out by the worker.
  const worker = await startWorker({
    db: h.db,
    executors: testExecutors(script()),
    keepAiGateway: true,
    work: { pollingIntervalSeconds: 0.5 },
  });
  try {
    runId = (await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' })).id;
    await eventually(async () => {
      const view = await getRun(h.db, org.viewer, { runId });
      return view.status === 'succeeded' ? view : null;
    }, 60_000);
  } finally {
    await worker.stop({ timeout: 5_000 });
  }
});

afterAll(async () => {
  configureFileStorage(null);
  if (restoredCreated) {
    // Drop only the database this test restored into, by its exact name.
    const admin = new pg.Client({ connectionString: h.tdb.ownerUrl });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${target} WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  }
  await h?.close();
  rmSync(scratch, { recursive: true, force: true });
});

describe('WP-37 backup and restore', () => {
  it('refuses to restore into the shared hub database or one that already exists', () => {
    const into = (name: string) =>
      node('restore.mjs', ['--from', backups, '--database', name, '--skip-files']);
    const hub = into('hub');
    expect(hub.code).toBe(1);
    expect(hub.out).toContain('Refusing to restore into "hub"');
    const postgres = into('postgres');
    expect(postgres.code).toBe(1);
    expect(postgres.out).toContain('Refusing to restore');
  });

  it('acceptance 1: restore from a backup reproduces a repository, its history and a run record', async () => {
    const before = await snapshot(h.db);
    expect(before.versions.length).toBeGreaterThanOrEqual(3);
    expect(before.releases.map((r) => r.version)).toEqual(['1.1', '1.0']);
    expect(before.run.status).toBe('succeeded');
    expect(before.run.steps.length).toBe(2);
    expect(before.file.text).toBe(FILE_TEXT);

    const backup = node('backup.mjs', [
      '--out',
      backups,
      '--database',
      h.tdb.name,
      '--storage',
      sourceFiles,
    ]);
    expect(backup.code, backup.out).toBe(0);
    const [folder] = readdirSync(backups);
    expect(folder).toMatch(new RegExp(`^hub-backup-${h.tdb.name}-`));
    const from = join(backups, folder!);
    for (const file of ['manifest.json', 'database.dump', 'files.tar.gz'])
      expect(existsSync(join(from, file))).toBe(true);

    // An existing database is refused, and left exactly as it was.
    const existing = node('restore.mjs', [
      '--from',
      from,
      '--database',
      h.tdb.name,
      '--storage',
      restoredFiles,
    ]);
    expect(existing.code).toBe(1);
    expect(existing.out).toContain('already exists');
    expect((await snapshot(h.db)).versions).toEqual(before.versions);

    const restore = node('restore.mjs', [
      '--from',
      from,
      '--database',
      target,
      '--storage',
      restoredFiles,
    ]);
    restoredCreated = restore.code === 0 || restore.out.includes(target);
    expect(restore.code, restore.out).toBe(0);
    expect(restore.out).toContain('Row-level security is on');

    // Read the restored copy as the application does: hub_app, under row-level security.
    const appUrl = new URL(h.tdb.appUrl);
    appUrl.pathname = `/${target}`;
    const restored = createDatabase(appUrl.toString(), { max: 2 });
    configureFileStorage(createLocalFileStorage(restoredFiles));
    try {
      const after = await snapshot(restored.db);
      expect(after.repository).toEqual(before.repository);
      expect(after.versions).toEqual(before.versions);
      expect(after.releases).toEqual(before.releases);
      expect(after.run).toEqual(before.run);
      expect(after.file).toEqual(before.file);
    } finally {
      await stopJobQueue(restored.db);
      await restored.close();
    }
  });
});
