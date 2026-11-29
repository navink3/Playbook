/**
 * Validating as an actor, against real connections and grants in PostgreSQL. Organisations,
 * people and the connector catalogue are set up with the owner connection, as `npm run setup`
 * and sign-up would; everything under test runs as hub_app through the connector services.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, AutomationSpec, OrgRole, Step } from '@playbook/contracts';
import {
  createConnection,
  disconnectConnection,
  grantTools,
  seedCatalogue,
} from '@playbook/connectors';
import { createDatabase, type Database } from '@playbook/db';
import { createTestDatabase, type TestDatabase } from '@playbook/db/testing';
import { seedPlatformData } from '@playbook/ontology';
import { explain, loadToolAccess, requireValidSpec, validateSpecAsActor } from '../src/index.js';
import { PAYMENTS_APP, specWith, summarise } from './specs.js';

let tdb: TestDatabase;
let owner: pg.Pool;
let ownerConnection: ReturnType<typeof createDatabase>;
let appConnection: ReturnType<typeof createDatabase>;
let db: Database;

let ownerA: Actor;
let viewerA: Actor;
let ownerB: Actor;
let bankA: string;
let bankB: string;
let testAppA: string;

async function createOrganisation(name: string): Promise<string> {
  const id = randomUUID();
  await owner.query(`insert into organization (id, name, slug) values ($1, $2, $3)`, [
    id,
    name,
    `wp26-${id}`,
  ]);
  return id;
}

async function createMember(orgId: string, role: OrgRole): Promise<Actor> {
  const id = randomUUID();
  await owner.query(`insert into "user" (id, name, email) values ($1, $2, $3)`, [
    id,
    `Validator ${role}`,
    `${id}@example.test`,
  ]);
  await owner.query(`insert into member (organization_id, user_id, role) values ($1, $2, $3)`, [
    orgId,
    id,
    role,
  ]);
  return { kind: 'user', id, orgId };
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = new pg.Pool({ connectionString: tdb.ownerUrl, max: 2 });
  ownerConnection = createDatabase(tdb.ownerUrl, { max: 2 });
  await seedPlatformData(ownerConnection.db);
  await seedCatalogue(ownerConnection.db);
  await seedCatalogue(ownerConnection.db, [PAYMENTS_APP]);
  appConnection = createDatabase(tdb.appUrl, { max: 4 });
  db = appConnection.db;

  const orgA = await createOrganisation('Validator Bakery');
  const orgB = await createOrganisation('Validator Foundry');
  ownerA = await createMember(orgA, 'owner');
  viewerA = await createMember(orgA, 'viewer');
  ownerB = await createMember(orgB, 'owner');

  bankA = (
    await createConnection(db, ownerA, { connectorId: PAYMENTS_APP.id, name: 'Bakery bank' })
  ).connection.id;
  await grantTools(db, ownerA, { connectionId: bankA, toolIds: ['list-invoices', 'pay-supplier'] });
  testAppA = (
    await createConnection(db, ownerA, {
      connectorId: 'hub-test',
      name: 'Bakery test app',
      credentials: { apiKey: 'wp26-validator-key' },
    })
  ).connection.id;
  await grantTools(db, ownerA, { connectionId: testAppA, toolIds: ['list-records'] });
  bankB = (
    await createConnection(db, ownerB, { connectorId: PAYMENTS_APP.id, name: 'Foundry bank' })
  ).connection.id;
  await grantTools(db, ownerB, {
    connectionId: bankB,
    toolIds: ['list-invoices', 'tag-invoice', 'pay-supplier'],
  });
});

afterAll(async () => {
  await appConnection?.close();
  await ownerConnection?.close();
  await owner?.end();
  for (let attempt = 1; tdb; attempt += 1) {
    try {
      await tdb.drop();
      return;
    } catch (error) {
      if (attempt >= 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
});

function toolStep(
  id: string,
  connectionId: string,
  toolId: string,
  input: Record<string, unknown>,
): Step {
  return {
    id,
    kind: 'connector-tool',
    label: `Use ${toolId}`,
    config: { connectionId, toolId, input },
  } as Step;
}

function paymentSpec(bank: string): AutomationSpec {
  const spec = specWith([
    {
      id: 'approve',
      kind: 'approval',
      label: 'Finance approves',
      config: { approvers: { roles: ['approver'] }, message: 'Pay?', covers: ['pay'] },
    },
    toolStep('pay', bank, 'pay-supplier', {
      supplier: 'Flour Ltd',
      amount: { expr: 'inputs.revenue' },
    }),
  ]);
  return spec;
}

describe('validate as an actor', () => {
  it('accepts app actions the organisation has connected and allowed, with their real risk', async () => {
    const spec = paymentSpec(bankA);
    spec.inputs.push({
      key: 'records',
      label: 'Records',
      kind: 'list',
      binding: {
        kind: 'connector-tool',
        connectionId: testAppA,
        toolId: 'list-records',
        input: { limit: 5 },
      },
    });
    const result = await validateSpecAsActor(db, ownerA, spec);
    expect(summarise(result.issues)).toEqual([]);
    const validated = requireValidSpec(result);
    expect(validated.steps.get('pay')).toMatchObject({
      risk: 'consequential',
      approvedBy: ['approve'],
    });

    // The consequential action from the connector needs its approval.
    const unapproved = specWith([
      toolStep('pay', bankA, 'pay-supplier', { supplier: 'x', amount: 1 }),
    ]);
    const refused = await validateSpecAsActor(db, ownerA, unapproved);
    expect(refused.issues.map((i) => `${i.rule} ${i.stepId}`)).toEqual([
      'consequential-covered pay',
    ]);

    // Explanations name the real action and app.
    const tools = await loadToolAccess(db, ownerA);
    expect(explain(spec, { tools }).steps[1]!.explanation).toMatch(
      /^Uses "Pay a supplier" in Bakery bank\./,
    );
  });

  it('a tool the organisation cannot use is an error at that step, as each actor sees it', async () => {
    const spec = specWith([
      toolStep('tag', bankA, 'tag-invoice', { tag: 'checked' }),
      toolStep('foundry', bankB, 'list-invoices', {}),
      toolStep('made-up', bankA, 'refund-everyone', {}),
    ]);
    const asOwner = await validateSpecAsActor(db, ownerA, spec);
    expect(summarise(asOwner.issues)).toEqual([
      'tools-exist tag /steps/0/config/toolId: Step 1 ("Use tag-invoice") › Settings › App action: This is not valid. "Tag an invoice" in "Bakery bank" has not been allowed for automations. An owner or admin can allow it in Connected apps.',
      `tools-exist foundry /steps/1/config/connectionId: Step 2 ("Use list-invoices") › Settings › Connected app: This points at something that does not exist or cannot be used here. It is not one of your organisation's connected apps.`,
      'tools-exist made-up /steps/2/config/toolId: Step 3 ("Use refund-everyone") › Settings › App action: This points at something that does not exist or cannot be used here. "Bakery bank" has no action "refund-everyone".',
    ]);
    // Nothing about the other organisation's connection is told.
    expect(JSON.stringify(asOwner.issues)).not.toContain('Foundry');

    // A viewer sees the same connections, and so the same problems.
    const asViewer = await validateSpecAsActor(db, viewerA, spec);
    expect(asViewer.issues).toEqual(asOwner.issues);

    // The other organisation can use its own connection, and not this one's.
    const asOther = await validateSpecAsActor(db, ownerB, spec);
    expect(asOther.issues.map((i) => `${i.stepId} ${i.field}`)).toEqual([
      'tag /steps/0/config/connectionId',
      'made-up /steps/2/config/connectionId',
    ]);
  });

  it('a disconnected app makes its steps errors, and a template is checked without tools', async () => {
    const spare = (
      await createConnection(db, ownerA, { connectorId: PAYMENTS_APP.id, name: 'Spare bank' })
    ).connection.id;
    await grantTools(db, ownerA, { connectionId: spare, toolIds: ['list-invoices'] });
    const spec = specWith([toolStep('list', spare, 'list-invoices', { limit: 1 })]);
    expect((await validateSpecAsActor(db, ownerA, spec)).ok).toBe(true);
    await disconnectConnection(db, ownerA, { connectionId: spare });
    const after = await validateSpecAsActor(db, ownerA, spec);
    expect(after.issues.map((i) => i.message)).toEqual([
      'Step 1 ("Use list-invoices") › Settings › Connected app: This is not valid. "Spare bank" is not connected. Connect it again first.',
    ]);

    const template = specWith([
      toolStep('pay', randomUUID(), 'pay-supplier', { supplier: 'x', amount: 1 }),
    ]);
    const asTemplate = await validateSpecAsActor(db, ownerA, template, { mode: 'template' });
    expect(asTemplate.issues.map((i) => i.rule)).toEqual(['consequential-covered']);
  });
});
