/**
 * Fixtures for the database-backed step tests (WP-30). Organisations, people, automations and
 * runs are created with the owner connection (no service creates people, and WP-29 and WP-31
 * build the run and automation services alongside); everything under test runs as hub_app
 * through the core and connector services. Sign-in is pointed at the test database, so emails go
 * to each person's own address (unique per run) and arrive in Mailpit. Files are stored in a
 * temporary folder of the test's own.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { Actor, AutomationSpec, OrgRole, RunMode, SourceRef } from '@hub/contracts';
import { createConnection, grantTools, seedCatalogue } from '@hub/connectors';
import {
  closeIdentity,
  configureFileStorage,
  configureIdentity,
  createDataset,
  createLocalFileStorage,
  ensureBrain,
  publishDraft,
  putBrainEntry,
  saveVersion,
} from '@hub/core';
import { createDatabase, type Database } from '@hub/db';
import { createTestDatabase, type TestDatabase } from '@hub/db/testing';
import { seedPlatformData } from '@hub/ontology';

export const MAILPIT_URL = `http://${process.env.SMTP_HOST || 'localhost'}:8025`;
const RUN = randomBytes(4).toString('hex');

export type Person = Actor & { kind: 'user'; email: string };

export interface Organisation {
  id: string;
  name: string;
  owner: Person;
  admin: Person;
  approver: Person;
  editor: Person;
  viewer: Person;
}

export interface StepsHarness {
  tdb: TestDatabase;
  owner: pg.Pool;
  db: Database;
  bakery: Organisation;
  foundry: Organisation;
  /** The bakery's Company Brain repository and its "gross margin" fact. */
  brainId: string;
  marginFactId: string;
  /** The bakery's monthly sales dataset (version 1, valid). */
  datasetId: string;
  /** The bakery's test app connection, with list-records and create-record allowed. */
  connectionId: string;
  /** The bakery's test app connection with nothing allowed. */
  ungrantedConnectionId: string;
  /** An automation of the bakery, in its Company Brain. */
  automationId: string;
  /** A new run of the bakery's automation, started by the person. */
  createRun(mode: RunMode, startedBy?: Person): Promise<string>;
  /** Records a finished step on a run, with its sources, as the runner would. */
  recordStep(runId: string, stepId: string, sources: SourceRef[]): Promise<void>;
  /** Rows of a table for an organisation, read as the owner (no row-level security). */
  rows<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

/** A minimal spec, stored on runs (the steps under test are given to the executors directly). */
export const RUN_SPEC: AutomationSpec = {
  specVersion: 1,
  name: 'Monthly margin review',
  trigger: { kind: 'manual' },
  inputs: [],
  steps: [
    {
      id: 'note',
      kind: 'calculate',
      label: 'Note',
      config: { expression: '1' },
    },
  ],
};

