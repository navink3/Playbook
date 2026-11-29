/**
 * Screen words and small helpers for the operator console. Pure functions, safe for client and
 * server components, tested in labels.test.ts. Internal names (actions, statuses, kinds) never
 * reach the screen without passing through one of these.
 */
import type { AuditEvent, Publisher } from '@playbook/core';

/** The console's sections, in the order of its tabs. */
export const SECTIONS = [
  'publishers',
  'types',
  'units',
  'industries',
  'apps',
  'usage',
  'audit',
] as const;
export type Section = (typeof SECTIONS)[number];

export const SECTION_LABELS: Record<Section, string> = {
  publishers: 'Publishers',
  types: 'Entry types',
  units: 'Units',
  industries: 'Industries',
  apps: 'Apps',
  usage: 'Usage and limits',
  audit: 'Audit log',
};

export const SECTION_DESCRIPTIONS: Record<Section, string> = {
  publishers:
    'Verify, feature or suspend the organisations that publish. A suspended publisher’s repositories are hidden everywhere outside it at once; forks already made keep their last version.',
  types:
    'Publish new kinds of entry, and new versions of them, as data. They can be used straight away, with no new release of the software.',
  units: 'The units quantities can be written in. A unit added here is accepted at once.',
  industries: 'The industry list companies choose from and industry knowledge is tagged with.',
  apps: 'The apps companies can connect. Publishing a definition adds an app, or a new version of one, to the catalogue.',
  usage:
    'AI and automation use by organisation, as totals only, and the limits that apply to each.',
  audit:
    'Every change made in this console, and access keys the platform refused. Company activity is never shown here.',
};

/** The section an address asks for, defaulting to publishers. */
export function sectionOf(value: string | undefined): Section {
  return (SECTIONS as readonly string[]).includes(value ?? '') ? (value as Section) : 'publishers';
}

/** The console's address for a section, with optional query values. */
export function consoleHref(
  section: Section,
  query: Record<string, string | undefined> = {},
): string {
  const params = new URLSearchParams();
  if (section !== 'publishers') params.set('section', section);
  for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
  const text = params.toString();
  return text ? `/operators?${text}` : '/operators';
}

export const PUBLISHER_STATUS_LABELS: Record<Publisher['status'], string> = {
  none: 'No status',
  verified: 'Verified',
  featured: 'Featured',
  suspended: 'Suspended',
};

export const PUBLISHER_STATUS_EXPLANATIONS: Record<Publisher['status'], string> = {
  none: 'An ordinary organisation, with no badge.',
  verified: 'Shown with a verified badge: you have checked who they are.',
  featured: 'Shown with a featured badge, as a publisher worth finding.',
  suspended:
    'Its repositories are hidden from everyone outside it. It keeps working on them inside its own organisation.',
};

/** How many public playbooks a publisher shows, in words. */
export function publicRepositoriesText(publisher: Publisher): string {
  if (publisher.status === 'suspended') return 'Hidden while suspended';
  const n = publisher.publicRepositories ?? 0;
  return n === 0 ? 'None' : n === 1 ? '1 public repository' : `${n} public repositories`;
}

export const TYPE_STATUS_LABELS = { active: 'Active', deprecated: 'Retired' } as const;

export const SHARING_CLASS_LABELS = {
  knowledge: 'Knowledge: can be shared and forked',
  'company-private': 'Company-private: never leaves the company',
} as const;

export const REPOSITORY_KIND_LABELS = {
  knowledge: 'Repositories',
  brain: 'Company Brain',
  industry: 'Industry knowledge',
} as const;

export const INDUSTRY_STATUS_LABELS = { active: 'Active', deprecated: 'Retired' } as const;

/** What an audited operator action did, in words. */
const ACTION_LABELS: Record<string, string> = {
  'operator.curate-publishers': 'Publisher status changed',
  'operator.manage-types': 'Entry types or units changed',
  'operator.manage-industries': 'Industry list changed',
  'operator.manage-connectors': 'App definition published',
  'operator.set-limits': 'Limits changed',
  'operator.view-usage': 'Usage viewed',
  'operator.view-audit': 'Audit log viewed',
  'operator.grant': 'Operator organisation changed',
  'token.use': 'Access key refused',
};

/** Actions an operator can filter the audit log by. */
export const AUDIT_FILTERS = [
  'operator.curate-publishers',
  'operator.manage-types',
  'operator.manage-industries',
  'operator.manage-connectors',
  'operator.set-limits',
  'token.use',
] as const;

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? 'Platform action';
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value
    ? value
    : typeof value === 'number'
      ? String(value)
      : undefined;
}

/** One line saying what an audit row changed, from its ids and codes. */
export function auditSummary(event: AuditEvent): string {
  const d = event.details;
  switch (event.action) {
    case 'operator.curate-publishers': {
      const to = text(d.status) as Publisher['status'] | undefined;
      const from = text(d.previous) as Publisher['status'] | undefined;
      return to
        ? `${from ? `${PUBLISHER_STATUS_LABELS[from] ?? from} to ` : 'Set to '}${PUBLISHER_STATUS_LABELS[to] ?? to}`
        : 'Status changed';
    }
    case 'operator.manage-types': {
      if (event.resourceKind === 'unit') return `Unit ${event.resourceId ?? ''} added`.trim();
      if (d.change === 'status')
        return `${event.resourceId ?? 'A type version'} ${d.status === 'deprecated' ? 'retired' : 'restored'}`;
      return `${event.resourceId ?? 'An entry type'} published`;
    }
    case 'operator.grant':
      return d.isOperator === false ? 'No longer an operator' : 'Made an operator';
    case 'operator.manage-industries':
      return `${event.resourceId ?? 'An industry'} ${d.status === 'deprecated' ? 'retired' : 'saved'}`;
    case 'operator.manage-connectors':
      return `${event.resourceId ?? 'An app'} published`;
    case 'operator.set-limits':
      return 'Limits replaced';
    case 'token.use':
      return text(d.prefix) ? `Key beginning ${text(d.prefix)} matches no key` : 'Unknown key';
    default:
      return '';
  }
}

export const RESULT_LABELS: Record<AuditEvent['result'], string> = {
  allowed: 'Done',
  denied: 'Refused',
  failed: 'Failed',
};

/** Money in US dollars, as limits and AI costs are kept. */
export function formatUsd(value: number): string {
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: value !== 0 && Math.abs(value) < 0.01 ? 4 : 2,
  }).format(value);
}

/** A month (YYYY-MM) in words, such as November 2026. */
export function monthLabel(period: string): string {
  const [year, month] = period.split('-').map(Number);
  if (!year || !month) return period;
  return new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

/**
 * A number typed into a form: undefined when blank, the number, or the text itself when it is not
 * a number, so the service reports it against its field.
 */
export function numberFrom(value: FormDataEntryValue | null): number | string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const typed = value.trim();
  const n = Number(typed.replace(/,/g, ''));
  return Number.isFinite(n) ? n : typed;
}
