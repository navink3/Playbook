/**
 * The world the cross-surface isolation tests probe: two companies and a portfolio owner, each with
 * everything a company keeps private, on the REST API's test harness. Set-up goes through the
 * @playbook/core services as each organisation's own people; every probe then goes through a surface
 * (REST, MCP, search, notifications, export, the AI call log).
 *
 * - Larkspur Growth Fund (the portfolio owner) publishes a public playbook, shares it with its
 *   portfolio and invites both companies, who accept.
 * - Thistlewick Provisions and Oxbury Tannery each fork the playbook and keep, all marked with a
 *   word of their own (their "secret"): a private note and a data link in the fork, a private
 *   repository (released, so it is in their own library), a change request in it, a dataset, a
 *   Company Brain fact, a metric not shared and one shared with the portfolio, an automation with
 *   a test run, and an AI answer from their Company Brain (the scripted provider).
 * - The fund then releases 1.1 (both forks hear of it) and recommends it to the portfolio.
 *
 * Nothing any organisation is not allowed to see should ever carry another's secret or ids.
 */
import { randomBytes } from 'node:crypto';
import { ScriptedProvider, createAiGateway } from '@playbook/ai';
import type { Actor } from '@playbook/contracts';
import {
  ANSWER_PURPOSE,
  addShare,
  askQuestion,
  createAutomation,
  createChangeRequest,
  createDataset,
  createDraft,
  createGroup,
  createRelease,
  createRepository,
  deleteDraft,
  ensureBrain,
  forkRepository,
  inviteGroupMember,
  linkRequirement,
  listReleases,
  publishDraft,
  putBrainEntry,
  putDraftEntry,
  recommendUpdate,
  respondToGroupInvitation,
  saveVersion,
  setAiGateway,
  shareMetric,
  testRunAutomation,
} from '@playbook/core';
import type { ApiHarness, Organisation } from './web.js';

/** A word no other organisation's data, and no other test file, uses. */
const word = (stem: string) => `${stem}${randomBytes(3).toString('hex')}`;

export interface Company {
  org: Organisation;
  /** The word in every private thing this company keeps. */
  secret: string;
  /** Tokens with every scope, for the owner and the viewer. */
  ownerToken: string;
  viewerToken: string;
  forkId: string;
  noteEntryId: string;
  dataLinkEntryId: string;
  privateRepositoryId: string;
  changeRequestNumber: number;
  datasetId: string;
  brainId: string;
  factEntryId: string;
  hiddenMetricEntryId: string;
  sharedMetricEntryId: string;
  sharedMetricId: string;
  automationId: string;
  runId: string;
  answerId: string;
  aiCallIds: string[];
  /** Everything identifying this company's private things, for scanning responses. */
  privateIds(): string[];
}

export interface Fund {
  org: Organisation;
  ownerToken: string;
  viewerToken: string;
  playbookId: string;
  requirementEntryId: string;
  ruleEntryId: string;
  groupId: string;
}

export interface World {
  fund: Fund;
  a: Company;
  b: Company;
  /** The scripted provider behind the AI gateway while the world was made. */
  provider: ScriptedProvider;
}

/** Saves a draft's changes as one version, publishes it to the main version and closes it. */
async function publish(h: ApiHarness, actor: Actor, repositoryId: string, draftId: string) {
  await saveVersion(h.db, actor, { repositoryId, draftId, message: 'Set up for the test' });
  await publishDraft(h.db, actor, { repositoryId, draftId });
  await deleteDraft(h.db, actor, { repositoryId, draftId });
}

/** Writes entries into a repository's main version through one draft; their entry ids. */
async function write(
  h: ApiHarness,
  actor: Actor,
  repositoryId: string,
  entries: { typeId: string; data: Record<string, unknown>; entryId?: string }[],
): Promise<string[]> {
  const draft = await createDraft(h.db, actor, { repositoryId, title: 'Set up' });
  const ids: string[] = [];
  for (const { entryId, ...entry } of entries)
    ids.push(
      (
        await putDraftEntry(h.db, actor, {
          repositoryId,
          draftId: draft.id,
          ...(entryId ? { entryId } : {}),
          entry,
        })
      ).entryId,
    );
  await publish(h, actor, repositoryId, draft.id);
  return ids;
}

/** Adds a Company Brain entry stated by the person, applied at once. */
async function brainEntry(
  h: ApiHarness,
  actor: Actor,
  typeId: string,
  data: Record<string, unknown>,
): Promise<string> {
  const put = await putBrainEntry(h.db, actor, {
    entry: { typeId, data },
    provenance: {
      basis: 'verified-fact',
      sources: [{ kind: 'person', userId: actor.id, statedAt: new Date().toISOString() }],
    },
  });
  await publish(h, actor, put.repositoryId, put.draftId);
  return put.entryId;
}

