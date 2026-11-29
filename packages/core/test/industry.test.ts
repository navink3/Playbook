/**
 * Industry intelligence: the industry list as data, industry packs, a company's industry and the
 * industry knowledge relevant to it. Real PostgreSQL, every call as hub_app through the core
 * services, with people, organisations and portfolios set up by the owner connection.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@playbook/contracts';
import { schema, withActor } from '@playbook/db';
import {
  createDraft,
  createRelease,
  createRepository,
  getEntry,
  getOrganization,
  industryKnowledgeFor,
  industryLineage,
  industryOf,
  listIndustries,
  listIndustryKnowledge,
  putDraftEntry,
  setVisibility,
  updateOrganization,
  updateRepository,
  upsertIndustry,
  type IndustryKnowledge,
  type IndustryKnowledgePage,
  type RepositoryDetails,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import {
  createRepositoryHarness,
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

const benchmark = (name: string) => ({
  typeId: 'hub.benchmark',
  data: {
    name,
    metricName: 'Days sales outstanding',
    median: { value: 52, unit: 'day' },
    source: 'Operating partner survey of 40 companies',
    asOf: '2026-06-30',
  },
});
const term = (name: string) => ({
  typeId: 'hub.term',
  data: { name, definition: `${name}: what it means in this industry.` },
});
const constraint = (name: string) => ({
  typeId: 'hub.constraint',
  data: {
    name,
    constraintKind: 'regulatory',
    description: `${name} applies to most companies here.`,
  },
});

interface Pack {
  repo: RepositoryDetails;
  entryIds: string[];
  commitId: string;
}

/** An operator writes an industry pack and releases it. */
async function releasedPack(
  name: string,
  industryCodes: string[],
  entries: EntrySpec[],
  version = '1.0',
): Promise<Pack> {
  const repo = await createRepository(h.db, h.operator.owner, {
    name,
    kind: 'industry',
    industryCodes,
  });
  const written = await h.write(h.operator.editor, repo.id, entries, `Wrote ${name}`);
  const release = await createRelease(h.db, h.operator.approver, {
    repositoryId: repo.id,
    version,
    notes: 'First release',
  });
  return { repo, entryIds: written.entryIds, commitId: release.commitId };
}

async function chooseIndustry(org: Organisation, industryCode: string): Promise<void> {
  await updateOrganization(h.db, org.owner, { organizationId: org.id, industryCode });
}

