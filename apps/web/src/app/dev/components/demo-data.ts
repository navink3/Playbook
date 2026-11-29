/**
 * Demonstration data for the component gallery and the design system tests. Development only:
 * nothing here ships as product content.
 */
import type {
  Authorship,
  EntryTypeDefinition,
  PlaybookErrorShape,
  ResolvedSource,
} from '@playbook/contracts';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A type with one field of every metamodel field kind, plus lists and nested groups. */
export const EVERY_KIND_TYPE: EntryTypeDefinition = {
  id: 'dev.every-field-kind',
  version: 1,
  label: 'Every field kind',
  pluralLabel: 'Every field kind',
  description: 'A demonstration type with one field of each kind.',
  category: 'company',
  sharingClass: 'company-private',
  allowedIn: ['brain'],
  titleField: 'name',
  fields: [
    { key: 'name', label: 'Name', kind: 'text', required: true, maxLength: 200 },
    { key: 'summary', label: 'Summary', kind: 'text', multiline: true },
    {
      key: 'body',
      label: 'Explanation',
      kind: 'richText',
      description: 'The full explanation, in your own words.',
    },
    { key: 'headcount', label: 'Headcount', kind: 'number', integer: true, minimum: 0 },
    { key: 'critical', label: 'Critical to the business', kind: 'boolean' },
    { key: 'reviewOn', label: 'Review on', kind: 'date' },
    { key: 'lastChecked', label: 'Last checked', kind: 'datetime' },
    {
      key: 'priority',
      label: 'Priority',
      kind: 'choice',
      options: [
        { value: 'high', label: 'High' },
        { value: 'medium', label: 'Medium' },
        { value: 'low', label: 'Low' },
      ],
    },
    {
      key: 'regions',
      label: 'Regions',
      kind: 'choice',
      many: true,
      options: [
        { value: 'uk', label: 'United Kingdom' },
        { value: 'europe', label: 'Europe' },
        { value: 'americas', label: 'Americas' },
      ],
    },
    { key: 'revenue', label: 'Annual revenue', kind: 'quantity', dimension: 'currency' },
    { key: 'reportingUnit', label: 'Reporting period', kind: 'unit', dimension: 'duration' },
    { key: 'industry', label: 'Industry', kind: 'industry' },
    { key: 'related', label: 'Related entry', kind: 'reference', targetTypes: ['*'] },
    {
      key: 'relatedMany',
      label: 'Supporting entries',
      kind: 'reference',
      targetTypes: ['*'],
      many: true,
    },
    { key: 'source', label: 'Where the figure comes from', kind: 'dataSource' },
    { key: 'evidence', label: 'Evidence', kind: 'file', many: true },
    { key: 'calculation', label: 'Calculation', kind: 'formula' },
    { key: 'workflow', label: 'Workflow', kind: 'automationSpec', mode: 'concrete' },
    { key: 'tags', label: 'Tags', kind: 'text', many: true, maxItems: 5 },
    {
      key: 'owner',
      label: 'Owner',
      kind: 'group',
      fields: [
        { key: 'role', label: 'Role', kind: 'text', required: true },
        { key: 'since', label: 'In role since', kind: 'date' },
      ],
    },
    {
      key: 'thresholds',
      label: 'Thresholds',
      kind: 'group',
      many: true,
      fields: [
        { key: 'label', label: 'Label', kind: 'text', required: true },
        { key: 'limit', label: 'Limit', kind: 'quantity' },
        {
          key: 'contact',
          label: 'Who to tell',
          kind: 'group',
          fields: [{ key: 'person', label: 'Person', kind: 'text' }],
        },
      ],
    },
  ],
};

