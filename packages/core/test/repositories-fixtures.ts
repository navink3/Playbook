/**
 * Fixtures for the repository service tests: a fresh database with the platform data seeded,
 * an organisation with one member per role, an outside organisation and an operator
 * organisation. Everything under test runs through the services as hub_app.
 */
import { randomUUID } from 'node:crypto';
import type { Actor, OrgRole } from '@playbook/contracts';
import { inArray } from 'drizzle-orm';
import { createDatabase, schema, withActor } from '@playbook/db';
import { seedPlatformData } from '@playbook/ontology';
import {
  createDraft,
  createRepository,
  publishDraft,
  putDraftEntry,
  saveVersion,
  type CreateRepositoryInput,
  type ProvenanceInput,
  type PublishedDraft,
  type RepositoryDetails,
} from '../src/index.js';
import { createHarness, type Harness } from './fixtures.js';

export type Person = Actor & { kind: 'user' };

export interface Organisation {
  id: string;
  owner: Person;
  admin: Person;
  approver: Person;
  editor: Person;
  viewer: Person;
}

export interface RepositoryHarness extends Harness {
  /** The organisation that writes the repositories. */
  org: Organisation;
  /** Another organisation, reading from outside. */
  outside: Organisation;
  /** A Playbook operator organisation. */
  operator: Organisation;
  /** An agent account acting for a person in its organisation. */
  agentFor(person: Person, ceiling?: OrgRole): Promise<Actor & { kind: 'agent' }>;
  newRepository(actor: Actor, input?: Partial<CreateRepositoryInput>): Promise<RepositoryDetails>;
  /** Puts entries in a new draft, saves it and applies it to the main version. */
  write(
    actor: Actor,
    repositoryId: string,
    entries: EntrySpec[],
    message?: string,
  ): Promise<PublishedDraft & { draftId: string; entryIds: string[] }>;
  /** Inserts a file row for the organisation, as the owner connection (uploads are tested in files.test.ts). */
  createFile(orgId: string, uploadedBy: string): Promise<string>;
  /** Which of these files the actor can read, through row-level security. */
  visibleFiles(actor: Actor, fileIds: string[]): Promise<string[]>;
}

export interface EntrySpec {
  entryId?: string;
  typeId: string;
  data: Record<string, unknown>;
  provenance?: ProvenanceInput;
}

async function organisation(harness: Harness, opts: { operator?: boolean } = {}) {
  const id = await harness.createOrganisation(opts);
  return {
    id,
    owner: await harness.createMember(id, 'owner'),
    admin: await harness.createMember(id, 'admin'),
    approver: await harness.createMember(id, 'approver'),
    editor: await harness.createMember(id, 'editor'),
    viewer: await harness.createMember(id, 'viewer'),
  };
}

export async function createRepositoryHarness(): Promise<RepositoryHarness> {
  const base = await createHarness();
  const seeder = createDatabase(base.tdb.ownerUrl, { max: 1 });
  try {
    await seedPlatformData(seeder.db);
  } finally {
    await seeder.close();
  }
  const org = await organisation(base);
  const outside = await organisation(base);
  const operator = await organisation(base, { operator: true });

  const harness: RepositoryHarness = {
    ...base,
    org,
    outside,
    operator,

    async agentFor(person, ceiling = 'editor') {
      const id = await base.createAgent(person.orgId, person.id, ceiling);
      return { kind: 'agent', id, orgId: person.orgId, onBehalfOf: person.id };
    },

    newRepository: (actor, input = {}) =>
      createRepository(base.db, actor, { name: 'Pricing playbook', ...input }),

    async write(actor, repositoryId, entries, message = 'Wrote entries') {
      const draft = await createDraft(base.db, actor, { repositoryId, title: message });
      const entryIds: string[] = [];
      for (const spec of entries) {
        const out = await putDraftEntry(base.db, actor, {
          repositoryId,
          draftId: draft.id,
          ...(spec.entryId ? { entryId: spec.entryId } : {}),
          entry: { typeId: spec.typeId, data: spec.data },
          ...(spec.provenance ? { provenance: spec.provenance } : {}),
        });
        entryIds.push(out.entryId);
      }
      await saveVersion(base.db, actor, { repositoryId, draftId: draft.id, message });
      const published = await publishDraft(base.db, actor, { repositoryId, draftId: draft.id });
      return { ...published, draftId: draft.id, entryIds };
    },

    async createFile(orgId, uploadedBy) {
      const id = randomUUID();
      await base.owner.query(
        `insert into files (id, org_id, name, media_type, size_bytes, sha256, storage_key, uploaded_by)
         values ($1, $2, 'Guide.pdf', 'application/pdf', 1024, $3, $4, $5)`,
        [id, orgId, 'a'.repeat(64), `key-${id}`, uploadedBy],
      );
      return id;
    },

    visibleFiles: (actor, fileIds) =>
      withActor(base.db, actor, async (tx) =>
        (
          await tx
            .select({ id: schema.files.id })
            .from(schema.files)
            .where(inArray(schema.files.id, fileIds))
        ).map((r) => r.id),
      ),
  };
  return harness;
}

export function principle(name: string, statement = `${name}: why it matters.`) {
  return { typeId: 'hub.principle', data: { name, statement } };
}