/** Every page of a company's industry knowledge. */
async function allKnowledge(actor: Actor, organizationId: string, limit?: number) {
  const items: IndustryKnowledge[] = [];
  let page: IndustryKnowledgePage | undefined;
  let cursor: string | undefined;
  do {
    page = await listIndustryKnowledge(h.db, actor, {
      organizationId,
      ...(limit ? { limit } : {}),
      ...(cursor ? { cursor } : {}),
    });
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return { page, items };
}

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

describe('acceptance', () => {
  it('Pack content is always returned with the industry-knowledge basis', async () => {
    const report = {
      kind: 'external' as const,
      title: 'Payment practices report 2026',
      url: 'https://example.test/payment-practices',
      publishedAt: '2026-05-01',
    };
    const pack = await releasedPack(
      'Manufacturing essentials',
      ['manufacturing'],
      [
        // A pack entry is stored as industry knowledge, stated or by default.
        {
          ...benchmark('DSO, UK manufacturers'),
          provenance: { basis: 'industry-knowledge', sources: [report] },
        },
        { ...term('Retention'), provenance: { sources: [] } },
        constraint('Prompt payment reporting'),
      ],
    );
    // Unreleased work in the pack is never surfaced.
    await h.write(h.operator.editor, pack.repo.id, [term('Not yet released')]);

    const company = await newOrganisation();
    await chooseIndustry(company, 'manufacturing.food-beverage');

    const { page, items } = await allKnowledge(company.viewer, company.id);
    expect(page.industry).toMatchObject({
      code: 'manufacturing.food-beverage',
      parent: 'manufacturing',
    });
    expect(page.matchedCodes).toEqual(['manufacturing.food-beverage', 'manufacturing']);
    expect(items.map((i) => i.entry.title).sort()).toEqual([
      'DSO, UK manufacturers',
      'Prompt payment reporting',
      'Retention',
    ]);
    for (const item of items) {
      const source = {
        kind: 'entry',
        repositoryId: pack.repo.id,
        entryId: item.entry.id,
        commitId: pack.commitId,
      };
      expect(item.basis).toBe('industry-knowledge');
      expect(item.entry.basis).toBe('industry-knowledge');
      expect(item.provenance.basis).toBe('industry-knowledge');
      expect(item.provenance.entryId).toBe(item.entry.id);
      expect(item.source).toEqual(source);
      expect(item.provenance.sources[0]).toEqual(source);
      expect(item).toMatchObject({
        packRepositoryId: pack.repo.id,
        packName: 'Manufacturing essentials',
        releaseVersion: '1.0',
        versionId: pack.commitId,
      });
      expect(item.entry.authorship?.createdBy.id).toBe(h.operator.editor.id);
    }
    // The outside publication a benchmark cites is kept after the pack entry.
    const dso = items.find((i) => i.entry.title === 'DSO, UK manufacturers')!;
    expect(dso.provenance.sources).toEqual([dso.source, report]);

    // The stored provenance carries the same badge as what is surfaced, and a pack entry cannot be
    // stored with any other basis.
    const stored = await getEntry(h.db, company.viewer, {
      repositoryId: pack.repo.id,
      entryId: dso.entry.id,
    });
    expect(stored.provenance?.basis).toBe('industry-knowledge');
    const draft = await createDraft(h.db, h.operator.editor, { repositoryId: pack.repo.id });
    for (const basis of ['assumption', 'expert-knowledge', 'verified-fact'] as const) {
      const error = await expectPlaybookError(
        putDraftEntry(h.db, h.operator.editor, {
          repositoryId: pack.repo.id,
          draftId: draft.id,
          entry: term(`Stored as ${basis}`),
          provenance: { basis, sources: [report] },
        }),
        'VALIDATION_FAILED',
      );
      expect(error.details?.issues, basis).toEqual([
        expect.objectContaining({ field: '/provenance/0/basis', code: 'not-an-option' }),
      ]);
    }

    // The same through the transaction helper other core services use, through a type filter,
    // and for an agent acting for a member.
    const viaHelper = await withActor(h.db, company.editor, (tx) =>
      industryKnowledgeFor(tx, company.id, { typeId: 'hub.term' }),
    );
    expect(viaHelper.items.map((i) => i.entry.title)).toEqual(['Retention']);
    expect(viaHelper.items[0]!.provenance.basis).toBe('industry-knowledge');
    const agent = await h.agentFor(company.editor, 'viewer');
    const forAgent = await listIndustryKnowledge(h.db, agent, {
      organizationId: company.id,
      typeId: 'hub.benchmark',
    });
    expect(forAgent.items.map((i) => [i.entry.title, i.basis])).toEqual([
      ['DSO, UK manufacturers', 'industry-knowledge'],
    ]);

    // One at a time gives the same entries in the same order.
    const paged = await allKnowledge(company.viewer, company.id, 1);
    expect(paged.items.map((i) => i.entry.id)).toEqual(items.map((i) => i.entry.id));
    await expectPlaybookError(
      listIndustryKnowledge(h.db, company.viewer, { organizationId: company.id, cursor: 'nope' }),
      'VALIDATION_FAILED',
    );

    // A new release is what companies see next.
    await createRelease(h.db, h.operator.approver, { repositoryId: pack.repo.id, version: '1.1' });
    const after = await allKnowledge(company.viewer, company.id);
    expect(after.items).toHaveLength(4);
    expect(
      after.items.every((i) => i.basis === 'industry-knowledge' && i.releaseVersion === '1.1'),
    ).toBe(true);
  });

  it("A company's industry is not visible to other organisations", async () => {
    const company = await newOrganisation();
    await chooseIndustry(company, 'construction.residential');
    await releasedPack('Housebuilding', ['construction'], [term('Snagging')]);

    // Inside the company: its industry and the knowledge relevant to it.
    const own = await withActor(h.db, company.viewer, (tx) => industryOf(tx, company.id));
    expect(own).toMatchObject({ code: 'construction.residential', label: 'Residential' });
    expect((await allKnowledge(company.viewer, company.id)).items).toHaveLength(1);

    const stranger = await newOrganisation();
    const readSettings = (actor: Actor) =>
      withActor(h.db, actor, (tx) =>
        tx
          .select()
          .from(schema.organizationSettings)
          .where(sql`${schema.organizationSettings.orgId} = ${company.id}`),
      );

    // An organisation with no link to the company learns nothing: no industry, no knowledge
    // list, no profile, and the database returns no settings row.
    for (const outsider of [stranger, h.outside]) {
      expect(await withActor(h.db, outsider.owner, (tx) => industryOf(tx, company.id))).toBeNull();
      expect(await readSettings(outsider.owner)).toEqual([]);
      await expectPlaybookError(
        listIndustryKnowledge(h.db, outsider.owner, { organizationId: company.id }),
        'NOT_FOUND',
      );
      await expectPlaybookError(
        getOrganization(h.db, outsider.owner, { organizationId: company.id }),
        'NOT_FOUND',
      );
    }
    // The same answer as for an organisation that does not exist.
    await expectPlaybookError(
      listIndustryKnowledge(h.db, stranger.owner, { organizationId: randomUUID() }),
      'NOT_FOUND',
    );
    expect(await withActor(h.db, stranger.owner, (tx) => industryOf(tx, randomUUID()))).toBeNull();

    // Operators read the directory fields to curate publishers, never the settings row itself (it
    // holds who paused the company's automations). They are held to the organisation-directory rule
    // here, and cannot list the company's knowledge.
    expect(await readSettings(h.operator.owner)).toEqual([]);
    expect(await withActor(h.db, h.operator.owner, (tx) => industryOf(tx, company.id))).toBeNull();
    await expectPlaybookError(
      listIndustryKnowledge(h.db, h.operator.owner, { organizationId: company.id }),
      'NOT_FOUND',
    );

    // The directory rule's own exception: an organisation in a portfolio with the company sees
    // its industry, as it sees its name, but still cannot list its industry knowledge.
    const portfolio = await newOrganisation();
    const groupId = randomUUID();
    await h.owner.query(
      `insert into groups (id, owner_org_id, kind, name, created_by)
       values ($1, $2, 'portfolio', 'Fund I', $3)`,
      [groupId, portfolio.id, portfolio.owner.id],
    );
    await h.owner.query(
      `insert into group_members (group_id, org_id, status, invited_by)
       values ($1, $2, 'active', $3)`,
      [groupId, company.id, portfolio.owner.id],
    );
    expect(
      await withActor(h.db, portfolio.owner, (tx) => industryOf(tx, company.id)),
    ).toMatchObject({ code: 'construction.residential' });
    await expectPlaybookError(
      listIndustryKnowledge(h.db, portfolio.owner, { organizationId: company.id }),
      'NOT_FOUND',
    );
    // Once the company is removed from the portfolio, nothing again.
    await h.owner.query(`update group_members set status = 'removed' where group_id = $1`, [
      groupId,
    ]);
    expect(await withActor(h.db, portfolio.owner, (tx) => industryOf(tx, company.id))).toBeNull();
  });

  it('Adding an industry is a data change only', async () => {
    const company = await newOrganisation();
    const code = `retail.vintage-${randomUUID().slice(0, 8)}`;

    // Before the operator adds it, nothing accepts the code.
    await expectPlaybookError(
      updateOrganization(h.db, company.owner, { organizationId: company.id, industryCode: code }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      createRepository(h.db, h.operator.owner, {
        name: 'Vintage clothing',
        kind: 'industry',
        industryCodes: [code],
      }),
      'VALIDATION_FAILED',
    );

    const added = await upsertIndustry(h.db, h.operator.viewer, {
      code,
      label: 'Vintage clothing',
      parent: 'retail',
      description: 'Second-hand and vintage fashion.',
    });
    expect(added).toEqual({
      code,
      label: 'Vintage clothing',
      parent: 'retail',
      description: 'Second-hand and vintage fashion.',
      status: 'active',
    });
    const audit = await h.auditRows({ action: 'operator.manage-industries' });
    expect(audit.some((r) => r.resource_id === code && r.result === 'allowed')).toBe(true);

    // Used at once, with no restart: in the list, chosen by a company, tagged on a pack,
    // and matched to the company with its parent sector.
    const listed = await listIndustries(h.db, company.viewer, { limit: 200 });
    expect(listed.items.find((i) => i.code === code)).toEqual(added);
    await chooseIndustry(company, code);
    expect(await withActor(h.db, company.viewer, (tx) => industryLineage(tx, code))).toEqual([
      code,
      'retail',
    ]);
    const vintage = await releasedPack('Vintage clothing', [code], [term('Deadstock')]);
    const sector = await releasedPack('Retail basics', ['retail'], [term('Footfall')]);
    await releasedPack('Groceries', ['retail.grocery'], [term('Shrinkage')]);

    const { page, items } = await allKnowledge(company.viewer, company.id);
    expect(page.industry).toEqual(added);
    expect(items.map((i) => [i.packRepositoryId, i.entry.title, i.basis])).toEqual([
      [sector.repo.id, 'Footfall', 'industry-knowledge'],
      [vintage.repo.id, 'Deadstock', 'industry-knowledge'],
    ]);

    // A sibling sub-industry gets the sector pack only.
    const grocer = await newOrganisation();
    await chooseIndustry(grocer, 'retail.grocery');
    const grocery = await allKnowledge(grocer.viewer, grocer.id);
    expect(grocery.items.map((i) => i.entry.title).sort()).toEqual(['Footfall', 'Shrinkage']);

    // Deprecating is a data change too: no longer offered, still read for those who chose it.
    await upsertIndustry(h.db, h.operator.owner, {
      code,
      label: 'Vintage clothing',
      parent: 'retail',
      status: 'deprecated',
    });
    const active = await listIndustries(h.db, company.viewer, { limit: 200 });
    expect(active.items.some((i) => i.code === code)).toBe(false);
    const everything = await listIndustries(h.db, company.viewer, {
      limit: 200,
      includeDeprecated: true,
    });
    expect(everything.items.find((i) => i.code === code)?.status).toBe('deprecated');
    expect(await withActor(h.db, company.viewer, (tx) => industryOf(tx, company.id))).toMatchObject(
      { code, status: 'deprecated' },
    );
  });

  it('A pack cannot be edited by a non-operator', async () => {
    const pack = await releasedPack('Logistics', ['logistics'], [term('Backhaul')]);
    const haulier = await newOrganisation();
    await chooseIndustry(haulier, 'logistics');
    const before = await allKnowledge(haulier.viewer, haulier.id);
    expect(before.items.map((i) => i.entry.title)).toEqual(['Backhaul']);
    const operatorDraft = await createDraft(h.db, h.operator.editor, {
      repositoryId: pack.repo.id,
      title: 'Operator work',
    });

    for (const actor of [h.org.owner, h.org.admin, h.outside.editor]) {
      // No new pack.
      await expectPlaybookError(
        createRepository(h.db, actor, { name: 'Our pack', kind: 'industry', industryCodes: [] }),
        'FORBIDDEN',
      );
      // No change to the operator's pack, its drafts, settings, visibility or releases.
      await expectPlaybookError(
        createDraft(h.db, actor, { repositoryId: pack.repo.id, title: 'Edit' }),
        'FORBIDDEN',
      );
      await expectPlaybookError(
        putDraftEntry(h.db, actor, {
          repositoryId: pack.repo.id,
          draftId: operatorDraft.id,
          entry: term('Imposter'),
        }),
        'NOT_FOUND',
      );
      await expectPlaybookError(
        updateRepository(h.db, actor, { repositoryId: pack.repo.id, summary: 'Changed' }),
        'FORBIDDEN',
      );
      await expectPlaybookError(
        setVisibility(h.db, actor, { repositoryId: pack.repo.id, visibility: 'private' }),
        'FORBIDDEN',
      );
      await expectPlaybookError(
        createRelease(h.db, actor, { repositoryId: pack.repo.id, version: '9.0' }),
        'FORBIDDEN',
      );
      // Nor the industry list.
      await expectPlaybookError(
        upsertIndustry(h.db, actor, { code: 'logistics', label: 'Changed' }),
        'FORBIDDEN',
      );
    }
    // An agent acting for an operator may not change the industry list either.
    const agent = await h.agentFor(h.operator.owner, 'owner');
    await expectPlaybookError(
      upsertIndustry(h.db, agent, { code: 'logistics', label: 'Changed' }),
      'AGENT_NOT_ALLOWED',
    );

    // Underneath the services, row-level security refuses the same writes.
    await withActor(h.db, h.org.owner, async (tx) => {
      const updated = await tx.execute(
        sql`update public.repositories set name = 'Changed' where id = ${pack.repo.id}`,
      );
      expect(updated.rowCount).toBe(0);
    });
    await expect(
      withActor(h.db, h.org.owner, (tx) =>
        tx.execute(sql`insert into public.repositories (org_id, kind, slug, name, visibility, created_by)
          values (${h.org.id}, 'industry', ${`pack-${randomUUID()}`}, 'Ours', 'public', ${h.org.owner.id})`),
      ),
    ).rejects.toThrow();
    await expect(
      withActor(h.db, h.org.owner, (tx) =>
        tx.execute(sql`update public.industries set label = 'Changed' where code = 'logistics'`),
      ),
    ).resolves.toMatchObject({ rowCount: 0 });

    const after = await allKnowledge(haulier.viewer, haulier.id);
    expect(after.items).toEqual(before.items);
    const logistics = await listIndustries(h.db, h.org.viewer, { limit: 200 });
    expect(logistics.items.find((i) => i.code === 'logistics')?.label).not.toBe('Changed');
  });
});

describe('the industry list', () => {
  it('is the 95 seeded industries, by code, a page at a time', async () => {
    const codes: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listIndustries(h.db, h.org.viewer, {
        limit: 40,
        includeDeprecated: true,
        ...(cursor ? { cursor } : {}),
      });
      codes.push(...page.items.map((i) => i.code));
      cursor = page.nextCursor;
    } while (cursor);
    expect(codes).toEqual([...codes].sort());
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toEqual(expect.arrayContaining(['agriculture', 'agriculture.crops', 'retail']));
    expect(codes.length).toBeGreaterThanOrEqual(95);
    await expectPlaybookError(
      listIndustries(h.db, h.org.viewer, { limit: 0 }),
      'VALIDATION_FAILED',
    );
  });

  it('refuses an industry with a bad code, an unknown parent or a parent beneath it', async () => {
    const issues = async (input: unknown) =>
      (
        (
          await expectPlaybookError(
            upsertIndustry(h.db, h.operator.owner, input),
            'VALIDATION_FAILED',
          )
        ).details as { issues: { field: string }[] }
      ).issues.map((i) => i.field);
    expect(await issues({ code: 'Not A Code', label: '' })).toEqual(
      expect.arrayContaining(['/code', '/label']),
    );
    expect(
      await issues({ code: 'retail.nowhere', label: 'Nowhere', parent: 'no-such-sector' }),
    ).toEqual(['/parent']);
    expect(await issues({ code: 'retail', label: 'Retail', parent: 'retail' })).toEqual([
      '/parent',
    ]);
    expect(await issues({ code: 'retail', label: 'Retail', parent: 'retail.grocery' })).toEqual([
      '/parent',
    ]);
    const denied = await h.auditRows({ action: 'operator.manage-industries' });
    expect(denied.some((r) => r.result === 'failed')).toBe(true);
  });

  it('gives nothing to a company with no industry, and leaves out packs of non-operators', async () => {
    const company = await newOrganisation();
    const none = await listIndustryKnowledge(h.db, company.viewer, { organizationId: company.id });
    expect(none).toEqual({ industry: null, matchedCodes: [], items: [] });

    await chooseIndustry(company, 'agriculture.livestock');
    const pack = await releasedPack(
      'Livestock',
      ['agriculture.livestock'],
      [term('Stocking rate')],
    );
    expect((await allKnowledge(company.viewer, company.id)).items).toHaveLength(1);
    // An organisation that stops being an operator no longer supplies industry knowledge.
    await h.owner.query(`update organization_platform set is_operator = false where org_id = $1`, [
      h.operator.id,
    ]);
    try {
      expect((await allKnowledge(company.viewer, company.id)).items).toHaveLength(0);
    } finally {
      await h.owner.query(`update organization_platform set is_operator = true where org_id = $1`, [
        h.operator.id,
      ]);
    }
    // Neither does an archived pack.
    await updateRepository(h.db, h.operator.owner, {
      repositoryId: pack.repo.id,
      status: 'archived',
    });
    expect((await allKnowledge(company.viewer, company.id)).items).toHaveLength(0);
  });
});
