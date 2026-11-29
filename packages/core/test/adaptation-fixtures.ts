/**
 * Fixtures for the adaptation tests, on the repository harness: an expert's playbook with data
 * requirements, parameters, conditions of where it applies, automation recipes, a step and a
 * decision rule, released as 1.0 by h.org; companies that fork it, with their own Company Brain,
 * dataset and connection; and a provider for the tests that answers from the prompt it is given,
 * finding source ids by the titles in its source blocks.
 */
import { randomUUID } from 'node:crypto';
import type { ProviderRequest, ProviderResult, AiProvider } from '@playbook/ai';
import { createRelease, forkRepository, updateRepository } from '../src/index.js';
import {
  freshOrganisation,
  insertConnection,
  insertDataset,
  stated,
  writeBrain,
} from './brain-fixtures.js';
import type { Organisation, RepositoryHarness } from './repositories-fixtures.js';

/** Entry ids of the playbook, the same in every fork. */
export interface PlaybookIds {
  /** Data requirement "Monthly sales by customer", essential. */
  sales: string;
  /** Data requirement "Payment terms". */
  terms: string;
  /** Data requirement "Stock on hand". */
  stock: string;
  /** Parameter "Target debtor days". */
  debtorDays: string;
  /** Parameter "Chasing tone". */
  tone: string;
  /** Applies when "Customers buy on credit", checked with payment terms. */
  credit: string;
  /** Does not work when "Sales are mostly in cash", no data to check it. */
  cash: string;
  /** Take care when "Sales are seasonal", checked with monthly sales. */
  seasonal: string;
  /** Recipe "Chase overdue invoices", needs sales and terms, uses debtor days. */
  chase: string;
  /** Recipe "Stock alert", needs stock on hand. */
  alert: string;
  /** Step "Review debtors". */
  review: string;
  /** Decision rule "Escalate late payers". */
  escalate: string;
}

export interface Playbook {
  repositoryId: string;
  releaseId: string;
  ids: PlaybookIds;
}

/** The expert's playbook (h.org), public, with release 1.0. */
export async function publishPlaybook(h: RepositoryHarness): Promise<Playbook> {
  const ids: PlaybookIds = {
    sales: randomUUID(),
    terms: randomUUID(),
    stock: randomUUID(),
    debtorDays: randomUUID(),
    tone: randomUUID(),
    credit: randomUUID(),
    cash: randomUUID(),
    seasonal: randomUUID(),
    chase: randomUUID(),
    alert: randomUUID(),
    review: randomUUID(),
    escalate: randomUUID(),
  };
  const repository = await h.newRepository(h.org.owner, {
    name: 'Debtor collection playbook',
    visibility: 'public',
    licence: 'cc-by-4.0',
    industryCodes: ['manufacturing'],
  });
  await h.write(
    h.org.editor,
    repository.id,
    [
      {
        entryId: ids.sales,
        typeId: 'hub.data-requirement',
        data: {
          name: 'Monthly sales by customer',
          description: 'Sales for each customer, each month.',
          dataKind: 'table',
          essential: true,
          columns: [{ name: 'Customer' }, { name: 'Amount' }],
        },
      },
      {
        entryId: ids.terms,
        typeId: 'hub.data-requirement',
        data: {
          name: 'Payment terms',
          description: 'The terms each customer pays on.',
          dataKind: 'text',
          essential: false,
        },
      },
      {
        entryId: ids.stock,
        typeId: 'hub.data-requirement',
        data: { name: 'Stock on hand', description: 'Units in the warehouse.', dataKind: 'number' },
      },
      {
        entryId: ids.debtorDays,
        typeId: 'hub.parameter',
        data: {
          name: 'Target debtor days',
          description: 'How quickly customers should pay.',
          valueKind: 'number',
          defaultNumber: 45,
        },
      },
      {
        entryId: ids.tone,
        typeId: 'hub.parameter',
        data: {
          name: 'Chasing tone',
          description: 'How firm reminders are.',
          valueKind: 'text',
          defaultText: 'Polite',
        },
      },
      {
        entryId: ids.credit,
        typeId: 'hub.applicability-condition',
        data: {
          name: 'Customers buy on credit',
          effect: 'applies-when',
          description: 'Most customers pay after delivery.',
          inputs: [{ entryId: ids.terms }],
        },
      },
      {
        entryId: ids.cash,
        typeId: 'hub.applicability-condition',
        data: {
          name: 'Sales are mostly in cash',
          effect: 'fails-when',
          description: 'There is nothing to collect when customers pay at once.',
        },
      },
      {
        entryId: ids.seasonal,
        typeId: 'hub.applicability-condition',
        data: {
          name: 'Sales are seasonal',
          effect: 'caution-when',
          description: 'Debtors swing with the season.',
          inputs: [{ entryId: ids.sales }],
        },
      },
      {
        entryId: ids.chase,
        typeId: 'hub.automation-recipe',
        data: {
          name: 'Chase overdue invoices',
          purpose: 'Remind customers whose invoices are late.',
          requires: [{ entryId: ids.sales }, { entryId: ids.terms }],
          parameters: [{ entryId: ids.debtorDays }],
        },
      },
      {
        entryId: ids.alert,
        typeId: 'hub.automation-recipe',
        data: {
          name: 'Stock alert',
          purpose: 'Warn when stock runs low.',
          requires: [{ entryId: ids.stock }],
        },
      },
      {
        entryId: ids.review,
        typeId: 'hub.step',
        data: { name: 'Review debtors', instructions: 'Review the debtor list every week.' },
      },
      {
        entryId: ids.escalate,
        typeId: 'hub.decision-rule',
        data: {
          name: 'Escalate late payers',
          when: 'An invoice is 30 days late.',
          then: 'The finance lead calls the customer.',
        },
      },
    ],
    'The playbook',
  );
  const release = await createRelease(h.db, h.org.approver, {
    repositoryId: repository.id,
    version: '1.0',
    notes: 'First release',
  });
  await updateRepository(h.db, h.org.owner, {
    repositoryId: repository.id,
    acceptsContributions: true,
  });
  return { repositoryId: repository.id, releaseId: release.id, ids };
}

