/**
 * Discovery: the library index and search. Real PostgreSQL, every call as hub_app through the core
 * services. People, organisations and portfolios are set up by the owner connection.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@playbook/contracts';
import {
  addShare,
  createDraft,
  createRelease,
  getCreator,
  listLibraryFilters,
  putDraftEntry,
  removeShare,
  saveVersion,
  searchLibrary,
  setVisibility,
  type CreateRepositoryInput,
  type LibraryFilters,
  type LibraryResultPage,
  type RepositoryDetails,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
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

/** A repository with the entries saved to its main version and released as 1.0. */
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

const names = (page: LibraryResultPage) => page.items.map((i) => i.repository.name).sort();

async function search(actor: Actor, input: Record<string, unknown> = {}) {
  return searchLibrary(h.db, actor, { limit: 200, ...input });
}

function filterCount(filters: LibraryFilters, key: keyof Omit<LibraryFilters, 'total'>) {
  return Object.fromEntries(filters[key].map((o) => [o.value, o.count]));
}

describe('discovery acceptance', () => {
  it('Each of the five filters returns the right repositories', async () => {
    const tag = randomUUID().slice(0, 8);
    const publisher = await newOrganisation();
    const other = await newOrganisation();
    const reader = await newOrganisation();
    const procurement = await released(publisher.owner, {
      name: `Procurement in ninety days ${tag}`,
      visibility: 'public',
      summary: 'How a retired chief executive cut supplier costs.',
      objective: 'Cut procurement costs by a tenth within a year',
      industryCodes: ['manufacturing.automotive'],
      functions: ['Procurement'],
      useCases: ['Supplier consolidation'],
    });
    const pricing = await released(publisher.owner, {
      name: `Pricing playbook ${tag}`,
      visibility: 'public',
      objective: 'Raise margins without losing customers',
      industryCodes: ['retail'],
      functions: ['Sales', 'Finance'],
      useCases: ['Price increase'],
    });
    const capital = await released(other.owner, {
      name: `Working capital ${tag}`,
      visibility: 'public',
      objective: 'Release cash from stock and debtors',
      industryCodes: ['manufacturing'],
      functions: ['Finance'],
      useCases: ['Cash release', 'supplier consolidation'],
    });
    const mine = [procurement.name, pricing.name, capital.name].sort();

    // Without filters, the reader sees all three (and nothing of theirs: they publish nothing).
    expect(names(await search(reader.viewer))).toEqual(mine);

    // Objective: words in the objective, and only there.
    expect(names(await search(reader.viewer, { objective: 'procurement costs' }))).toEqual([
      procurement.name,
    ]);
    expect(names(await search(reader.viewer, { objective: 'margins' }))).toEqual([pricing.name]);
    expect(names(await search(reader.viewer, { objective: 'supplier' }))).toEqual([]);

    // Industry: the code itself and every industry beneath it.
    expect(names(await search(reader.viewer, { industry: 'manufacturing' }))).toEqual(
      [procurement.name, capital.name].sort(),
    );
    expect(names(await search(reader.viewer, { industry: 'manufacturing.automotive' }))).toEqual([
      procurement.name,
    ]);
    expect(names(await search(reader.viewer, { industry: 'retail' }))).toEqual([pricing.name]);
    expect(names(await search(reader.viewer, { industry: 'retail.grocery' }))).toEqual([]);

    // Function, without regard to capitals.
    expect(names(await search(reader.viewer, { function: 'finance' }))).toEqual(
      [pricing.name, capital.name].sort(),
    );
    expect(names(await search(reader.viewer, { function: 'Procurement' }))).toEqual([
      procurement.name,
    ]);

    // Creator, by web address or id; an unknown one gives nothing.
    const publisherSlug = `org-${publisher.id}`;
    expect(names(await search(reader.viewer, { creator: publisherSlug }))).toEqual(
      [procurement.name, pricing.name].sort(),
    );
    expect(names(await search(reader.viewer, { creator: other.id }))).toEqual([capital.name]);
    expect((await search(reader.viewer, { creator: 'no-such-organisation' })).total).toBe(0);

    // Use case, without regard to capitals.
    expect(names(await search(reader.viewer, { useCase: 'Supplier consolidation' }))).toEqual(
      [procurement.name, capital.name].sort(),
    );
    expect(names(await search(reader.viewer, { useCase: 'price increase' }))).toEqual([
      pricing.name,
    ]);

    // Filters combine, and with words.
    expect(
      names(await search(reader.viewer, { function: 'Finance', industry: 'manufacturing' })),
    ).toEqual([capital.name]);
    const words = await search(reader.viewer, { q: 'supplier costs', creator: publisherSlug });
    expect(names(words)).toEqual([procurement.name]);
    expect(words.items[0]!.matched).toEqual(['summary']);
    expect(words.items[0]!.creator).toMatchObject({ id: publisher.id, slug: publisherSlug });
    expect(words.items[0]!.repository.latestRelease?.version).toBe('1.0');

    // The filter choices count what the reader can see.
    const filters = await listLibraryFilters(h.db, reader.viewer, {});
    expect(filterCount(filters, 'functions')).toMatchObject({
      Procurement: 1,
      Sales: 1,
      Finance: 2,
    });
    expect(filterCount(filters, 'creators')).toMatchObject({ [publisherSlug]: 2 });
    expect(filters.industries.find((i) => i.value === 'manufacturing')).toMatchObject({
      label: 'Manufacturing',
      count: 1,
    });
    // Use cases group without regard to capitals.
    expect(
      filters.useCases.filter((o) => o.value.toLowerCase() === 'supplier consolidation'),
    ).toEqual([expect.objectContaining({ count: 2 })]);
  });

  it("A private repository never appears in another organisation's results or counts", async () => {
    const tag = randomUUID().slice(0, 8);
    const word = `Quillwort${tag}`;
    const publisher = await newOrganisation();
    const reader = await newOrganisation();
    const operatorReader = h.operator.owner;
    await released(publisher.owner, {
      name: `Public pricing ${tag}`,
      visibility: 'public',
      functions: ['Pricing'],
      useCases: ['Margin'],
      industryCodes: ['retail'],
    });
    const secret = await released(
      publisher.owner,
      {
        name: `Secret margins ${word}`,
        objective: `Hidden objective ${word}`,
        functions: ['Pricing', `Secret function ${tag}`],
        useCases: ['Margin', `Secret use ${tag}`],
        industryCodes: ['energy'],
      },
      [principle(`Undercut ${word}`, `Undercut every rival: ${word}.`)],
    );
    expect(secret.visibility).toBe('private');

    // Its own organisation finds it, by name, objective and released content.
    for (const member of [publisher.owner, publisher.viewer]) {
      expect(names(await search(member, { q: word }))).toEqual([secret.name]);
      expect(names(await search(member, { objective: word }))).toEqual([secret.name]);
    }
    const own = await search(publisher.viewer, { q: `Undercut ${word}` });
    expect(own.items[0]!.matched).toEqual(['contents']);

    // Nobody outside it does, whatever they ask; and nothing counts it.
    const publisherSlug = `org-${publisher.id}`;
    for (const outsider of [reader.owner, reader.viewer, operatorReader, h.outside.editor]) {
      const asks: Record<string, unknown>[] = [
        {},
        { q: word },
        { objective: word },
        { function: `Secret function ${tag}` },
        { function: 'Pricing', creator: publisherSlug },
        { useCase: `Secret use ${tag}` },
        { useCase: 'Margin', creator: publisherSlug },
        { industry: 'energy', creator: publisherSlug },
        { creator: publisherSlug },
        { sharedWithMe: true },
      ];
      for (const ask of asks) {
        const page = await search(outsider, ask);
        expect(page.items.map((i) => i.repository.id)).not.toContain(secret.id);
        expect(page.total).toBe(page.items.length);
      }
      expect((await search(outsider, { creator: publisherSlug })).total).toBe(1);
      expect((await search(outsider, { q: word })).total).toBe(0);

      const filters = await listLibraryFilters(h.db, outsider, {});
      const values = [
        ...filters.functions,
        ...filters.useCases,
        ...filters.industries,
        ...filters.creators,
      ].map((o) => o.value);
      expect(values).not.toContain(`Secret function ${tag}`);
      expect(values).not.toContain(`Secret use ${tag}`);
      // The creator counts only the public repository.
      expect(filterCount(filters, 'creators')[publisherSlug]).toBe(1);

      const creator = await getCreator(h.db, outsider, { orgSlug: publisherSlug });
      expect(creator.repositories.map((r) => r.name)).toEqual([`Public pricing ${tag}`]);
    }

    // The publisher's own filters count both.
    const ownFilters = await listLibraryFilters(h.db, publisher.viewer, {});
    expect(filterCount(ownFilters, 'creators')[publisherSlug]).toBe(2);
    expect(filterCount(ownFilters, 'functions')).toMatchObject({ Pricing: 2 });

    // An organisation with nothing released for the reader is not a public directory entry.
    const quiet = await newOrganisation();
    await released(quiet.owner, { name: `Quiet ${tag}` });
    await expectPlaybookError(
      getCreator(h.db, reader.viewer, { orgSlug: `org-${quiet.id}` }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      getCreator(h.db, operatorReader, { orgSlug: `org-${quiet.id}` }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      getCreator(h.db, reader.viewer, { orgSlug: 'no-such-org' }),
      'NOT_FOUND',
    );
  });

  it('Drafts and unreleased changes are not searchable', async () => {
    const tag = randomUUID().slice(0, 8);
    const publisher = await newOrganisation();
    const reader = await newOrganisation();
    const released10 = `Aardvark${tag}`;
    const onMain = `Zebrafish${tag}`;
    const savedInDraft = `Quokka${tag}`;
    const unsavedInDraft = `Narwhal${tag}`;
    const neverReleased = `Pangolin${tag}`;

    const repository = await released(
      publisher.owner,
      { name: `Released ${tag}`, visibility: 'public' },
      [principle(`Rule ${released10}`)],
    );
    // A change saved to the main version but not released.
    await h.write(publisher.owner, repository.id, [principle(`Rule ${onMain}`)], 'After 1.0');
    // A draft with a saved version, and one change not yet saved.
    const draft = await createDraft(h.db, publisher.editor, {
      repositoryId: repository.id,
      title: 'Work in progress',
    });
    await putDraftEntry(h.db, publisher.editor, {
      repositoryId: repository.id,
      draftId: draft.id,
      entry: principle(`Rule ${savedInDraft}`),
    });
    await saveVersion(h.db, publisher.editor, {
      repositoryId: repository.id,
      draftId: draft.id,
      message: 'Saved in the draft',
    });
    await putDraftEntry(h.db, publisher.editor, {
      repositoryId: repository.id,
      draftId: draft.id,
      entry: principle(`Rule ${unsavedInDraft}`),
    });
    // A public repository with content but no release.
    const unreleased = await h.newRepository(publisher.owner, {
      name: `Unreleased ${neverReleased}`,
      visibility: 'public',
    });
    await h.write(publisher.owner, unreleased.id, [principle(`Rule ${neverReleased}`)]);

    for (const actor of [publisher.owner, publisher.editor, reader.viewer]) {
      expect(names(await search(actor, { q: released10 }))).toEqual([repository.name]);
      for (const word of [onMain, savedInDraft, unsavedInDraft, neverReleased])
        expect((await search(actor, { q: word })).total).toBe(0);
      expect(
        (await search(actor, { creator: `org-${publisher.id}` })).items.map((i) => i.repository.id),
      ).toEqual([repository.id]);
    }

    // Releasing the main version makes its change searchable; the draft stays out.
    await createRelease(h.db, publisher.owner, { repositoryId: repository.id, version: '1.1' });
    const found = await search(reader.viewer, { q: onMain });
    expect(names(found)).toEqual([repository.name]);
    expect(found.items[0]!.repository.latestRelease?.version).toBe('1.1');
    for (const word of [savedInDraft, unsavedInDraft, neverReleased])
      expect((await search(reader.viewer, { q: word })).total).toBe(0);
  });

  it('A shared repository appears only for the organisations and groups it is shared with', async () => {
    const tag = randomUUID().slice(0, 8);
    const word = `Kittiwake${tag}`;
    const publisher = await newOrganisation();
    const partner = await newOrganisation(); // shared with directly
    const member = await newOrganisation(); // active member of the portfolio
    const invited = await newOrganisation(); // invited, not yet a member
    const removed = await newOrganisation(); // removed from the portfolio
    const bystander = await newOrganisation();
    const fundOwner = await newOrganisation(); // owns the portfolio

    const groupId = randomUUID();
    await h.owner.query(
      `insert into groups (id, owner_org_id, kind, name, created_by)
       values ($1, $2, 'portfolio', 'Fund II', $3)`,
      [groupId, fundOwner.id, fundOwner.owner.id],
    );
    for (const [org, status] of [
      [member, 'active'],
      [invited, 'invited'],
      [removed, 'removed'],
    ] as const)
      await h.owner.query(
        `insert into group_members (group_id, org_id, status, invited_by) values ($1, $2, $3, $4)`,
        [groupId, org.id, status, fundOwner.owner.id],
      );

    const direct = await released(
      publisher.owner,
      { name: `For our partner ${word}`, visibility: 'shared', functions: [`Partner ${tag}`] },
      [principle(`Partner rule ${word}`)],
    );
    const fund = await released(
      publisher.owner,
      { name: `For the fund ${word}`, visibility: 'shared', functions: [`Fund ${tag}`] },
      [principle(`Fund rule ${word}`)],
    );
    await addShare(h.db, publisher.owner, {
      repositoryId: direct.id,
      granteeKind: 'organisation',
      granteeId: partner.id,
    });
    await addShare(h.db, publisher.owner, {
      repositoryId: fund.id,
      granteeKind: 'group',
      granteeId: groupId,
    });

    const sees = async (actor: Actor) => names(await search(actor, { q: word }));
    expect(await sees(publisher.viewer)).toEqual([direct.name, fund.name].sort());
    expect(await sees(partner.viewer)).toEqual([direct.name]);
    expect(await sees(member.viewer)).toEqual([fund.name]);
    expect(await sees(fundOwner.viewer)).toEqual([fund.name]);
    for (const outsider of [invited, removed, bystander])
      expect(await sees(outsider.owner)).toEqual([]);
    expect(await sees(h.operator.owner)).toEqual([]);

    // "Shared with you": what other organisations share, never what you share yourself.
    expect(names(await search(partner.viewer, { sharedWithMe: true }))).toEqual([direct.name]);
    expect(names(await search(member.viewer, { sharedWithMe: true }))).toEqual([fund.name]);
    expect((await search(publisher.viewer, { sharedWithMe: true, q: word })).total).toBe(0);

    // Counts follow the same rule.
    const partnerFilters = await listLibraryFilters(h.db, partner.viewer, {});
    expect(filterCount(partnerFilters, 'functions')).toMatchObject({ [`Partner ${tag}`]: 1 });
    expect(filterCount(partnerFilters, 'functions')[`Fund ${tag}`]).toBeUndefined();
    const bystanderFilters = await listLibraryFilters(h.db, bystander.viewer, {});
    expect(filterCount(bystanderFilters, 'creators')[`org-${publisher.id}`]).toBeUndefined();
    await expectPlaybookError(
      getCreator(h.db, bystander.viewer, { orgSlug: `org-${publisher.id}` }),
      'NOT_FOUND',
    );
    expect(
      (await getCreator(h.db, member.viewer, { orgSlug: `org-${publisher.id}` })).repositories.map(
        (r) => r.name,
      ),
    ).toEqual([fund.name]);

    // Stopping the share, or making the repository private, takes it out at once.
    await removeShare(h.db, publisher.owner, {
      repositoryId: direct.id,
      granteeKind: 'organisation',
      granteeId: partner.id,
    });
    expect(await sees(partner.viewer)).toEqual([]);
    await setVisibility(h.db, publisher.owner, { repositoryId: fund.id, visibility: 'private' });
    expect(await sees(member.viewer)).toEqual([]);
    expect(await sees(fundOwner.viewer)).toEqual([]);
    expect(await sees(publisher.viewer)).toEqual([direct.name, fund.name].sort());
  });
});
