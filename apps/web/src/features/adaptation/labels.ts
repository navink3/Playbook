/**
 * Screen words and small rules for adapting a fork to the company: paths, how requirements,
 * warnings and settings read, how a choice of company data travels in a form, and the setting a
 * form describes. Safe for client components: no services, no contract data files.
 */
import {
  TERMS,
  type Basis,
  type DataSourceValue,
  type QuantityValue,
  type ValidationIssue,
} from '@hub/contracts';
import type { WarningKind } from '@hub/core';

/** Paths of the adaptation screen (C10 screen map: /repositories/[id]/adapt). */
export const adaptationPaths = {
  adapt: (id: string, query: { draft?: string } = {}) =>
    `/repositories/${id}/adapt${query.draft ? `?draft=${encodeURIComponent(query.draft)}` : ''}`,
  draft: (id: string, draftId: string) => `/repositories/${id}/drafts/${draftId}`,
  dataset: (datasetId: string) => `/data/${datasetId}`,
  connection: (connectionId: string) => `/connections/${connectionId}`,
  fact: (entryId: string) => `/company/entries/${entryId}`,
};

/** The title of a draft started to adapt a fork that only changes through review. */
export const ADAPTATION_DRAFT_TITLE = TERMS.adaptation.label;

/** Whether a requirement is linked, in words. */
export const REQUIREMENT_STATUS_LABELS = {
  linked: 'Linked',
  'not-linked': 'Not linked',
  'link-broken': 'Link no longer works',
} as const;

/** Why a condition of where the playbook applies is flagged, in words. */
export const WARNING_KIND_LABELS = {
  'cannot-check': 'Cannot be checked yet',
  'rests-on-assumption': 'Rests on an assumption',
  'fails-when': 'Does not work when',
  'caution-when': 'Take care when',
  'confirm-applies': 'Confirm this applies',
  'does-not-apply': 'May not apply to you',
  'fails-here': 'Does not work for you',
  'caution-here': 'Take care: this is true of you',
} as const satisfies Record<WarningKind, string>;

/** What AI may propose customisations for (C9 ProposalRequest scope). */
export const PROPOSAL_SCOPE_CHOICES = [
  { value: 'all', label: 'Settings, steps and rules' },
  { value: 'parameters', label: 'Settings only' },
  { value: 'steps', label: 'Steps and processes only' },
  { value: 'rules', label: 'Decision rules only' },
] as const;

/** Where the adaptation stands, in one sentence. */
export function progressSentence(counts: {
  requirements: number;
  linked: number;
  parameters: number;
  set: number;
}): string {
  const parts = [
    `${counts.linked} of ${counts.requirements} ${counts.requirements === 1 ? 'requirement' : 'requirements'} linked to your data`,
    `${counts.set} of ${counts.parameters} ${counts.parameters === 1 ? 'setting' : 'settings'} chosen`,
  ];
  return `${parts.join(', ')}.`;
}

// ------------------------------------------------------------ company data in a form

/**
 * A choice of company data as one form value: `dataset:<id>:<column>`, `app:<connection>:<tool>`
 * or `fact:<entryId>`. Column keys and tool ids may themselves hold a colon, so everything after
 * the second part is kept.
 */
export function dataChoiceValue(source: DataSourceValue): string {
  switch (source.kind) {
    case 'dataset-column':
      return `dataset:${source.datasetId}:${source.column}`;
    case 'connector-tool':
      return `app:${source.connectionId}:${source.toolId}`;
    case 'brain-entry':
      return `fact:${source.entryId}`;
  }
}

/** The company data a form value names, or null when it names nothing. */
export function dataSourceFrom(value: string): DataSourceValue | null {
  const [kind, first, ...rest] = value.split(':');
  const second = rest.join(':');
  if (kind === 'dataset' && first && second)
    return { kind: 'dataset-column', datasetId: first, column: second };
  if (kind === 'app' && first && second)
    return { kind: 'connector-tool', connectionId: first, toolId: second };
  if (kind === 'fact' && first && rest.length === 0) return { kind: 'brain-entry', entryId: first };
  return null;
}

/** Where a link's company data opens on screen. */
export function dataSourceHref(source: DataSourceValue): string {
  switch (source.kind) {
    case 'dataset-column':
      return adaptationPaths.dataset(source.datasetId);
    case 'connector-tool':
      return adaptationPaths.connection(source.connectionId);
    case 'brain-entry':
      return adaptationPaths.fact(source.entryId);
  }
}

/** A data link's company data, read from the link's stored data. */
export function linkedSource(data: Record<string, unknown> | undefined): DataSourceValue | null {
  const source = data?.source;
  if (typeof source !== 'object' || source === null) return null;
  const s = source as Record<string, unknown>;
  if (
    s.kind === 'dataset-column' &&
    typeof s.datasetId === 'string' &&
    typeof s.column === 'string'
  )
    return { kind: 'dataset-column', datasetId: s.datasetId, column: s.column };
  if (
    s.kind === 'connector-tool' &&
    typeof s.connectionId === 'string' &&
    typeof s.toolId === 'string'
  )
    return { kind: 'connector-tool', connectionId: s.connectionId, toolId: s.toolId };
  if (s.kind === 'brain-entry' && typeof s.entryId === 'string')
    return { kind: 'brain-entry', entryId: s.entryId };
  return null;
}