/** A company with a fork of the playbook, a dataset, a connection and a Company Brain. */
export interface Company {
  org: Organisation;
  forkId: string;
  datasetId: string;
  connectionId: string;
  brainId: string;
  /** A fact stated as an assumption: "Customers pay in 60 days". */
  assumedFact: string;
  /** A fact verified by the company: "Debtor days last quarter". */
  verifiedFact: string;
}

export async function companyWithFork(h: RepositoryHarness, playbook: Playbook): Promise<Company> {
  const org = await freshOrganisation(h);
  const fork = await forkRepository(h.db, org.editor, {
    repositoryId: playbook.repositoryId,
    releaseId: playbook.releaseId,
    acceptLicence: true,
  });
  const datasetId = await insertDataset(h, org.id, org.owner.id, ['customer', 'amount']);
  const connectionId = await insertConnection(h, org.id, org.owner.id);
  const brain = await writeBrain(h, org.editor, [
    {
      typeId: 'hub.company.fact',
      data: { name: 'Customers pay in 60 days', statement: 'Most customers pay in 60 days.' },
    },
    {
      typeId: 'hub.company.fact',
      data: { name: 'Debtor days last quarter', statement: 'Debtor days were 58 last quarter.' },
      provenance: { basis: 'verified-fact', sources: [stated(org.editor)] },
    },
  ]);
  return {
    org,
    forkId: fork.id,
    datasetId,
    connectionId,
    brainId: brain.repositoryId,
    assumedFact: brain.entryIds[0]!,
    verifiedFact: brain.entryIds[1]!,
  };
}

/**
 * A provider for the tests that builds its answer from the prompt: `find(title)` is the id of the
 * source block whose title starts with that entry title. Every request is kept.
 */
export class AnsweringProvider implements AiProvider {
  readonly name = 'scripted';
  readonly connected = true;
  readonly requests: ProviderRequest[] = [];

  constructor(
    private readonly answer: (find: (title: string) => string, request: ProviderRequest) => unknown,
  ) {}

  async generateStructured(request: ProviderRequest): Promise<ProviderResult> {
    this.requests.push(request);
    const find = (title: string) => {
      const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = new RegExp(`<source id="(source-\\d+)"[^>]*>\\nTitle: ${escaped} \\(`).exec(
        request.context,
      );
      if (!match) throw new Error(`No source titled "${title}" in the prompt.`);
      return match[1]!;
    };
    return {
      text: JSON.stringify(this.answer(find, request)),
      model: 'scripted',
      usage: { inputTokens: 0, outputTokens: 0 },
      costUsd: 0,
      refused: false,
    };
  }
}
