/** Specs and app actions for the validator and explain tests. */
import {
  STEP_KIND_LABELS,
  type AutomationSpec,
  type Connection,
  type ConnectorDefinition,
  type Step,
  type StepKind,
} from '@hub/contracts';
import { createToolAccess, type SpecIssue } from '../src/index.js';

export const IDS = {
  connection: '1d7e1f3c-0000-4000-8000-000000000001',
  otherConnection: '1d7e1f3c-0000-4000-8000-000000000002',
  brainEntry: '2b1c3d4e-0000-4000-8000-000000000003',
  dataset: '3c2d4e5f-0000-4000-8000-000000000004',
  requirement: '4d3e5f60-0000-4000-8000-000000000005',
  automation: '5e4f6071-0000-4000-8000-000000000006',
  otherAutomation: '6f507182-0000-4000-8000-000000000007',
  decisionRule: '70618293-0000-4000-8000-000000000008',
};

/** A payments app with a read, a write and a consequential action. */
export const PAYMENTS_APP: ConnectorDefinition = {
  id: 'wp26-payments',
  version: 1,
  name: 'Payments app',
  category: 'banking',
  description: 'Pays suppliers.',
  status: 'available',
  auth: { kind: 'none' },
  tools: [
    {
      id: 'list-invoices',
      name: 'List invoices',
      description: 'Lists unpaid invoices.',
      risk: 'read',
      input: { fields: [{ key: 'limit', label: 'Limit', kind: 'number' }] },
      output: { fields: [{ key: 'total', label: 'Total', kind: 'number' }] },
      operation: { kind: 'builtin', handler: 'wp26-payments.list-invoices' },
    },
    {
      id: 'tag-invoice',
      name: 'Tag an invoice',
      description: 'Adds a tag to an invoice.',
      risk: 'write',
      input: { fields: [{ key: 'tag', label: 'Tag', kind: 'text', required: true }] },
      output: { fields: [] },
      operation: { kind: 'builtin', handler: 'wp26-payments.tag-invoice' },
    },
    {
      id: 'pay-supplier',
      name: 'Pay a supplier',
      description: 'Sends a payment.',
      risk: 'consequential',
      input: {
        fields: [
          { key: 'supplier', label: 'Supplier', kind: 'text', required: true },
          { key: 'amount', label: 'Amount', kind: 'number', required: true },
        ],
      },
      output: { fields: [] },
      operation: { kind: 'builtin', handler: 'wp26-payments.pay-supplier' },
    },
  ],
};

export const PAYMENTS_CONNECTION: Connection = {
  id: IDS.connection,
  orgId: '00000000-0000-4000-8000-0000000000aa',
  connectorId: PAYMENTS_APP.id,
  connectorVersion: 1,
  name: 'Company bank',
  status: 'connected',
  grantedToolIds: ['list-invoices', 'tag-invoice', 'pay-supplier'],
  createdBy: 'someone',
  createdAt: '2026-11-01T00:00:00.000Z',
};

/** Every payments action connected and allowed. */
export const TOOLS = createToolAccess([PAYMENTS_CONNECTION], [PAYMENTS_APP]);

/** One step of each kind, valid on its own, by kind. */
export function stepOf(kind: StepKind, id: string = kind): Step {
  const base = { id, label: `${STEP_KIND_LABELS[kind]} step` };
  switch (kind) {
    case 'read-data':
      return {
        ...base,
        kind,
        config: { source: { kind: 'dataset', datasetId: IDS.dataset }, filter: 'row.amount > 0' },
      };
    case 'calculate':
      return { ...base, kind, config: { expression: 'inputs.revenue * 0.2', unit: 'GBP' } };
    case 'rule':
      return {
        ...base,
        kind,
        config: {
          rules: [
            { when: 'inputs.revenue > 1000', output: 'large', label: 'Large customer' },
            { when: 'inputs.revenue > 100', output: 'medium' },
          ],
          default: 'small',
        },
      };
    case 'branch':
      return {
        ...base,
        kind,
        config: {
          cases: [{ when: 'inputs.revenue > 0', goto: 'end-step', label: 'Has revenue' }],
          otherwise: 'end',
        },
      };
    case 'ai-task':
      return {
        ...base,
        kind,
        config: {
          purpose: 'Summarise the month',
          instructions: 'Write a short summary of the month for the board.',
          inputs: { revenue: { expr: 'inputs.revenue' } },
          output: { fields: [{ key: 'summary', label: 'Summary', kind: 'text', required: true }] },
          requireCitations: true,
        },
      };
    case 'approval':
      return {
        ...base,
        kind,
        config: {
          approvers: { roles: ['owner', 'approver'] },
          message: 'Please approve.',
          timeoutHours: 48,
        },
      };
    case 'report':
      return {
        ...base,
        kind,
        config: {
          title: 'Monthly summary',
          sections: [{ heading: 'Revenue', body: { expr: '$string(inputs.revenue)' } }],
          shareWith: { roles: ['admin'] },
        },
      };
    case 'notify':
      return { ...base, kind, config: { recipients: { roles: ['admin'] }, message: 'Done.' } };
    case 'email':
      return {
        ...base,
        kind,
        config: {
          to: { roles: ['owner'] },
          subject: 'Monthly summary',
          body: { expr: '"Revenue: " & $string(inputs.revenue)' },
        },
      };
    case 'connector-tool':
      return {
        ...base,
        kind,
        config: { connectionId: IDS.connection, toolId: 'tag-invoice', input: { tag: 'reviewed' } },
      };
    case 'for-each':
      return {
        ...base,
        kind,
        config: {
          items: 'inputs.lines',
          maxItems: 50,
          as: 'line',
          steps: [
            {
              id: `${id}-inner`,
              kind: 'calculate',
              label: 'Line total',
              config: { expression: 'item.amount * 2' },
            },
          ],
        },
      };
  }
}

/** A valid company automation with the given steps (and a last step "end-step"). */
export function specWith(steps: Step[], extra: Partial<AutomationSpec> = {}): AutomationSpec {
  return {
    specVersion: 1,
    name: 'Month end',
    description: 'Closes the month.',
    trigger: { kind: 'manual' },
    inputs: [
      {
        key: 'revenue',
        label: 'Revenue',
        kind: 'number',
        binding: { kind: 'run-input' },
        required: true,
      },
      {
        key: 'lines',
        label: 'Invoice lines',
        kind: 'list',
        binding: { kind: 'constant', value: [] },
      },
    ],
    steps: [
      ...steps,
      {
        id: 'end-step',
        kind: 'notify',
        label: 'Tell the team',
        config: { recipients: { roles: ['editor'] }, message: 'Finished.' },
      },
    ],
    ...extra,
  };
}

/** A spec with one step of every kind. */
export function everyKindSpec(): AutomationSpec {
  return specWith([
    stepOf('read-data'),
    stepOf('calculate'),
    stepOf('rule'),
    stepOf('ai-task'),
    stepOf('approval'),
    stepOf('report'),
    stepOf('notify'),
    stepOf('email'),
    stepOf('connector-tool'),
    stepOf('for-each'),
    stepOf('branch'),
  ]);
}

/** A deep copy to change. */
export function copy<T>(value: T): T {
  return structuredClone(value);
}

/** The issues of a rule, as "rule stepId: message" lines, for readable failures. */
export function summarise(issues: readonly SpecIssue[]): string[] {
  return issues.map((i) => `${i.rule} ${i.stepId ?? '-'} ${i.field}: ${i.message}`);
}