// ------------------------------------------------------------ settings

/** The kinds of value a parameter takes (C2 hub.parameter valueKind). */
export type ValueKind = 'number' | 'quantity' | 'choice' | 'text' | 'yes-no';

export const VALUE_KINDS: readonly ValueKind[] = ['number', 'quantity', 'choice', 'text', 'yes-no'];

/** A parameter's kind of value; text when it names none we know. */
export function valueKindOf(data: Record<string, unknown> | undefined): ValueKind {
  const kind = data?.valueKind;
  return VALUE_KINDS.includes(kind as ValueKind) ? (kind as ValueKind) : 'text';
}

function isQuantity(value: unknown): value is QuantityValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as QuantityValue).value === 'number' &&
    typeof (value as QuantityValue).unit === 'string'
  );
}

/** The unit a parameter's amounts are in: its default's, or its lowest or highest value's. */
export function parameterUnit(data: Record<string, unknown> | undefined): string | undefined {
  for (const key of ['defaultQuantity', 'minimum', 'maximum']) {
    const value = data?.[key];
    if (isQuantity(value)) return value.unit;
  }
  return undefined;
}

/** The parameter's suggested default as a setting's value fields, when it has one. */
export function suggestedValue(
  data: Record<string, unknown> | undefined,
): Record<string, unknown> | null {
  const kind = valueKindOf(data);
  if (kind === 'number' && typeof data?.defaultNumber === 'number')
    return { number: data.defaultNumber };
  if (kind === 'quantity' && isQuantity(data?.defaultQuantity))
    return { quantity: data.defaultQuantity };
  if ((kind === 'text' || kind === 'choice') && typeof data?.defaultText === 'string')
    return { text: data.defaultText };
  return null;
}

/** A parameter's choices, for a choice parameter. */
export function parameterOptions(data: Record<string, unknown> | undefined): string[] {
  const options = data?.options;
  return Array.isArray(options) ? options.filter((o): o is string => typeof o === 'string') : [];
}

function issue(field: string, code: ValidationIssue['code'], message: string): ValidationIssue {
  return { field, code, message };
}

/**
 * The value fields of a setting (C2 hub.parameter-value) from the setting form, for a parameter
 * of the given kind: `value` (and `unit` for an amount). Problems are at `/value` and `/unit`.
 */
export function settingValueFrom(
  form: { get(name: string): unknown },
  kind: ValueKind,
  options: { unit?: string; choices?: readonly string[] } = {},
): { value?: Record<string, unknown>; issues: ValidationIssue[] } {
  const raw = form.get('value');
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (kind === 'yes-no') {
    if (text === 'yes') return { value: { flag: true }, issues: [] };
    if (text === 'no') return { value: { flag: false }, issues: [] };
    return { issues: [issue('/value', 'required', 'Choose yes or no.')] };
  }
  if (!text) return { issues: [issue('/value', 'required', 'This is required.')] };
  if (kind === 'text') return { value: { text: text.slice(0, 500) }, issues: [] };
  if (kind === 'choice') {
    if (options.choices && options.choices.length > 0 && !options.choices.includes(text))
      return { issues: [issue('/value', 'not-an-option', 'Choose one of the options.')] };
    return { value: { text }, issues: [] };
  }
  const number = Number(text.replace(/,/g, ''));
  if (!Number.isFinite(number))
    return { issues: [issue('/value', 'wrong-type', 'Enter a number.')] };
  if (kind === 'number') return { value: { number }, issues: [] };
  const unitRaw = form.get('unit');
  const unit = (typeof unitRaw === 'string' && unitRaw.trim()) || options.unit;
  if (!unit) return { issues: [issue('/unit', 'required', 'Choose a unit.')] };
  return { value: { quantity: { value: number, unit } }, issues: [] };
}

/** A setting's value as it stands in its form field. */
export function settingFormValue(data: Record<string, unknown> | undefined): string {
  if (!data) return '';
  if (typeof data.flag === 'boolean') return data.flag ? 'yes' : 'no';
  if (typeof data.number === 'number') return String(data.number);
  if (isQuantity(data.quantity)) return String(data.quantity.value);
  if (typeof data.text === 'string') return data.text;
  return '';
}

/** What a basis is, for the badge's neighbours: the weakest information a statement uses. */
export function basisExplanation(basis: Basis): string {
  switch (basis) {
    case 'verified-fact':
      return 'Rests on your company’s own data or a person in your company.';
    case 'assumption':
      return 'Rests on an assumption: confirm it before relying on it.';
    case 'industry-knowledge':
      return 'Rests on what is true of many companies, not checked for yours.';
    case 'expert-knowledge':
      return 'Rests on the author’s own knowledge.';
  }
}
