/**
 * Which playbooks fit a company (change request 043, C9 1.14.0). Worked out on request from what
 * the Hub already knows about the company and from each playbook's latest release; nothing is
 * stored.
 */
import type { Basis, DataSourceValue } from '@hub/contracts';

/** At most this many playbooks are scanned, best fit first. */
export const MAX_SCANNED_PLAYBOOKS = 200;

export const FITS = ['strong', 'partial', 'low'] as const;
/** Strong: every essential requirement met and no industry caution. Partial: half met or likely. */
export type Fit = (typeof FITS)[number];

export type MatchStatus = 'met' | 'likely' | 'missing';

/** The kinds of data a playbook can ask for (hub.data-requirement dataKind). */
export type DataKind = 'number' | 'quantity' | 'table' | 'document' | 'text' | 'date' | 'list';

/**
 * Something the company has that could answer a data requirement: a Company Brain entry, a
 * dataset column, or a connected app's read tool. Described only by names, kinds and units.
 */
export interface Candidate {
  /** What to link a requirement to (linkRequirement). */
  source: DataSourceValue;
  /** As people see it: "Sales ledger: Amount", "Xero: List invoices". */
  label: string;
  /** What it holds. A dataset or a tool returning records holds a table. */
  dataKind: DataKind | 'boolean';
  unit?: string;
  /** Words naming it, for matching wording. */
  words: string;
  /** For a table: the names of its columns or fields. */
  columns?: string[];
  /** The system it lives in, for matching "where companies usually find it". */
  system?: string;
  /** What it rests on: datasets and apps are company data; a fact has its own basis. */
  basis: Basis;
}

/** A system the company says it uses (hub.company.system), connected or not. */
export interface CompanySystem {
  entryId: string;
  name: string;
  systemKind: string;
  vendor?: string;
}

/** What the Hub knows about the company, for the scan. */
export interface CompanyInventory {
  industryCode: string | null;
  /** The company's industry and every industry above it. */
  industryLineage: string[];
  candidates: Candidate[];
  systems: CompanySystem[];
}

/** A playbook's data requirement, as the scan reads it. */
export interface Need {
  entryId: string;
  title: string;
  description: string;
  essential: boolean;
  dataKind: DataKind;
  unit?: string;
  columns: string[];
  typicalSources: string[];
}

/** A playbook's applicability condition, as the scan reads it. */
export interface Condition {
  entryId: string;
  title: string;
  effect: 'applies-when' | 'fails-when' | 'caution-when';
}

/** A playbook's automation recipe, as the scan reads it. */
export interface Recipe {
  entryId: string;
  title: string;
  requires: string[];
}

/** One playbook's latest release, as the scan reads it. */
export interface PlaybookNeeds {
  repositoryId: string;
  name: string;
  summary?: string;
  objective?: string;
  industryCodes: string[];
  creator: { id: string; name: string; slug: string };
  release: { id: string; version: string; commitId: string };
  needs: Need[];
  conditions: Condition[];
  recipes: Recipe[];
}

/** The company data that best answers a requirement, and why. */
export interface NeedMatch {
  status: MatchStatus;
  /** The best candidate; absent when only a system the company uses suggests it has the data. */
  candidate?: Pick<Candidate, 'source' | 'label' | 'basis'>;
  /** Why, in plain language. */
  reasons: string[];
  /** 0 to 1, for ranking. */
  strength: number;
}

export interface RequirementFit {
  entryId: string;
  title: string;
  essential: boolean;
  dataKind: DataKind;
  unit?: string;
  match: NeedMatch;
}

export interface Caution {
  kind: 'industry' | 'condition';
  text: string;
  /** For a condition: its entry. */
  entryId?: string;
}

export interface RecipeFit {
  entryId: string;
  title: string;
  /** Every requirement it needs is met. */
  ready: boolean;
  /** The titles of the requirements it needs that are not met. */
  missing: string[];
}

export interface NeedCounts {
  total: number;
  met: number;
  likely: number;
  missing: number;
  /** Essential requirements not met. */
  essentialMissing: number;
}

/** One playbook in the scan (C9 OpportunitySummary). */
export interface OpportunitySummary {
  repository: {
    id: string;
    name: string;
    summary?: string;
    objective?: string;
    industryCodes: string[];
  };
  creator: { id: string; name: string; slug: string };
  release: { id: string; version: string };
  fit: Fit;
  /** 0 to 1, for ranking. */
  score: number;
  needs: NeedCounts;
  cautions: Caution[];
  recipes: RecipeFit[];
  /** The company's own fork of the playbook, when it has one. */
  fork?: { repositoryId: string; name: string };
}

/** One playbook in full (C9 Opportunity). */
export interface Opportunity extends OpportunitySummary {
  requirements: RequirementFit[];
}

/** A link the scan suggests for a fork's unlinked requirement (C9 SuggestedLink). */
export interface SuggestedLink {
  requirementId: string;
  title: string;
  status: Exclude<MatchStatus, 'missing'>;
  source: DataSourceValue;
  label: string;
  reasons: string[];
}
