/**
 * Fixtures for the automation generation tests (WP-33), on the repository harness: an expert's
 * playbook (h.org) with data requirements, a parameter, a decision rule and three automation
 * recipes (two with a workflow template, one without), released as 1.0; and companies that fork
 * it, with their own dataset and Company Brain, and their data linked through core/adaptation.
 */
import { randomUUID } from 'node:crypto';
import type { AutomationSpec } from '@hub/contracts';
import { createRelease, forkRepository, linkRequirement } from '../src/index.js';
import { freshOrganisation, insertDataset, stated, writeBrain } from './brain-fixtures.js';
import type { Organisation, RepositoryHarness } from './repositories-fixtures.js';

/** Entry ids of the playbook, the same in every fork. */
export interface GenerationIds {
  /** Data requirement "Monthly sales by customer": a table, essential. */
  sales: string;
  /** Data requirement "Payment terms": text. */
  terms: string;
  /** Data requirement "Stock on hand": a number. */
  stock: string;
  /** Parameter "Target debtor days", default 45. */
  debtorDays: string;
  /** Decision rule "Escalate late payers". */
  escalate: string;
  /** Recipe "Chase overdue invoices": a template needing sales and terms, using debtor days. */
  chase: string;
  /** Recipe "Stock alert": a template needing stock on hand. */
  alert: string;
  /** Recipe "Monthly debtor review": no template, needs sales. */
  review: string;
}

export interface GenerationPlaybook {
  repositoryId: string;
  releaseId: string;
  ids: GenerationIds;
}

/** The workflow template of "Chase overdue invoices": requirement bindings for what it needs. */
export function chaseTemplate(ids: GenerationIds): AutomationSpec {
  return {
    specVersion: 1,
    name: 'Chase overdue invoices',
    trigger: { kind: 'schedule', cron: '0 8 * * 1', timezone: 'Europe/London' },
    inputs: [
      {
        key: 'sales',
        label: 'Monthly sales by customer',
        kind: 'table',
        binding: { kind: 'requirement', entryId: ids.sales },
      },
      {
        key: 'terms',
        label: 'Payment terms',
        kind: 'text',
        binding: { kind: 'requirement', entryId: ids.terms },
      },
      {
        key: 'target',
        label: 'Target debtor days',
        kind: 'number',
        binding: { kind: 'parameter', entryId: ids.debtorDays },
      },
    ],
    steps: [
      {
        id: 'late',
        kind: 'calculate',
        label: 'Find customers to chase',
        config: {
          expression: '($target := inputs.target; [inputs.sales[amount > $target]])',
          outputKind: 'table',
        },
      },
      {
        id: 'tell',
        kind: 'notify',
        label: 'Tell the finance team',
        config: {
          recipients: { roles: ['owner'] },
          message: { expr: '"Customers to chase: " & $string($count(steps.late.output))' },
        },
      },
    ],
  };
}

function alertTemplate(ids: GenerationIds): AutomationSpec {
  return {
    specVersion: 1,
    name: 'Stock alert',
    trigger: { kind: 'manual' },
    inputs: [
      {
        key: 'stock',
        label: 'Stock on hand',
        kind: 'number',
        binding: { kind: 'requirement', entryId: ids.stock },
      },
    ],
    steps: [
      {
        id: 'warn',
        kind: 'notify',
        label: 'Warn the buyer',
        config: { recipients: { roles: ['editor'] }, message: 'Stock is running low.' },
      },
    ],
  };
}

