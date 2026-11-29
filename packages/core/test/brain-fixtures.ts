/**
 * Fixtures for the Company Brain tests, on the repository harness: fresh organisations, sources,
 * writing facts through the brain service and applying them, and company data (datasets and
 * connections) inserted with the owner connection, as their own services live elsewhere.
 */
import { randomUUID } from 'node:crypto';
import type { SourceRef } from '@playbook/contracts';
import {
  publishDraft,
  putBrainEntry,
  saveVersion,
  type BrainEntryInput,
  type PublishedDraft,
} from '../src/index.js';
import type { Organisation, Person, RepositoryHarness } from './repositories-fixtures.js';

/** A new organisation with one member per role, and no Company Brain yet. */
export async function freshOrganisation(h: RepositoryHarness): Promise<Organisation> {
  const id = await h.createOrganisation();
  return {
    id,
    owner: await h.createMember(id, 'owner'),
    admin: await h.createMember(id, 'admin'),
    approver: await h.createMember(id, 'approver'),
    editor: await h.createMember(id, 'editor'),
    viewer: await h.createMember(id, 'viewer'),
  };
}

/** The person as the source of what they typed in. */
export function stated(person: Person): SourceRef {
  return { kind: 'person', userId: person.id, statedAt: new Date().toISOString() };
}

export interface FactSpec {
  entryId?: string;
  typeId: string;
  data: Record<string, unknown>;
  provenance?: BrainEntryInput['provenance'];
}

/**
 * Writes facts through putBrainEntry into one draft (assumptions stated by the person unless
 * given), saves it and applies it to the main version.
 */
export async function writeBrain(
  h: RepositoryHarness,
  person: Person,
  facts: FactSpec[],
  message = 'Added company facts',
): Promise<PublishedDraft & { repositoryId: string; draftId: string; entryIds: string[] }> {
  let draftId: string | undefined;
  let repositoryId = '';
  const entryIds: string[] = [];
  for (const fact of facts) {
    const out = await putBrainEntry(h.db, person, {
      ...(draftId ? { draftId } : {}),
      ...(fact.entryId ? { entryId: fact.entryId } : {}),
      entry: { typeId: fact.typeId, data: fact.data },
      provenance: fact.provenance ?? { basis: 'assumption', sources: [stated(person)] },
    });
    draftId = out.draftId;
    repositoryId = out.repositoryId;
    entryIds.push(out.entryId);
  }
  await saveVersion(h.db, person, { repositoryId, draftId, message });
  const published = await publishDraft(h.db, person, { repositoryId, draftId });
  return { ...published, repositoryId, draftId: draftId!, entryIds };
}

export const profile = (name = 'Acme Ltd') => ({
  typeId: 'hub.company.profile',
  data: { name, description: `${name} makes widgets.`, industry: 'manufacturing.food-beverage' },
});
export const role = (name: string) => ({ typeId: 'hub.company.role', data: { name } });
export const system = (name: string, extra: Record<string, unknown> = {}) => ({
  typeId: 'hub.company.system',
  data: { name, systemKind: 'accounting', ...extra },
});
export const objective = (name: string) => ({ typeId: 'hub.company.objective', data: { name } });
export const relationship = (name: string, from: string, to: string, relationKind = 'uses') => ({
  typeId: 'hub.company.relationship',
  data: { name, from: { entryId: from }, to: { entryId: to }, relationKind },
});
export const metric = (name: string, source?: Record<string, unknown>) => ({
  typeId: 'hub.company.metric',
  data: {
    name,
    value: { value: 12, unit: 'percent' },
    asOf: '2026-10-31',
    ...(source ? { source } : {}),
  },
});

/** A dataset with one valid version holding these column keys, inserted as the owner. */
export async function insertDataset(
  h: RepositoryHarness,
  orgId: string,
  createdBy: string,
  columns: string[],
): Promise<string> {
  const id = randomUUID();
  await h.owner.query(
    `insert into datasets (id, org_id, name, current_version, created_by)
     values ($1, $2, 'Monthly sales', 1, $3)`,
    [id, orgId, createdBy],
  );
  await h.owner.query(
    `insert into dataset_versions (id, dataset_id, org_id, version, columns, row_count, status, created_by)
     values ($1, $2, $3, 1, $4, 0, 'valid', $5)`,
    [
      randomUUID(),
      id,
      orgId,
      JSON.stringify(columns.map((key) => ({ key, label: key, kind: 'number' }))),
      createdBy,
    ],
  );
  return id;
}

const CONNECTOR_ID = 'brain-test-app';

/** A connection to a test app whose definition has the tools list-records and create-record. */
export async function insertConnection(
  h: RepositoryHarness,
  orgId: string,
  createdBy: string,
): Promise<string> {
  await h.owner.query(
    `insert into connector_definitions (id, version, definition, status)
     values ($1, 1, $2, 'available') on conflict do nothing`,
    [
      CONNECTOR_ID,
      JSON.stringify({
        id: CONNECTOR_ID,
        version: 1,
        name: 'Brain test app',
        category: 'other',
        description: 'For the Company Brain tests.',
        status: 'available',
        tools: [{ id: 'list-records' }, { id: 'create-record' }],
      }),
    ],
  );
  const id = randomUUID();
  await h.owner.query(
    `insert into connections (id, org_id, connector_id, connector_version, name, status, created_by)
     values ($1, $2, $3, 1, 'Test app', 'connected', $4)`,
    [id, orgId, CONNECTOR_ID, createdBy],
  );
  return id;
}
