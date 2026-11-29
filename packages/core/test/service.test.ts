/**
 * defineService, end to end against real PostgreSQL as hub_app. The services here are small
 * stand-ins for the real ones.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AGENT_FORBIDDEN,
  validationError,
  type Actor,
  type EntryProvenance,
} from '@playbook/contracts';
import { schema, withActor, type Transaction } from '@playbook/db';
import {
  authorize,
  can,
  canSeeOrganization,
  canSeeRepository,
  defineService,
  principalFor,
  type AccessResource,
} from '../src/index.js';
import { createHarness, expectPlaybookError, type Harness } from './fixtures.js';

interface RepositoryResource extends AccessResource {
  repositoryKind: 'knowledge' | 'brain' | 'industry';
}

async function loadRepository(tx: Transaction, id: string): Promise<RepositoryResource | null> {
  const [row] = await tx
    .select({
      id: schema.repositories.id,
      orgId: schema.repositories.orgId,
      kind: schema.repositories.kind,
      createdBy: schema.repositories.createdBy,
    })
    .from(schema.repositories)
    .where(eq(schema.repositories.id, id))
    .limit(1);
  return row
    ? {
        kind: 'repository',
        id: row.id,
        orgId: row.orgId,
        createdBy: row.createdBy,
        repositoryKind: row.kind,
      }
    : null;
}

const repositoryInput = {
  type: 'object',
  required: ['repositoryId'],
  properties: { repositoryId: { type: 'string', format: 'uuid' } },
  additionalProperties: false,
} as const;

const viewRepository = defineService<{ repositoryId: string }, RepositoryResource, string>({
  action: 'repo.view',
  input: repositoryInput,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ resource }) => resource.id,
});

const updateSettings = defineService<{ repositoryId: string }, RepositoryResource, string>({
  action: 'repo.update-settings',
  input: repositoryInput,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ resource }) => resource.id,
});

const personOf = (actor: Actor) => (actor.kind === 'agent' ? actor.onBehalfOf! : actor.id);

async function insertDraft(tx: Transaction, actor: Actor, resource: RepositoryResource) {
  const name = `draft/${randomUUID()}`;
  await tx.insert(schema.refs).values({
    repositoryId: resource.id,
    orgId: resource.orgId!,
    name,
    kind: 'draft',
    commitId: randomBytes(32).toString('hex'),
    ownerUserId: personOf(actor),
  });
  return name;
}

/** Parse-function input, rather than a JSON Schema. */
function parseRepositoryId(raw: unknown): { repositoryId: string } {
  const id = (raw as { repositoryId?: unknown } | null)?.repositoryId;
  if (typeof id !== 'string')
    throw validationError([
      { field: '/repositoryId', code: 'required', message: 'This is required.' },
    ]);
  return { repositoryId: id };
}

const createDraft = defineService<{ repositoryId: string }, RepositoryResource, string>({
  action: 'draft.create',
  input: parseRepositoryId,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: ({ tx, actor, resource }) => insertDraft(tx, actor, resource),
  auditDetails: (name) => ({ ref: name }),
});

/** Writes a draft, then finds it also needs to publish a release, which an editor may not. */
const draftThenRelease = defineService<{ repositoryId: string }, RepositoryResource, string>({
  action: 'draft.create',
  input: parseRepositoryId,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, resource }) => {
    const name = await insertDraft(tx, actor, resource);
    await authorize(tx, actor, 'release.create', resource);
    return name;
  },
});

const createRelease = defineService<{ repositoryId: string }, RepositoryResource, string>({
  action: 'release.create',
  input: parseRepositoryId,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ resource }) => resource.id,
});

interface NoteInput {
  repositoryId: string;
  entryId: string;
  provenance?: EntryProvenance[];
}

