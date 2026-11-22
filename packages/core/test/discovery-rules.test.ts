/**
 * WP-19 discovery: what the index holds and when it changes, paging, and who may search.
 * Real PostgreSQL, every call as hub_app through the core services.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@hub/contracts';
import {
  createRelease,
  createRepository,
  forkRepository,
  getCreator,
  searchLibrary,
  updateRepository,
  type CreateRepositoryInput,
  type RepositoryDetails,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
import {
  createRepositoryHarness,
  principle,
  type EntrySpec,
  type Organisation,
  type RepositoryHarness,
} from './repositories-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});
afterAll(async () => {
  await h?.close();
});

async function newOrganisation(): Promise<Organisation> {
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

async function released(
  actor: Actor,
  input: Partial<CreateRepositoryInput>,
  entries: EntrySpec[] = [principle(`${input.name ?? 'Playbook'} principle`)],
): Promise<RepositoryDetails> {
  const repository = await h.newRepository(actor, input);
  await h.write(actor, repository.id, entries);
  await createRelease(h.db, actor, { repositoryId: repository.id, version: '1.0' });
  return repository;
}

const ids = async (actor: Actor, input: Record<string, unknown>) =>
  (await searchLibrary(h.db, actor, { limit: 200, ...input })).items.map((i) => i.repository.id);

describe('WP-19 discovery rules', () => {
  it('re-indexes the card when its settings change, and leaves archived repositories out', async () => {
    const tag = randomUUID().slice(0, 8);
    const publisher = await newOrganisation();
    const reader = await newOrganisation();
    const repository = await released(
      publisher.owner,
      { name: `Old name ${tag}`, visibility: 'public' },
      [principle(`Welcome rule ${tag}`, 'Greet every starter in person.')],
    );
    expect(await ids(reader.viewer, { q: `Old ${tag}` })).toEqual([repository.id]);

    await updateRepository(h.db, publisher.admin, {
      repositoryId: repository.id,
      name: `Fresh name ${tag}`,
      objective: `Halve onboarding time ${tag}`,
      industryCodes: ['construction'],
      functions: [`Operations ${tag}`],
      useCases: [`Onboarding ${tag}`],
    });
    expect(await ids(reader.viewer, { q: `Old ${tag}` })).toEqual([]);
    expect(await ids(reader.viewer, { q: `Fresh ${tag}` })).toEqual([repository.id]);
    expect(await ids(reader.viewer, { objective: `onboarding ${tag}` })).toEqual([repository.id]);
    expect(await ids(reader.viewer, { industry: 'construction', q: tag })).toEqual([repository.id]);
    expect(await ids(reader.viewer, { function: `operations ${tag}` })).toEqual([repository.id]);
    expect(await ids(reader.viewer, { useCase: `Onboarding ${tag}` })).toEqual([repository.id]);
    // Industry labels are searchable words too.
    const byLabel = await searchLibrary(h.db, reader.viewer, { q: `construction ${tag}` });
    expect(byLabel.items[0]?.matched).toEqual(['industries']);

    await updateRepository(h.db, publisher.owner, {
      repositoryId: repository.id,
      status: 'archived',
    });
    expect(await ids(reader.viewer, { q: tag })).toEqual([]);
    expect(await ids(publisher.viewer, { q: tag })).toEqual([]);
    await updateRepository(h.db, publisher.owner, {
      repositoryId: repository.id,
      status: 'active',
    });
    expect(await ids(reader.viewer, { q: tag })).toEqual([repository.id]);
  });

  it('never indexes company-private entries, even for their own organisation', async () => {
    const tag = randomUUID().slice(0, 8);
    const publisher = await newOrganisation();
    const repository = await h.newRepository(publisher.owner, { name: `Our margins ${tag}` });
    const first = await h.write(publisher.owner, repository.id, [principle(`Shared rule ${tag}`)]);
    await h.write(publisher.owner, repository.id, [
      {
        typeId: 'hub.private-note',
        data: {
          name: `Note ${tag}`,
          about: { entryId: first.entryIds[0] },
          body: `Our margin is Cormorant${tag} per cent.`,
        },
      },
    ]);
    await createRelease(h.db, publisher.owner, { repositoryId: repository.id, version: '1.0' });
    expect(await ids(publisher.owner, { q: `Shared rule ${tag}` })).toEqual([repository.id]);
    expect(await ids(publisher.owner, { q: `Cormorant${tag}` })).toEqual([]);
    expect(await ids(publisher.owner, { q: `Note ${tag}` })).toEqual([]);
  });

  it('lists playbooks only: no industry pack and no Company Brain', async () => {
    const tag = randomUUID().slice(0, 8);
    const pack = await createRepository(h.db, h.operator.owner, {
      kind: 'industry',
      name: `Grocery pack ${tag}`,
      industryCodes: ['retail.grocery'],
    });
    await h.write(h.operator.owner, pack.id, [
      { typeId: 'hub.term', data: { name: `Shrink ${tag}`, definition: 'Stock lost.' } },
    ]);
    await createRelease(h.db, h.operator.owner, { repositoryId: pack.id, version: '1.0' });
    expect(await ids(h.outside.viewer, { q: tag })).toEqual([]);
    expect(await ids(h.operator.viewer, { q: tag })).toEqual([]);
  });

  it('counts forks when read, so a new fork counts at once (change request 019)', async () => {
    const tag = randomUUID().slice(0, 8);
    const publisher = await newOrganisation();
    const company = await newOrganisation();
    const repository = await released(publisher.owner, {
      name: `Forkable ${tag}`,
      visibility: 'public',
    });
    const [release] = (
      await h.owner.query<{ id: string }>(`select id from releases where repository_id = $1`, [
        repository.id,
      ])
    ).rows;
    await forkRepository(h.db, company.editor, {
      repositoryId: repository.id,
      releaseId: release!.id,
      acceptLicence: true,
    });
    // No release and no change to the card since the fork: it counts all the same, for the
    // forking company, for a reader who did not fork, and on the author's page.
    const reader = await newOrganisation();
    for (const actor of [company.viewer, reader.viewer, publisher.owner]) {
      const found = await searchLibrary(h.db, actor, { q: `Forkable ${tag}` });
      expect(found.items[0]!.forkCount).toBe(1);
    }
    const creator = await getCreator(h.db, reader.viewer, { orgSlug: `org-${publisher.id}` });
    expect(creator.forkCounts[repository.id]).toBe(1);
    // The stored column is no longer written.
    const stored = await h.owner.query<{ fork_count: number }>(
      `select fork_count from search_documents where repository_id = $1`,
      [repository.id],
    );
    expect(stored.rows[0]!.fork_count).toBe(0);
    await updateRepository(h.db, publisher.owner, {
      repositoryId: repository.id,
      summary: 'Now with a summary.',
    });
    expect(
      (await searchLibrary(h.db, company.viewer, { q: `Forkable ${tag}` })).items[0]!.forkCount,
    ).toBe(1);
    // The fork itself has no release, so it is not in the library.
    expect(await ids(company.viewer, { q: `Forkable ${tag}` })).toEqual([repository.id]);
  });

  it('pages results with a cursor, best match first, and refuses a bad cursor', async () => {
    const tag = randomUUID().slice(0, 8);
    const publisher = await newOrganisation();
    const made: RepositoryDetails[] = [];
    for (const n of [1, 2, 3, 4, 5])
      made.push(
        await released(publisher.owner, { name: `Paged ${tag} ${n}`, visibility: 'public' }),
      );
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await searchLibrary(h.db, h.outside.viewer, {
        creator: `org-${publisher.id}`,
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      expect(page.total).toBe(5);
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((i) => i.repository.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(made.map((r) => r.id));

    // The name outranks the contents.
    const special = await released(publisher.owner, {
      name: `Heron ${tag}`,
      visibility: 'public',
    });
    const mention = await released(
      publisher.owner,
      { name: `Mentions ${tag}`, visibility: 'public' },
      [principle(`About herons ${tag}`, 'A heron waits.')],
    );
    expect(await ids(h.outside.viewer, { q: `heron ${tag}` })).toEqual([special.id, mention.id]);

    const error = await expectHubError(
      searchLibrary(h.db, h.outside.viewer, { cursor: 'not-a-cursor' }),
      'VALIDATION_FAILED',
    );
    expect(error.details).toMatchObject({ issues: [{ field: '/cursor' }] });
  });

  it('lets an agent search as its person, and audits each search', async () => {
    const tag = randomUUID().slice(0, 8);
    const publisher = await newOrganisation();
    const repository = await released(publisher.owner, { name: `Agent find ${tag}` });
    const agent = await h.agentFor(publisher.editor);
    expect(await ids(agent, { q: `Agent find ${tag}` })).toEqual([repository.id]);
    const rows = await h.auditRows({ action: 'repo.view', actorId: agent.id });
    expect(rows.at(-1)).toMatchObject({ resource_kind: 'organisation', result: 'allowed' });
    expect(rows.at(-1)!.details).toMatchObject({ results: 1 });
  });
});