/** The expert's playbook (h.org), public, with release 1.0. */
export async function publishGenerationPlaybook(h: RepositoryHarness): Promise<GenerationPlaybook> {
  const ids: GenerationIds = {
    sales: randomUUID(),
    terms: randomUUID(),
    stock: randomUUID(),
    debtorDays: randomUUID(),
    escalate: randomUUID(),
    chase: randomUUID(),
    alert: randomUUID(),
    review: randomUUID(),
  };
  const repository = await h.newRepository(h.org.owner, {
    name: 'Collections playbook',
    visibility: 'public',
    licence: 'cc-by-4.0',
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
          description: 'The terms customers pay on.',
          dataKind: 'text',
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
        entryId: ids.escalate,
        typeId: 'hub.decision-rule',
        data: {
          name: 'Escalate late payers',
          when: 'An invoice is 30 days late.',
          then: 'The finance lead calls the customer.',
        },
      },
      {
        entryId: ids.chase,
        typeId: 'hub.automation-recipe',
        data: {
          name: 'Chase overdue invoices',
          purpose: 'Every Monday, tell the finance team which customers to chase.',
          requires: [{ entryId: ids.sales }, { entryId: ids.terms }],
          parameters: [{ entryId: ids.debtorDays }],
          uses: [{ entryId: ids.escalate }],
          specTemplate: chaseTemplate(ids),
        },
      },
      {
        entryId: ids.alert,
        typeId: 'hub.automation-recipe',
        data: {
          name: 'Stock alert',
          purpose: 'Warn the buyer when stock runs low.',
          requires: [{ entryId: ids.stock }],
          specTemplate: alertTemplate(ids),
        },
      },
      {
        entryId: ids.review,
        typeId: 'hub.automation-recipe',
        data: {
          name: 'Monthly debtor review',
          purpose: 'Each month, a report of what customers owe.',
          outline: 'Read the sales, add up what each customer owes, save a report.',
          requires: [{ entryId: ids.sales }],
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
  return { repositoryId: repository.id, releaseId: release.id, ids };
}

/** A company with a fork of the playbook, its sales dataset and a Company Brain. */
export interface GenerationCompany {
  org: Organisation;
  forkId: string;
  datasetId: string;
  brainId: string;
  /** A verified fact: "Customers pay in 30 days". */
  termsFact: string;
}

/**
 * A fresh company that forks the playbook, uploads its sales and states its payment terms. With
 * `linked`, sales and terms are linked to them (stock on hand is never linked).
 */
export async function generationCompany(
  h: RepositoryHarness,
  playbook: GenerationPlaybook,
  options: { linked?: boolean } = {},
): Promise<GenerationCompany> {
  const org = await freshOrganisation(h);
  const fork = await forkRepository(h.db, org.editor, {
    repositoryId: playbook.repositoryId,
    releaseId: playbook.releaseId,
    acceptLicence: true,
  });
  const datasetId = await insertDataset(h, org.id, org.owner.id, ['customer', 'amount']);
  await h.owner.query(
    `insert into dataset_rows (dataset_version_id, org_id, row_number, data)
     select v.id, v.org_id, r.n, r.data
       from dataset_versions v,
            (values (1, '{"customer": "Acme", "amount": 1200}'::jsonb),
                    (2, '{"customer": "Brill", "amount": 30}'::jsonb)) as r(n, data)
      where v.dataset_id = $1`,
    [datasetId],
  );
  await h.owner.query(`update dataset_versions set row_count = 2 where dataset_id = $1`, [
    datasetId,
  ]);
  const brain = await writeBrain(h, org.editor, [
    {
      typeId: 'hub.company.fact',
      data: { name: 'Customers pay in 30 days', statement: 'Our terms are 30 days.' },
      provenance: { basis: 'verified-fact', sources: [stated(org.editor)] },
    },
  ]);
  const company: GenerationCompany = {
    org,
    forkId: fork.id,
    datasetId,
    brainId: brain.repositoryId,
    termsFact: brain.entryIds[0]!,
  };
  if (options.linked) {
    await linkRequirement(h.db, org.editor, {
      repositoryId: fork.id,
      requirementId: playbook.ids.sales,
      source: { kind: 'dataset-column', datasetId, column: 'amount' },
    });
    await linkRequirement(h.db, org.editor, {
      repositoryId: fork.id,
      requirementId: playbook.ids.terms,
      source: { kind: 'brain-entry', entryId: company.termsFact },
    });
  }
  return company;
}