/** A content write: stores an entry object in the Company Brain, with the caller's provenance. */
const saveBrainNote = defineService<NoteInput, RepositoryResource, { entryId: string }>({
  action: 'brain.edit',
  input: {
    type: 'object',
    required: ['repositoryId', 'entryId'],
    properties: {
      repositoryId: { type: 'string', format: 'uuid' },
      entryId: { type: 'string', format: 'uuid' },
      provenance: { type: 'array' },
    },
    additionalProperties: false,
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, input, resource }) => {
    await tx.insert(schema.objects).values({
      repositoryId: resource.id,
      orgId: resource.orgId!,
      hash: randomBytes(32).toString('hex'),
      kind: 'entry',
      body: { id: input.entryId, typeId: 'brain.note', typeVersion: 1, data: { title: 'Margins' } },
    });
    return { entryId: input.entryId };
  },
  provenance: (output, { input, resource }) =>
    input.provenance
      ? {
          repositoryKind: resource.repositoryKind,
          changedEntryIds: [output.entryId],
          records: input.provenance,
        }
      : null,
});

let h: Harness;
let orgA: string;
let orgB: string;
let ownerA: Actor;
let editorA: Actor;
let viewerA: Actor;
let ownerB: Actor;
let privateRepository: string;
let publicRepository: string;
let brainRepository: string;

beforeAll(async () => {
  h = await createHarness();
  orgA = await h.createOrganisation({ name: 'Alpha' });
  orgB = await h.createOrganisation({ name: 'Bravo' });
  ownerA = await h.createMember(orgA, 'owner');
  editorA = await h.createMember(orgA, 'editor');
  viewerA = await h.createMember(orgA, 'viewer');
  ownerB = await h.createMember(orgB, 'owner');
  privateRepository = await h.createRepository(orgA, ownerA.id);
  publicRepository = await h.createRepository(orgA, ownerA.id, { visibility: 'public' });
  brainRepository = await h.createRepository(orgA, ownerA.id, { kind: 'brain' });
});

afterAll(async () => {
  await h.close();
});

async function count(table: 'objects' | 'refs', repositoryId: string): Promise<number> {
  const result = await h.owner.query<{ n: number }>(
    `select count(*)::int as n from ${table} where repository_id = $1`,
    [repositoryId],
  );
  return result.rows[0]!.n;
}

const brainProvenance = (entryId: string, overrides: Partial<EntryProvenance> = {}) => ({
  entryId,
  basis: 'assumption' as const,
  sources: [{ kind: 'person' as const, userId: editorA.id, statedAt: new Date().toISOString() }],
  ai: 'none' as const,
  ...overrides,
});