export async function createStepsHarness(): Promise<StepsHarness> {
  const tdb = await createTestDatabase();
  const owner = new pg.Pool({ connectionString: tdb.ownerUrl, max: 2 });
  const ownerConnection = createDatabase(tdb.ownerUrl, { max: 2 });
  await seedPlatformData(ownerConnection.db);
  await seedCatalogue(ownerConnection.db);
  const app = createDatabase(tdb.appUrl, { max: 4 });
  const db = app.db;
  configureIdentity({
    authUrl: tdb.authUrl,
    appUrl: 'http://localhost:3000',
    secret: randomBytes(32).toString('base64'),
  });
  const storage = await mkdtemp(join(tmpdir(), 'wp30-steps-'));
  configureFileStorage(createLocalFileStorage(storage));

  async function person(orgId: string, role: OrgRole): Promise<Person> {
    const id = randomUUID();
    const email = `wp30-steps-${RUN}-${role}-${id.slice(0, 8)}@example.test`;
    await owner.query(`insert into "user" (id, name, email) values ($1, $2, $3)`, [
      id,
      `Steps ${role}`,
      email,
    ]);
    await owner.query(`insert into member (organization_id, user_id, role) values ($1, $2, $3)`, [
      orgId,
      id,
      role,
    ]);
    return { kind: 'user', id, orgId, email };
  }

  async function organisation(name: string): Promise<Organisation> {
    const id = randomUUID();
    await owner.query(`insert into organization (id, name, slug) values ($1, $2, $3)`, [
      id,
      name,
      `wp30-steps-${id}`,
    ]);
    return {
      id,
      name,
      owner: await person(id, 'owner'),
      admin: await person(id, 'admin'),
      approver: await person(id, 'approver'),
      editor: await person(id, 'editor'),
      viewer: await person(id, 'viewer'),
    };
  }

  const bakery = await organisation('WP-30 Steps Bakery');
  const foundry = await organisation('WP-30 Steps Foundry');

  // The bakery's Company Brain, with one fact.
  const brain = await ensureBrain(db, bakery.owner);
  const fact = await putBrainEntry(db, bakery.owner, {
    entry: {
      typeId: 'hub.company.fact',
      data: {
        name: 'Gross margin',
        statement: 'Our gross margin last year was 31%.',
        quantity: { value: 31, unit: 'percent' },
      },
    },
    provenance: {
      basis: 'verified-fact',
      sources: [{ kind: 'person', userId: bakery.owner.id, statedAt: new Date().toISOString() }],
    },
  });
  await saveVersion(db, bakery.owner, {
    repositoryId: brain.id,
    draftId: fact.draftId,
    message: 'Gross margin',
  });
  await publishDraft(db, bakery.owner, { repositoryId: brain.id, draftId: fact.draftId });

  const { dataset } = await createDataset(db, bakery.owner, {
    name: 'Monthly sales',
    fileName: 'sales.csv',
    bytes: Buffer.from('Month,Revenue\nJanuary,1200\nFebruary,900\nMarch,1500\n'),
  });

  const connectionId = (
    await createConnection(db, bakery.owner, {
      connectorId: 'hub-test',
      name: 'Bakery test app',
      credentials: { apiKey: 'wp30-steps-key' },
    })
  ).connection.id;
  await grantTools(db, bakery.owner, {
    connectionId,
    toolIds: ['list-records', 'create-record'],
  });
  const ungrantedConnectionId = (
    await createConnection(db, bakery.owner, {
      connectorId: 'hub-test',
      name: 'Bakery second test app',
      credentials: { apiKey: 'wp30-steps-key' },
    })
  ).connection.id;

  const automationId = randomUUID();
  await owner.query(
    `insert into automations (id, org_id, repository_id, entry_id, name, state, created_by_kind, created_by_id)
     values ($1, $2, $3, $4, 'Monthly margin review', 'active', 'user', $5)`,
    [automationId, bakery.id, brain.id, randomUUID(), bakery.editor.id],
  );

  return {
    tdb,
    owner,
    db,
    bakery,
    foundry,
    brainId: brain.id,
    marginFactId: fact.entryId,
    datasetId: dataset.id,
    connectionId,
    ungrantedConnectionId,
    automationId,
    async createRun(mode, startedBy = bakery.owner) {
      const id = randomUUID();
      await owner.query(
        `insert into automation_runs (id, org_id, automation_id, mode, spec_commit_id, spec_hash, spec,
                                      trigger, started_by_kind, started_by_id, status, started_at)
         values ($1, $2, $3, $4, 'commit-1', 'hash-1', $5, $6, 'user', $7, 'running', now())`,
        [
          id,
          bakery.id,
          automationId,
          mode,
          JSON.stringify(RUN_SPEC),
          JSON.stringify({ kind: mode === 'test' ? 'test' : 'manual' }),
          startedBy.id,
        ],
      );
      return id;
    },
    async recordStep(runId, stepId, sources) {
      await owner.query(
        `insert into automation_run_steps (run_id, org_id, step_id, status, record, started_at)
         values ($1, $2, $3, 'succeeded', $4, now())`,
        [
          runId,
          bakery.id,
          stepId,
          JSON.stringify({ stepId, attempt: 1, status: 'succeeded', sources }),
        ],
      );
    },
    async rows<T>(sql: string, params: unknown[] = []) {
      return (await owner.query(sql, params)).rows as T[];
    },
    async close() {
      await closeIdentity();
      configureFileStorage(null);
      await app.close();
      await ownerConnection.close();
      await owner.end();
      await rm(storage, { recursive: true, force: true });
      for (let attempt = 1; ; attempt += 1) {
        try {
          await tdb.drop();
          return;
        } catch (error) {
          if (attempt >= 10) throw error;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    },
  };
}

/** How many emails Mailpit holds for the address. */
export async function emailCount(address: string): Promise<number> {
  const response = await fetch(
    `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
  );
  const found = (await response.json()) as { messages: { To: { Address: string }[] }[] };
  return found.messages.filter((m) =>
    m.To.some((t) => t.Address.toLowerCase() === address.toLowerCase()),
  ).length;
}

/** A unique outside address for this run. */
export function outsideAddress(label: string): string {
  return `wp30-outside-${label}-${RUN}-${randomBytes(3).toString('hex')}@example.test`;
}
