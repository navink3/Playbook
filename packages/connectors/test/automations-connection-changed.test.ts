/**
 * Change request 031 B: when a connection is disconnected, or a tool's permission is withdrawn,
 * every automation of the organisation that uses it goes back to draft ("needs approval again",
 * reason connection-changed) in the same transaction, and is audited. Automations are real
 * hub.automation entries written through the repository services, with an automations row set
 * up as the life cycle would leave it (approved and active).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_CONNECTOR_ID, type Actor, type AutomationSpec, type Step } from '@hub/contracts';
import {
  createDraft,
  createRepository,
  publishDraft,
  putDraftEntry,
  saveVersion,
  specHash,
} from '@hub/core';
import { createHarness, type Harness } from './fixtures.js';

let h: Harness;
let orgId: string;
let otherOrgId: string;
let owner: Actor;
let otherOwner: Actor;
let repositoryId: string;

beforeAll(async () => {
  h = await createHarness();
  orgId = await h.createOrganisation();
  otherOrgId = await h.createOrganisation();
  owner = await h.createMember(orgId, 'owner');
  otherOwner = await h.createMember(otherOrgId, 'owner');
  repositoryId = (await createRepository(h.db, owner, { name: 'Automations' })).id;
});

afterAll(async () => {
  await h?.close();
});

async function connect(actor: Actor, toolIds: string[]): Promise<string> {
  const { connection } = await h.services.createConnection(h.db, actor, {
    connectorId: TEST_CONNECTOR_ID,
    name: `Records ${randomUUID().slice(0, 6)}`,
    credentials: { apiKey: 'test-app-access-key' },
  });
  await h.services.grantTools(h.db, actor, { connectionId: connection.id, toolIds });
  return connection.id;
}

const spec = (name: string, steps: Step[], inputs: AutomationSpec['inputs'] = []) =>
  ({ specVersion: 1, name, trigger: { kind: 'manual' }, inputs, steps }) as AutomationSpec;

const writeRecord = (connectionId: string): Step =>
  ({
    id: 'write',
    kind: 'connector-tool',
    label: 'Record it',
    config: { connectionId, toolId: 'create-record', input: { title: 'Rent' } },
  }) as Step;

const readRecords = (connectionId: string): Step =>
  ({
    id: 'outer',
    kind: 'for-each',
    label: 'Each month',
    config: {
      items: '[1, 2]',
      maxItems: 2,
      as: 'month',
      steps: [
        {
          id: 'read',
          kind: 'read-data',
          label: 'Read the records',
          config: { source: { kind: 'connector-tool', connectionId, toolId: 'list-records' } },
        },
      ],
    },
  }) as Step;

/** An approved, active automation whose entry holds the spec. */
async function activeAutomation(workflow: AutomationSpec): Promise<string> {
  const draft = await createDraft(h.db, owner, { repositoryId, title: workflow.name });
  const put = await putDraftEntry(h.db, owner, {
    repositoryId,
    draftId: draft.id,
    entry: { typeId: 'hub.automation', data: { name: workflow.name, spec: workflow } },
  });
  await saveVersion(h.db, owner, { repositoryId, draftId: draft.id, message: workflow.name });
  const published = await publishDraft(h.db, owner, { repositoryId, draftId: draft.id });
  const id = randomUUID();
  await h.owner.query(
    `insert into automations (id, org_id, repository_id, entry_id, name, state,
       approved_commit_id, approved_spec_hash, approved_by, approved_at, activated_by,
       activated_at, created_by_kind, created_by_id)
     values ($1, $2, $3, $4, $5, 'active', $6, $7, $8, now(), $8, now(), 'user', $8)`,
    [
      id,
      orgId,
      repositoryId,
      put.entryId,
      workflow.name,
      published.version.id,
      specHash(workflow),
      owner.id,
    ],
  );
  return id;
}

async function state(id: string): Promise<{ state: string; invalidated_reason: string | null }> {
  const { rows } = await h.owner.query(
    `select state::text, invalidated_reason from automations where id = $1`,
    [id],
  );
  return rows[0];
}

describe('change request 031 B: a lost connection sends automations back to draft', () => {
  it('withdrawing a tool returns the automations using that tool; disconnecting returns every one using the connection', async () => {
    const records = await connect(owner, ['create-record', 'list-records']);
    const elsewhere = await connect(owner, ['create-record', 'list-records']);
    const writes = await activeAutomation(spec('Record the rent', [writeRecord(records)]));
    const reads = await activeAutomation(spec('Read the records', [readRecords(records)]));
    const asInput = await activeAutomation(
      spec(
        'Records as input',
        [
          {
            id: 'count',
            kind: 'calculate',
            label: 'Count them',
            config: { expression: '$count(inputs.rows)' },
          } as Step,
        ],
        [
          {
            key: 'rows',
            label: 'Rows',
            kind: 'table',
            binding: { kind: 'connector-tool', connectionId: records, toolId: 'list-records' },
          },
        ],
      ),
    );
    const other = await activeAutomation(spec('Elsewhere', [writeRecord(elsewhere)]));

    // Withdrawing permission for one tool: only the automation using that tool goes back.
    await h.services.grantTools(h.db, owner, { connectionId: records, toolIds: ['list-records'] });
    expect(await state(writes)).toEqual({
      state: 'draft',
      invalidated_reason: 'connection-changed',
    });
    for (const id of [reads, asInput, other])
      expect(await state(id)).toEqual({ state: 'active', invalidated_reason: null });

    // Changing nothing that is used (a new tool added) changes nothing.
    await h.services.updateConnection(h.db, owner, {
      connectionId: records,
      grantedToolIds: ['list-records', 'create-record'],
    });
    expect(await state(reads)).toEqual({ state: 'active', invalidated_reason: null });

    // Disconnecting: every automation using the connection, inside a for-each or as an input.
    await h.services.disconnectConnection(h.db, owner, { connectionId: records });
    for (const id of [reads, asInput])
      expect(await state(id)).toEqual({ state: 'draft', invalidated_reason: 'connection-changed' });
    expect(await state(other)).toEqual({ state: 'active', invalidated_reason: null });

    const audit = await h.auditRows({ action: 'automation.edit' });
    expect(
      audit
        .filter((r) => r.details.reason === 'connection-changed')
        .map((r) => ({ id: r.resource_id, actor: r.actor_id, from: r.details.from }))
        .sort((a, b) => String(a.id).localeCompare(String(b.id))),
    ).toEqual(
      [writes, reads, asInput]
        .map((id) => ({ id, actor: owner.id, from: 'active' }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
  });

  it("another organisation's connection changes never touch an organisation's automations", async () => {
    const mine = await connect(owner, ['create-record']);
    const kept = await activeAutomation(spec('Kept on', [writeRecord(mine)]));
    const theirs = await connect(otherOwner, ['create-record']);
    await h.services.disconnectConnection(h.db, otherOwner, { connectionId: theirs });
    expect(await state(kept)).toEqual({ state: 'active', invalidated_reason: null });
  });
});