describe('defineService', () => {
  it('a content write with missing or incomplete provenance is rejected and nothing is saved', async () => {
    const attempts: {
      label: string;
      provenance?: (entryId: string) => unknown[];
      field: string;
    }[] = [
      { label: 'no provenance returned', field: '/provenance' },
      { label: 'no record for the entry', provenance: () => [], field: '/provenance' },
      {
        label: 'no source and "from the author" in the Company Brain',
        provenance: (id) => [brainProvenance(id, { basis: 'expert-knowledge', sources: [] })],
        field: '/provenance/0/basis',
      },
      {
        label: 'AI suggestion nobody accepted',
        provenance: (id) => [brainProvenance(id, { ai: 'ai-proposed' })],
        field: '/provenance/0/acceptedBy',
      },
      {
        label: 'quoted text in a source',
        provenance: (id) => [
          {
            ...brainProvenance(id),
            sources: [{ kind: 'file', fileId: randomUUID(), excerpt: 'Our margin is 12%' }],
          },
        ],
        field: '/provenance/0/sources/0/excerpt',
      },
      {
        label: 'a record without a basis',
        provenance: (id) => [{ entryId: id, sources: [], ai: 'none' }],
        field: '/provenance/0/basis',
      },
    ];
    for (const attempt of attempts) {
      const entryId = randomUUID();
      const input: Record<string, unknown> = { repositoryId: brainRepository, entryId };
      if (attempt.provenance) input.provenance = attempt.provenance(entryId);
      const error = await expectPlaybookError(
        saveBrainNote(h.db, editorA, input),
        'VALIDATION_FAILED',
      );
      const fields = (error.details?.issues ?? []).map((i) => i.field);
      expect(fields, attempt.label).toContain(attempt.field);
      expect(await count('objects', brainRepository), attempt.label).toBe(0);
    }
    const failed = await h.auditRows({ action: 'brain.edit', actorId: editorA.id });
    expect(failed).toHaveLength(attempts.length);
    expect(
      failed.every((r) => r.result === 'failed' && r.details.code === 'VALIDATION_FAILED'),
    ).toBe(true);

    // Complete provenance saves, with its audit row in the same transaction.
    const entryId = randomUUID();
    await saveBrainNote(h.db, editorA, {
      repositoryId: brainRepository,
      entryId,
      provenance: [brainProvenance(entryId)],
    });
    expect(await count('objects', brainRepository)).toBe(1);
    const allowed = (await h.auditRows({ action: 'brain.edit', actorId: editorA.id })).filter(
      (r) => r.result === 'allowed',
    );
    expect(allowed).toMatchObject([{ resource_kind: 'repository', resource_id: brainRepository }]);
  });

  it('an agent’s action records the agent and the person it acts for; an agent never exceeds that person’s role, its ceiling, or AGENT_FORBIDDEN', async () => {
    // Records both.
    const agentId = await h.createAgent(orgA, ownerA.id, 'editor');
    const agent: Actor = { kind: 'agent', id: agentId, orgId: orgA, onBehalfOf: editorA.id };
    const name = await createDraft(h.db, agent, { repositoryId: privateRepository });
    expect(name).toMatch(/^draft\//);
    expect(await h.auditRows({ actorId: agentId })).toMatchObject([
      {
        org_id: orgA,
        actor_kind: 'agent',
        actor_id: agentId,
        on_behalf_of: editorA.id,
        action: 'draft.create',
        result: 'allowed',
        details: { principal: 'agent', actingAs: 'editor', ref: name },
      },
    ]);

    // The person it acts for: an editor-ceiling agent acting for a viewer is a viewer.
    const forViewer: Actor = { kind: 'agent', id: agentId, orgId: orgA, onBehalfOf: viewerA.id };
    await expectPlaybookError(
      createDraft(h.db, forViewer, { repositoryId: privateRepository }),
      'FORBIDDEN',
    );
    expect(
      await withActor(h.db, forViewer, (tx) => principalFor(tx, forViewer, orgA)),
    ).toMatchObject({
      principal: 'agent',
      role: 'viewer',
      agent: { roleCeiling: 'editor', personRole: 'viewer' },
    });
    const denied = (await h.auditRows({ actorId: agentId })).at(-1)!;
    expect(denied).toMatchObject({ result: 'denied', on_behalf_of: viewerA.id });

    // Its ceiling: a viewer-ceiling agent acting for the owner is a viewer.
    const lowCeilingId = await h.createAgent(orgA, ownerA.id, 'viewer');
    const lowCeiling: Actor = {
      kind: 'agent',
      id: lowCeilingId,
      orgId: orgA,
      onBehalfOf: ownerA.id,
    };
    await expectPlaybookError(
      createDraft(h.db, lowCeiling, { repositoryId: privateRepository }),
      'FORBIDDEN',
    );

    // AGENT_FORBIDDEN, whatever the ceiling and the person.
    const strongId = await h.createAgent(orgA, ownerA.id, 'approver');
    const strong: Actor = { kind: 'agent', id: strongId, orgId: orgA, onBehalfOf: ownerA.id };
    await expectPlaybookError(
      createRelease(h.db, strong, { repositoryId: privateRepository }),
      'AGENT_NOT_ALLOWED',
    );
    const resource = { kind: 'repository', id: privateRepository, orgId: orgA };
    await withActor(h.db, strong, async (tx) => {
      for (const action of AGENT_FORBIDDEN) {
        const decision = await can(tx, strong, action, resource);
        expect(decision, action).toMatchObject({ allowed: false, code: 'AGENT_NOT_ALLOWED' });
        // The person it acts for, the owner, may.
        const asOwner = await can(tx, ownerA, action, resource);
        expect(asOwner.allowed || asOwner.code === 'SELF_APPROVAL_NOT_ALLOWED', action).toBe(true);
      }
    });

    // Its token scopes.
    await expectPlaybookError(
      createDraft(h.db, agent, { repositoryId: privateRepository }, { tokenScopes: ['read'] }),
      'FORBIDDEN',
    );

    // A disabled agent, or one acting for someone outside the organisation, sees nothing.
    const disabledId = await h.createAgent(orgA, ownerA.id, 'editor', { disabled: true });
    const disabled: Actor = { kind: 'agent', id: disabledId, orgId: orgA, onBehalfOf: editorA.id };
    await expectPlaybookError(
      createDraft(h.db, disabled, { repositoryId: privateRepository }),
      'NOT_FOUND',
    );
    const forOutsider: Actor = { kind: 'agent', id: agentId, orgId: orgA, onBehalfOf: ownerB.id };
    await expectPlaybookError(
      createDraft(h.db, forOutsider, { repositoryId: privateRepository }),
      'NOT_FOUND',
    );
    expect(await count('refs', privateRepository)).toBe(1);
  });

  it('a denied action is in the audit log after its transaction rolled back', async () => {
    const before = await count('refs', privateRepository);
    const error = await expectPlaybookError(
      createDraft(h.db, viewerA, { repositoryId: privateRepository }),
      'FORBIDDEN',
    );
    expect(error.details).toBeUndefined();
    // The editor's draft is written, then the release check fails: the draft is rolled back.
    await expectPlaybookError(
      draftThenRelease(h.db, editorA, { repositoryId: privateRepository }),
      'FORBIDDEN',
    );
    expect(await count('refs', privateRepository)).toBe(before);

    const viewerRows = await h.auditRows({ actorId: viewerA.id });
    expect(viewerRows).toMatchObject([
      {
        org_id: orgA,
        action: 'draft.create',
        resource_kind: 'repository',
        resource_id: privateRepository,
        result: 'denied',
        details: { code: 'FORBIDDEN' },
      },
    ]);
    expect(String(viewerRows[0]!.details.reason)).toMatch(/viewer/);
    const editorRows = (await h.auditRows({ actorId: editorA.id })).filter(
      (r) => r.action === 'draft.create',
    );
    expect(editorRows).toMatchObject([{ result: 'denied', details: { code: 'FORBIDDEN' } }]);
  });

  it('another organisation’s private resource gives NOT_FOUND, never FORBIDDEN', async () => {
    for (const repositoryId of [privateRepository, brainRepository]) {
      await expectPlaybookError(viewRepository(h.db, ownerB, { repositoryId }), 'NOT_FOUND');
      await expectPlaybookError(updateSettings(h.db, ownerB, { repositoryId }), 'NOT_FOUND');
      await expectPlaybookError(createDraft(h.db, ownerB, { repositoryId }), 'NOT_FOUND');
      await expectPlaybookError(
        saveBrainNote(h.db, ownerB, { repositoryId, entryId: randomUUID() }),
        'NOT_FOUND',
      );
    }
    // A repository that does not exist looks the same.
    await expectPlaybookError(
      viewRepository(h.db, ownerB, { repositoryId: randomUUID() }),
      'NOT_FOUND',
    );
    // A public one is visible: reading works, and changing it is forbidden.
    expect(await viewRepository(h.db, ownerB, { repositoryId: publicRepository })).toBe(
      publicRepository,
    );
    await expectPlaybookError(
      updateSettings(h.db, ownerB, { repositoryId: publicRepository }),
      'FORBIDDEN',
    );
    // Reads the reader column refuses are not found either.
    const decision = await withActor(h.db, ownerB, (tx) =>
      can(tx, ownerB, 'brain.view', { kind: 'repository', id: publicRepository, orgId: orgA }),
    );
    expect(decision).toMatchObject({ allowed: false, code: 'NOT_FOUND' });

    const denials = (await h.auditRows({ actorId: ownerB.id })).filter(
      (r) => r.result !== 'allowed',
    );
    // Every denial is audited in B's own log; only the visible repository was ever FORBIDDEN.
    const forbidden = denials.filter((r) => r.details.code === 'FORBIDDEN');
    expect(forbidden.map((r) => r.resource_id)).toEqual([publicRepository]);
    expect(denials.filter((r) => r.details.code === 'NOT_FOUND')).toHaveLength(9);
    expect(denials.every((r) => r.org_id === orgB && r.result === 'denied')).toBe(true);
  });

  it('visibility answers come from the row-level security helpers', async () => {
    const check = (actor: Actor, fn: (tx: Transaction) => Promise<boolean>) =>
      withActor(h.db, actor, fn);
    expect(await check(ownerB, (tx) => canSeeRepository(tx, privateRepository))).toBe(false);
    expect(await check(ownerB, (tx) => canSeeRepository(tx, brainRepository))).toBe(false);
    expect(await check(ownerB, (tx) => canSeeRepository(tx, publicRepository))).toBe(true);
    expect(await check(viewerA, (tx) => canSeeRepository(tx, privateRepository))).toBe(true);
    expect(await check(ownerB, (tx) => canSeeRepository(tx, randomUUID()))).toBe(false);
    // Organisations are not a directory: B sees A only once it can read one of A's releases.
    expect(await check(ownerB, (tx) => canSeeOrganization(tx, orgA))).toBe(false);
    expect(await check(ownerB, (tx) => canSeeOrganization(tx, orgB))).toBe(true);
    const commitId = randomBytes(32).toString('hex');
    await h.owner.query(
      `insert into releases (repository_id, org_id, version, major, minor, commit_id, created_by)
       values ($1, $2, '1.0', 1, 0, $3, $4)`,
      [publicRepository, orgA, commitId, ownerA.id],
    );
    expect(await check(ownerB, (tx) => canSeeOrganization(tx, orgA))).toBe(true);
  });

  it('validates input before anything else, listing every issue with its field path', async () => {
    const error = await expectPlaybookError(
      viewRepository(h.db, viewerA, { repositoryId: 'not-an-id', colour: 'blue' }),
      'VALIDATION_FAILED',
    );
    const fields = (error.details?.issues ?? []).map((i) => i.field).sort();
    expect(fields).toEqual(['/colour', '/repositoryId']);
    await expectPlaybookError(createDraft(h.db, viewerA, {}), 'VALIDATION_FAILED');
    const rows = (await h.auditRows({ actorId: viewerA.id })).filter((r) => r.result === 'failed');
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(createDraft.action).toBe('draft.create');
    expect(saveBrainNote.writesContent).toBe(true);
    expect(createDraft.writesContent).toBe(false);
  });

  it('an unexpected error inside a service becomes INTERNAL, rolls back and is audited', async () => {
    const broken = defineService<{ repositoryId: string }, RepositoryResource, never>({
      action: 'draft.create',
      input: parseRepositoryId,
      load: (tx, input) => loadRepository(tx, input.repositoryId),
      act: async ({ tx, actor, resource }) => {
        await insertDraft(tx, actor, resource);
        throw new Error('disk full');
      },
    });
    const before = await count('refs', publicRepository);
    await expectPlaybookError(broken(h.db, ownerA, { repositoryId: publicRepository }), 'INTERNAL');
    expect(await count('refs', publicRepository)).toBe(before);
    const [row] = await h.owner
      .query<{ result: string }>(
        `select result from audit_log where actor_id = $1 and details->>'code' = 'INTERNAL'`,
        [ownerA.id],
      )
      .then((r) => r.rows);
    expect(row).toMatchObject({ result: 'failed' });
    // Not a leftover from any other test: the refs table really has nothing new.
    const refs = await withActor(h.db, ownerA, (tx) =>
      tx
        .select()
        .from(schema.refs)
        .where(and(eq(schema.refs.repositoryId, publicRepository), eq(schema.refs.kind, 'draft'))),
    );
    expect(refs).toHaveLength(before);
  });
});