/** A complete, valid value for EVERY_KIND_TYPE. */
export const EVERY_KIND_VALUE: Record<string, unknown> = {
  name: 'Supplier concentration',
  summary: 'Three suppliers provide most of our packaging.',
  body: 'Our three largest suppliers provide **most** of our packaging.\n\n- Review yearly',
  headcount: 42,
  critical: true,
  reviewOn: '2027-03-31',
  lastChecked: '2026-11-20T09:30:00+00:00',
  priority: 'high',
  regions: ['uk', 'europe'],
  revenue: { value: 12500000, unit: 'GBP' },
  reportingUnit: 'month',
  industry: 'agriculture.crops',
  related: { entryId: ID(1) },
  relatedMany: [{ entryId: ID(2) }, { entryId: ID(3) }],
  source: { kind: 'dataset-column', datasetId: ID(4), column: 'Spend' },
  evidence: [{ fileId: ID(5), name: 'Supplier review.pdf', mediaType: 'application/pdf' }],
  calculation: 'spend / totalSpend',
  workflow: {
    specVersion: 1,
    name: 'Monthly supplier check',
    trigger: { kind: 'schedule', cron: '0 8 1 * *', timezone: 'Europe/London' },
    inputs: [],
    steps: [
      {
        id: 'share',
        kind: 'calculate',
        label: 'Work out each supplier share',
        config: { expression: '1' },
      },
      {
        id: 'approve',
        kind: 'approval',
        label: 'Ask the finance director to approve',
        config: { approvers: { roles: ['owner'] }, message: 'Please review.' },
      },
      {
        id: 'report',
        kind: 'report',
        label: 'Write the summary',
        config: { title: 'Suppliers', sections: [] },
      },
    ],
  },
  tags: ['packaging', 'risk'],
  owner: { role: 'Head of Procurement', since: '2024-01-15' },
  thresholds: [
    {
      label: 'Single supplier share',
      limit: { value: 40, unit: 'percent' },
      contact: { person: 'Finance director' },
    },
  ],
};

/** A save that failed validation, with problems at every level of the form. */
export const EVERY_KIND_ERROR: PlaybookErrorShape = {
  code: 'VALIDATION_FAILED',
  message: 'Some information is missing or not valid.',
  details: {
    issues: [
      { field: '/name', code: 'required', message: 'This is required.' },
      {
        field: '/headcount',
        code: 'out-of-range',
        message: 'This value is outside the allowed range.',
      },
      { field: '/revenue/unit', code: 'unit-mismatch', message: 'This unit cannot be used here.' },
      { field: '/critical', code: 'wrong-type', message: 'This is the wrong kind of value.' },
      { field: '/tags/1', code: 'too-long', message: 'This is too long.' },
      { field: '/owner/role', code: 'required', message: 'This is required.' },
      { field: '/thresholds/0/label', code: 'too-short', message: 'This is too short.' },
      {
        field: '/related',
        code: 'invalid-reference',
        message: 'This points at something that does not exist or cannot be used here.',
      },
    ],
  },
};

/** Names for the demonstration references. */
export const DEMO_REFERENCE_TITLES: Record<string, string> = {
  [ID(1)]: 'Packaging cost per unit',
  [ID(2)]: 'Supplier review process',
  [ID(3)]: 'Payment terms policy',
};

export const DEMO_AUTHORSHIP: Authorship = {
  entryId: ID(10),
  createdBy: { kind: 'user', id: 'user-1', orgId: 'org-1' },
  createdAt: '2026-10-02T10:15:00Z',
  contributors: [
    {
      actor: { kind: 'user', id: 'user-1', orgId: 'org-1' },
      lastChangedAt: '2026-10-02T10:15:00Z',
    },
    {
      actor: { kind: 'agent', id: 'agent-1', orgId: 'org-1', onBehalfOf: 'user-2' },
      lastChangedAt: '2026-11-18T16:40:00Z',
    },
  ],
};

export const DEMO_PEOPLE: Record<string, string> = {
  'user-1': 'Priya Shah',
  'user-2': 'Tom Okafor',
  'agent-1': 'Drafting assistant',
};

export const DEMO_SOURCES: ResolvedSource[] = [
  {
    source: { kind: 'file', fileId: ID(5), location: { page: 3 } },
    label: 'Supplier review.pdf, page 3',
    accessible: true,
    href: '#source-file',
    excerpt: 'Our three largest suppliers account for 71% of packaging spend.',
  },
  {
    source: { kind: 'external', title: 'Packaging market report 2026' },
    label: 'Packaging market report 2026',
    accessible: true,
  },
  {
    source: { kind: 'capture-answer', sessionId: ID(6), answerId: ID(7) },
    label: 'Hidden',
    accessible: false,
  },
];

export const DEMO_TABLE_ROWS = [
  {
    id: '1',
    name: 'Working capital playbook',
    owner: 'Priya Shah',
    entries: 48,
    visibility: 'shared',
  },
  { id: '2', name: 'Pricing review', owner: 'Tom Okafor', entries: 17, visibility: 'private' },
  { id: '3', name: 'First 100 days', owner: 'Priya Shah', entries: 112, visibility: 'public' },
] as const;
