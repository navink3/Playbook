/**
 * Change request 043 against real PostgreSQL as hub_app: which playbooks fit a company, worked
 * out from what the Hub knows about it, read as the company and stored nowhere; nothing of one
 * company reaches another or the publisher; suggested links for a fork; and AI's reason, each
 * statement citing its sources, with the prompt holding only this company's sources and the
 * playbook.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { createAiGateway, listAiCalls, ScriptedProvider } from '@hub/ai';
import { withActor } from '@hub/db';
import {
  OPPORTUNITY_PURPOSE,
  createRelease,
  explainOpportunity,
  forkRepository,
  getAdaptation,
  getOpportunity,
  linkRequirement,
  listSuggestedLinks,
  scanOpportunities,
  setAiGateway,
  updateOrganization,
} from '../src/index.js';
import { forgetReleaseNeeds } from '../src/opportunities/load.js';
import { AnsweringProvider, publishPlaybook, type Playbook } from './adaptation-fixtures.js';
import { freshOrganisation, insertDataset, writeBrain } from './brain-fixtures.js';
import { expectHubError } from './fixtures.js';
import {
  createRepositoryHarness,
  type Organisation,
  type RepositoryHarness,
} from './repositories-fixtures.js';

let h: RepositoryHarness;
let playbook: Playbook;

beforeAll(async () => {
  h = await createRepositoryHarness();
  playbook = await publishPlaybook(h);
});
afterEach(() => setAiGateway(undefined));
afterAll(async () => {
  await h?.close();
});

/** A company with sales by customer as a dataset, and its payment terms in the Company Brain. */
async function companyWithData(): Promise<{
  org: Organisation;
  datasetId: string;
  termsId: string;
}> {
  const org = await freshOrganisation(h);
  const datasetId = await insertDataset(h, org.id, org.owner.id, ['Customer', 'Amount', 'Month']);
  const brain = await writeBrain(h, org.editor, [
    {
      typeId: 'hub.company.fact',
      data: { name: 'Payment terms', statement: 'Customers pay within 30 days of the invoice.' },
    },
  ]);
  return { org, datasetId, termsId: brain.entryIds[0]! };
}

async function industry(org: Organisation, industryCode: string) {
  await updateOrganization(h.db, org.owner, { organizationId: org.id, industryCode });
}

/** The number of queries `work` sends to the database. */
async function queriesDuring(work: () => Promise<unknown>): Promise<number> {
  let count = 0;
  const query = pg.Client.prototype.query;
  const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
    this: pg.Client,
    ...args: unknown[]
  ) {
    count += 1;
    return Reflect.apply(query, this, args) as unknown;
  } as typeof query);
  try {
    await work();
  } finally {
    spy.mockRestore();
  }
  return count;
}