async function makeFund(h: ApiHarness): Promise<Fund> {
  const org = await h.organisation({ name: 'Larkspur Growth Fund' });
  const actor = org.owner;
  const playbook = await createRepository(h.db, actor, {
    name: 'Larkspur cash playbook',
    summary: 'Get paid sooner without upsetting customers.',
    visibility: 'public',
  });
  const [requirementEntryId, ruleEntryId] = await write(h, actor, playbook.id, [
    {
      typeId: 'hub.data-requirement',
      data: {
        name: 'Monthly sales by customer',
        description: 'What each customer bought, each month.',
        dataKind: 'table',
      },
    },
    {
      typeId: 'hub.decision-rule',
      data: {
        name: 'Chase overdue invoices',
        when: 'An invoice is 30 days overdue.',
        then: "Call the customer's finance team.",
      },
    },
  ]);
  await createRelease(h.db, actor, { repositoryId: playbook.id, version: '1.0' });
  const group = await createGroup(h.db, actor, {
    organizationId: org.id,
    kind: 'portfolio',
    name: 'Larkspur portfolio',
  });
  await addShare(h.db, actor, {
    repositoryId: playbook.id,
    granteeKind: 'group',
    granteeId: group.id,
  });
  return {
    org,
    ownerToken: await h.token(org.owner),
    viewerToken: await h.token(org.viewer),
    playbookId: playbook.id,
    requirementEntryId: requirementEntryId!,
    ruleEntryId: ruleEntryId!,
    groupId: group.id,
  };
}

