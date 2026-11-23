/**
 * Adaptation (WP-25, C2 "Adaptation" types, C9 Adaptation): what a forked playbook needs from the
 * company, what is linked, what is missing, which conditions the company is not shown to meet,
 * and which automation recipes its linked data makes possible.
 */
import type { Basis, SourceRef } from '@hub/contracts';
import type { Industry } from '../industry/index.js';
import type { EntryView } from '../repositories/index.js';

/** The C2 types adaptation reads and writes. */
export const ADAPTATION_TYPES = {
  requirement: 'hub.data-requirement',
  parameter: 'hub.parameter',
  condition: 'hub.applicability-condition',
  recipe: 'hub.automation-recipe',
  link: 'hub.data-link',
  setting: 'hub.parameter-value',
  /** The company's answer to whether a condition is true of it (change request 026 D). */
  check: 'hub.applicability-check',
} as const;

/** The answers a condition check (hub.applicability-check) gives. */
export const CHECK_ANSWERS = ['yes', 'no', 'not-sure'] as const;
export type CheckAnswer = (typeof CHECK_ANSWERS)[number];

/** What AI proposals may cover (C9 ProposalRequest scope), and the knowledge types each one targets. */
export const PROPOSAL_SCOPES = {
  all: ['hub.parameter', 'hub.step', 'hub.process', 'hub.decision-rule'],
  parameters: ['hub.parameter'],
  steps: ['hub.step', 'hub.process'],
  rules: ['hub.decision-rule'],
} as const satisfies Record<string, readonly string[]>;
export type ProposalScope = keyof typeof PROPOSAL_SCOPES;

/** What proposal calls are logged as in the AI call log. */
export const ADAPTATION_PURPOSE = 'adaptation.propose';

/** Statuses of an adaptations row: complete once nothing is missing and every parameter is set. */
export const ADAPTATION_STATUSES = ['in-progress', 'complete'] as const;
export type AdaptationStatus = (typeof ADAPTATION_STATUSES)[number];

/** Whether a requirement is linked to company data that can still be found. */
export type RequirementStatus = 'linked' | 'not-linked' | 'link-broken';

/** A data requirement of the playbook and the company data linked to it. */
export interface AdaptationRequirement {
  entryId: string;
  title: string;
  /** The author marked it essential. Left unmarked, it is not. */
  essential: boolean;
  /** Linked to company data that still exists. */
  linked: boolean;
  status: RequirementStatus;
  /** The data link (the first, when there are several). */
  link?: EntryView;
  /** Every data link for this requirement, by entry id. */
  linkIds: string[];
  /** What is wrong with a broken link, in plain language. */
  problems: string[];
  /** What the link's data rests on: verified for datasets and apps, a fact's own basis. */
  evidenceBasis?: Basis;
}

/** A requirement with no usable link: what is missing. */
export interface AdaptationGap {
  entryId: string;
  title: string;
  essential: boolean;
  reason: 'not-linked' | 'link-broken';
  message: string;
}

/** A parameter of the playbook and the company's setting for it. */
export interface AdaptationParameter {
  entryId: string;
  title: string;
  set: boolean;
  /** The setting (hub.parameter-value), when set. */
  value?: EntryView;
}

/**
 * Why a condition is flagged:
 * - cannot-check: the data it is checked with is not linked yet;
 * - rests-on-assumption: it is checked with company facts that are only assumptions;
 * - fails-when, caution-when: the author says the method fails, or needs care, in this situation;
 * - confirm-applies: the method applies only in this situation, and nothing links it to the
 *   company's data;
 * - does-not-apply: the company answered that an "applies when" condition is not true of it;
 * - fails-here, caution-here: the company answered that a "does not work when" or "take care
 *   when" condition is true of it.
 *
 * A condition the company has checked (hub.applicability-check) with a verified answer that it is
 * met gives no warning; an answer that is not confirmed gives rests-on-assumption.
 */
export type WarningKind =
  | 'cannot-check'
  | 'rests-on-assumption'
  | 'fails-when'
  | 'caution-when'
  | 'confirm-applies'
  | 'does-not-apply'
  | 'fails-here'
  | 'caution-here';

/** A condition of where the playbook applies that the company is not shown to meet. */
export interface ApplicabilityWarning {
  entryId: string;
  title: string;
  /** The condition's effect: applies-when, fails-when or caution-when. */
  effect: string;
  kind: WarningKind;
  reason: string;
  /** What the warning rests on: the author's knowledge, or the weakest company data it uses. */
  basis: Basis;
  /** The data requirements used to check it. */
  inputs: string[];
  /** The company's own check of the condition, when it has one. */
  check?: { entryId: string; holds: CheckAnswer };
}

/** An automation recipe and whether the company's linked data makes it possible. */
export interface AutomationOpportunity {
  recipeEntryId: string;
  title: string;
  /** Every data requirement the recipe needs is linked. */
  ready: boolean;
  /** Requirements it needs that are not linked. */
  missing: string[];
  /** Parameters it uses that have no setting yet. They do not stop it being ready. */
  parametersNotSet: string[];
}

/** Whether the playbook was written for the company's industry. */
export interface IndustryFit {
  /** The company's industry; null when it has not chosen one. */
  company: Industry | null;
  /** The industries the playbook names. */
  playbook: string[];
  /** Null when either side names no industry. */
  fits: boolean | null;
}

/** The latest proposal of customisations, as a change request on the fork. */
export interface LastProposal {
  changeRequestId: string;
  number: number;
  status: string;
}

/** C9 Adaptation, with the extra fields a screen needs. */
export interface Adaptation {
  forkRepositoryId: string;
  /** The version read: the fork's main version, or the draft's saved version. */
  versionId: string;
  /** Set when a draft was read: its unsaved changes are included. */
  draftId?: string;
  status: AdaptationStatus;
  requirements: AdaptationRequirement[];
  gaps: AdaptationGap[];
  parameters: AdaptationParameter[];
  warnings: ApplicabilityWarning[];
  opportunities: AutomationOpportunity[];
  industry: IndustryFit;
  lastProposal?: LastProposal;
}

/** The counts kept in adaptations.summary, refreshed by every adaptation write. */
export interface AdaptationSummary {
  versionId: string;
  requirements: number;
  linked: number;
  gaps: number;
  essentialGaps: number;
  parameters: number;
  set: number;
  warnings: number;
  opportunities: number;
  ready: number;
  checkedAt: string;
}

/** One AI-proposed customisation, as put into the change request's draft. */
export interface ProposedCustomisation {
  /** The entry in the draft: the knowledge entry edited, or the setting written. */
  entryId: string;
  /** The playbook entry it customises (a parameter, step, process or decision rule). */
  targetEntryId: string;
  typeId: string;
  title: string;
  change: 'added' | 'changed';
  basis: Basis;
  /** Where it comes from: the cited playbook entries and company data, as pointers. */
  sources: SourceRef[];
  /** Why the AI proposes it, also written into the change request's description. */
  reason: string;
}