describe('change request 043: the opportunity scan', () => {
  it('reads each release once: a later scan works from what it kept', async () => {
    // Review after the plumbing, progress and scan, finding 7: every scan read every release again.
    await publishPlaybook(h);
    await publishPlaybook(h);
    const c = await companyWithData();
    forgetReleaseNeeds();
    let first: unknown;
    let second: unknown;
    const cold = await queriesDuring(async () => {
      first = await scanOpportunities(h.db, c.org.viewer, {});
    });
    const warm = await queriesDuring(async () => {
      second = await scanOpportunities(h.db, c.org.viewer, {});
    });
    expect(second).toEqual(first);
    const scanned = (first as unknown[]).length;
    expect(scanned).toBeGreaterThanOrEqual(3);
    // At least one query fewer for every playbook: its release is not read again.
    expect(cold - warm).toBeGreaterThanOrEqual(scanned);
  });

  it('with nothing known, the playbook is a low fit; with the company’s data it is strong, and says why', async () => {
    const empty = await freshOrganisation(h);
    const before = await scanOpportunities(h.db, empty.viewer, {});
    const first = before.find((o) => o.repository.id === playbook.repositoryId);
    expect(first).toMatchObject({
      fit: 'low',
      needs: { total: 3, met: 0, likely: 0, missing: 3, essentialMissing: 1 },
      release: { id: playbook.releaseId, version: '1.0' },
    });
    expect(first).not.toHaveProperty('requirements');

    const c = await companyWithData();
    const after = await scanOpportunities(h.db, c.org.viewer, {});
    const found = after.find((o) => o.repository.id === playbook.repositoryId)!;
    expect(found).toMatchObject({
      fit: 'strong',
      needs: { total: 3, met: 2, missing: 1, essentialMissing: 0 },
      recipes: [
        { title: 'Chase overdue invoices', ready: true, missing: [] },
        { title: 'Stock alert', ready: false, missing: ['Stock on hand'] },
      ],
    });
    expect(found.cautions.map((x) => x.text)).toEqual([
      'It applies when: Customers buy on credit.',
      'It does not work when: Sales are mostly in cash.',
      'Take care when: Sales are seasonal.',
    ]);
    expect(found.fork).toBeUndefined();

    const detail = await getOpportunity(h.db, c.org.viewer, {
      repositoryId: playbook.repositoryId,
    });
    const byTitle = new Map(detail.requirements.map((r) => [r.title, r]));
    expect(byTitle.get('Monthly sales by customer')!.match).toMatchObject({
      status: 'met',
      candidate: {
        source: { kind: 'dataset-column', datasetId: c.datasetId },
        label: 'Monthly sales',
        basis: 'verified-fact',
      },
    });
    expect(byTitle.get('Monthly sales by customer')!.match.reasons).toContain(
      'Has 2 of the 2 columns it needs: Customer, Amount.',
    );
    expect(byTitle.get('Payment terms')!.match).toMatchObject({
      status: 'met',
      candidate: { source: { kind: 'brain-entry', entryId: c.termsId }, basis: 'assumption' },
    });
    expect(byTitle.get('Stock on hand')!.match.status).toBe('missing');
  });

  it('another industry is a caution and keeps the fit below strong', async () => {
    const c = await companyWithData();
    await industry(c.org, 'wholesale');
    const found = await getOpportunity(h.db, c.org.viewer, { repositoryId: playbook.repositoryId });
    expect(found.fit).toBe('partial');
    expect(found.cautions[0]).toMatchObject({ kind: 'industry' });
    await industry(c.org, 'manufacturing.food-beverage');
    const fits = await getOpportunity(h.db, c.org.viewer, { repositoryId: playbook.repositoryId });
    expect(fits.fit).toBe('strong');
    expect(fits.cautions.some((x) => x.kind === 'industry')).toBe(false);
  });

  it('nothing of one company reaches another, and the publisher learns nothing', async () => {
    const c = await companyWithData();
    const other = await freshOrganisation(h);
    const counts = async () => {
      const notices = await h.owner.query(
        `select count(*)::int as n from notifications where org_id = $1`,
        [h.org.id],
      );
      const forks = await h.owner.query(
        `select fork_count from search_documents where repository_id = $1`,
        [playbook.repositoryId],
      );
      return { notices: notices.rows[0].n, forks: forks.rows[0].fork_count };
    };
    const before = await counts();
    await scanOpportunities(h.db, c.org.viewer, {});
    await getOpportunity(h.db, c.org.viewer, { repositoryId: playbook.repositoryId });
    expect(await counts()).toEqual(before);

    // The other company's scan knows nothing of the first company's data.
    const theirs = await getOpportunity(h.db, other.viewer, {
      repositoryId: playbook.repositoryId,
    });
    expect(theirs.fit).toBe('low');
    expect(JSON.stringify(theirs)).not.toContain(c.datasetId);
    expect(JSON.stringify(theirs)).not.toContain(c.termsId);

    // The publisher's own playbooks are left out of its own scan.
    const publisher = await scanOpportunities(h.db, h.org.viewer, {});
    expect(publisher.some((o) => o.repository.id === playbook.repositoryId)).toBe(false);

    // A private playbook of a third organisation, released but shared with no one, is never scanned.
    const hidden = await h.newRepository(h.outside.owner, {
      name: 'Private method',
      visibility: 'private',
    });
    await h.write(h.outside.editor, hidden.id, [
      {
        typeId: 'hub.data-requirement',
        data: { name: 'Monthly sales', description: 'Sales each month.', dataKind: 'table' },
      },
    ]);
    await createRelease(h.db, h.outside.approver, {
      repositoryId: hidden.id,
      version: '1.0',
      notes: 'First release',
    });
    const scan = await scanOpportunities(h.db, c.org.viewer, {});
    expect(scan.some((o) => o.repository.id === hidden.id)).toBe(false);
    await expectHubError(
      getOpportunity(h.db, c.org.viewer, { repositoryId: hidden.id }),
      'NOT_FOUND',
    );
    // Reading another organisation's opportunities is refused.
    await expectHubError(scanOpportunities(h.db, c.org.viewer, { orgId: other.id }), 'NOT_FOUND');
  });

  it('for a fork, suggests the company data for each requirement not linked yet, ready to link', async () => {
    const c = await companyWithData();
    const fork = await forkRepository(h.db, c.org.editor, {
      repositoryId: playbook.repositoryId,
      releaseId: playbook.releaseId,
      acceptLicence: true,
    });
    const listed = await scanOpportunities(h.db, c.org.viewer, {});
    expect(listed.find((o) => o.repository.id === playbook.repositoryId)?.fork).toEqual({
      repositoryId: fork.id,
      name: fork.name,
    });

    const suggestions = await listSuggestedLinks(h.db, c.org.editor, { repositoryId: fork.id });
    expect(suggestions.map((s) => [s.title, s.status, s.source.kind])).toEqual([
      ['Monthly sales by customer', 'met', 'dataset-column'],
      ['Payment terms', 'met', 'brain-entry'],
    ]);
    const sales = suggestions[0]!;
    await linkRequirement(h.db, c.org.editor, {
      repositoryId: fork.id,
      requirementId: sales.requirementId,
      source: sales.source,
    });
    const adaptation = await getAdaptation(h.db, c.org.editor, { repositoryId: fork.id });
    expect(adaptation.requirements.find((r) => r.entryId === sales.requirementId)?.linked).toBe(
      true,
    );
    const left = await listSuggestedLinks(h.db, c.org.editor, { repositoryId: fork.id });
    expect(left.map((s) => s.title)).toEqual(['Payment terms']);

    // Outside the forking organisation the fork is not found.
    await expectHubError(
      listSuggestedLinks(h.db, h.org.owner, { repositoryId: fork.id }),
      'NOT_FOUND',
    );
  });

  it('AI’s reason cites the playbook and the company’s own entries; anything citing nothing is dropped', async () => {
    const c = await companyWithData();
    await expectHubError(
      explainOpportunity(h.db, c.org.viewer, { repositoryId: playbook.repositoryId }),
      'AI_NOT_CONNECTED',
    );
    setAiGateway(createAiGateway({ provider: new ScriptedProvider({ connected: false }) }));
    await expectHubError(
      explainOpportunity(h.db, c.org.viewer, { repositoryId: playbook.repositoryId }),
      'AI_NOT_CONNECTED',
    );

    const provider = new AnsweringProvider((find) => ({
      statements: [
        {
          text: 'Your sales by customer and payment terms cover what chasing invoices needs.',
          citations: [find('Monthly sales by customer'), find('Payment terms')],
        },
        { text: 'It will double your cash.', citations: ['source-999'] },
      ],
    }));
    setAiGateway(createAiGateway({ provider }));
    const out = await explainOpportunity(h.db, c.org.viewer, {
      repositoryId: playbook.repositoryId,
    });
    expect(out.fit).toBe('strong');
    expect(out.statements).toHaveLength(1);
    expect(out.statements[0]!.text).toBe(
      'Your sales by customer and payment terms cover what chasing invoices needs.',
    );
    expect(out.statements[0]!.sources.map((s) => s.entryId)).toContain(playbook.ids.sales);
    expect(out.aiCallId).toBeTruthy();

    // The instructions name entries by id only; titles reach the model as sources.
    const request = provider.requests[0]!;
    expect(request.task).toContain(playbook.ids.sales);
    expect(request.task).not.toContain('Monthly sales by customer');
    expect(request.task).not.toContain('Monthly sales');

    // The call log lists only the playbook's entries and this company's own.
    const calls = await withActor(h.db, c.org.viewer, (tx) =>
      listAiCalls(tx, c.org.id, { purpose: OPPORTUNITY_PURPOSE }),
    );
    // The refused call while no model was connected is logged too; every call is checked.
    expect(calls.length).toBeGreaterThanOrEqual(1);
    const brainId = (
      await h.owner.query(`select id from repositories where org_id = $1 and kind = 'brain'`, [
        c.org.id,
      ])
    ).rows[0].id;
    for (const call of calls)
      for (const source of call.sources)
        expect([playbook.repositoryId, brainId]).toContain(
          (source as { repositoryId: string }).repositoryId,
        );
  });
});