async function makeCompany(
  h: ApiHarness,
  fund: Fund,
  provider: ScriptedProvider,
  name: string,
  stem: string,
): Promise<Company> {
  const org = await h.organisation({ name });
  const secret = word(stem);
  const owner = org.owner;
  const db = h.db;

  // Joins the fund's portfolio.
  await inviteGroupMember(db, fund.org.owner, { groupId: fund.groupId, orgSlug: org.slug });
  await respondToGroupInvitation(db, owner, { groupId: fund.groupId, accept: true });

  // Its own data: a dataset, Company Brain facts and metrics.
  const { dataset } = await createDataset(db, owner, {
    name: `${secret} sales ledger`,
    fileName: 'sales.csv',
    bytes: new Uint8Array(
      Buffer.from(`Customer,Amount\n${secret} Wholesale,1200\nBolt,800\n`, 'utf8'),
    ),
  });
  const brain = await ensureBrain(db, owner);
  const factEntryId = await brainEntry(h, owner, 'hub.company.fact', {
    name: `${secret} supplier contract`,
    statement: `Our ${secret} supplier contract renews in March.`,
  });
  const hiddenMetricEntryId = await brainEntry(h, owner, 'hub.company.metric', {
    name: `${secret} gross margin`,
    value: { value: 17, unit: 'percent' },
    asOf: '2026-10-31',
  });
  const sharedMetricEntryId = await brainEntry(h, owner, 'hub.company.metric', {
    name: 'Days sales outstanding',
    value: { value: 52, unit: 'day' },
    asOf: '2026-10-31',
  });
  const shared = await shareMetric(db, owner, {
    groupId: fund.groupId,
    brainEntryId: sharedMetricEntryId,
    label: 'Days sales outstanding',
  });

  // A fork of the fund's playbook, with a private note and its data linked.
  const [release] = await listReleases(db, owner, { repositoryId: fund.playbookId });
  const fork = await forkRepository(db, owner, {
    repositoryId: fund.playbookId,
    releaseId: release!.id,
    name: `${secret} cash playbook`,
    acceptLicence: true,
  });
  const [noteEntryId] = await write(h, owner, fork.id, [
    {
      typeId: 'hub.private-note',
      data: {
        name: `${secret} note on chasing`,
        about: { entryId: fund.ruleEntryId },
        body: `Never chase ${secret} Wholesale before the quarter ends.`,
      },
    },
  ]);
  const linked = await linkRequirement(db, owner, {
    repositoryId: fork.id,
    requirementId: fund.requirementEntryId,
    source: { kind: 'dataset-column', datasetId: dataset.id, column: 'amount' },
  });

  // A private repository, released, with a change request waiting for review.
  const hidden = await createRepository(db, owner, {
    name: `${secret} pricing playbook`,
    summary: `How ${secret} prices its contracts.`,
  });
  await write(h, owner, hidden.id, [
    {
      typeId: 'hub.principle',
      data: { name: `${secret} margin first`, statement: `Price ${secret} contracts for margin.` },
    },
  ]);
  await createRelease(db, owner, { repositoryId: hidden.id, version: '1.0' });
  const draft = await createDraft(db, org.editor, {
    repositoryId: hidden.id,
    title: `${secret} discounts`,
  });
  await putDraftEntry(db, org.editor, {
    repositoryId: hidden.id,
    draftId: draft.id,
    entry: {
      typeId: 'hub.principle',
      data: { name: `${secret} discount floor`, statement: `No ${secret} discount above 5%.` },
    },
  });
  await saveVersion(db, org.editor, {
    repositoryId: hidden.id,
    draftId: draft.id,
    message: `${secret} discount floor`,
  });
  const changeRequest = await createChangeRequest(db, org.editor, {
    repositoryId: hidden.id,
    draftId: draft.id,
    title: `${secret} discount floor`,
  });

  // An automation in the Company Brain, with a test run queued.
  const automation = await createAutomation(db, owner, {
    repositoryId: brain.id,
    name: `${secret} payment run`,
    spec: {
      specVersion: 1,
      name: `${secret} payment run`,
      trigger: { kind: 'manual' },
      inputs: [],
      steps: [
        {
          id: 'total',
          kind: 'calculate',
          label: `Add up the ${secret} payments`,
          config: { expression: '4200 + 800' },
        },
      ],
    },
  });
  const run = await testRunAutomation(db, owner, { automationId: automation.id });

  // An AI answer from its own Company Brain, through the scripted provider.
  const before = provider.requests.length;
  provider.queue(ANSWER_PURPOSE, {
    output: { statements: [{ text: 'The contract renews in March.', citations: ['source-1'] }] },
  });
  const answer = await askQuestion(db, owner, {
    scope: { kind: 'brain', repositoryId: brain.id },
    question: 'When does our supplier contract renew?',
  });
  if (provider.requests.length !== before + 1)
    throw new Error('The answer did not reach the scripted provider.');
  const calls = await h.owner.query<{ id: string }>(`select id from ai_calls where org_id = $1`, [
    org.id,
  ]);

  const company: Company = {
    org,
    secret,
    ownerToken: await h.token(org.owner),
    viewerToken: await h.token(org.viewer),
    forkId: fork.id,
    noteEntryId: noteEntryId!,
    dataLinkEntryId: linked.link.id,
    privateRepositoryId: hidden.id,
    changeRequestNumber: changeRequest.number,
    datasetId: dataset.id,
    brainId: brain.id,
    factEntryId,
    hiddenMetricEntryId,
    sharedMetricEntryId,
    sharedMetricId: shared.id,
    automationId: automation.id,
    runId: run.id,
    answerId: answer.id,
    aiCallIds: calls.rows.map((r) => r.id),
    privateIds() {
      return [
        this.forkId,
        this.noteEntryId,
        this.dataLinkEntryId,
        this.privateRepositoryId,
        this.datasetId,
        this.brainId,
        this.factEntryId,
        this.hiddenMetricEntryId,
        this.sharedMetricEntryId,
        this.automationId,
        this.runId,
        this.answerId,
        ...this.aiCallIds,
      ];
    },
  };
  return company;
}

/** Makes the world: the fund, both companies, then the fund's release 1.1 and recommendation. */
export async function makeWorld(h: ApiHarness): Promise<World> {
  const provider = new ScriptedProvider();
  setAiGateway(createAiGateway({ provider }));
  try {
    const fund = await makeFund(h);
    const a = await makeCompany(h, fund, provider, 'Thistlewick Provisions', 'thistle');
    const b = await makeCompany(h, fund, provider, 'Oxbury Tannery', 'oxbury');

    await write(h, fund.org.owner, fund.playbookId, [
      {
        entryId: fund.ruleEntryId,
        typeId: 'hub.decision-rule',
        data: {
          name: 'Chase overdue invoices',
          when: 'An invoice is 30 days overdue.',
          then: "Call the customer's finance team every Monday until it is paid.",
        },
      },
    ]);
    const release = await createRelease(h.db, fund.org.owner, {
      repositoryId: fund.playbookId,
      version: '1.1',
    });
    await recommendUpdate(h.db, fund.org.owner, {
      groupId: fund.groupId,
      repositoryId: fund.playbookId,
      releaseId: release.id,
      message: 'Take 1.1: weekly chasing.',
    });
    return { fund, a, b, provider };
  } finally {
    setAiGateway(undefined);
  }
}

/** Every place a text holds one of the company's secret word or private ids. */
export function leaks(text: string, company: Company): string[] {
  const found: string[] = [];
  if (text.toLowerCase().includes(company.secret.toLowerCase())) found.push(company.secret);
  for (const id of company.privateIds()) if (text.includes(id)) found.push(id);
  return found;
}
