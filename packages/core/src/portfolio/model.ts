/**
 * What the portfolio services return (C9 Portfolios: Adoption, UpdateRecommendation,
 * SharedMetric). A portfolio owner sees which members forked which release and the metrics a
 * member chose to share, never fork content, the Company Brain, data or runs (C7 portfolio-limits).
 */
import type { QuantityValue } from '@hub/contracts';
import type { ReleaseSummary, RepositoryDetails } from '../repositories/index.js';

/** One repository in a portfolio's library: the owner's, shared with the portfolio. */
export interface PortfolioRepository {
  repository: RepositoryDetails;
  /** Null while it has no release, so members cannot fork it yet. */
  latestRelease: ReleaseSummary | null;
}

/** One active member organisation's adoption of one repository (C9 Adoption member). */
export interface MemberAdoption {
  orgId: string;
  name: string;
  forked: boolean;
  /** The release the member forked, as a number such as 1.0. Only when forked. */
  forkedRelease?: string;
  /** The release the member's fork is on now. Only when forked. */
  currentRelease?: string;
  /** How many releases of the repository are newer than the one the fork is on. Only when forked. */
  releasesBehind?: number;
  /** How many forks the member organisation holds of the repository; the most up to date is shown. */
  forks: number;
}

export interface RepositoryAdoption {
  repository: RepositoryDetails;
  latestRelease: ReleaseSummary;
  /** Every active member organisation, by name. */
  members: MemberAdoption[];
}

/** C9 Adoption: for each released repository in the library, which members forked which release. */
export interface PortfolioAdoption {
  groupId: string;
  repositories: RepositoryAdoption[];
}

/** C9 UpdateRecommendation, with what the screens show. */
export interface UpdateRecommendation {
  id: string;
  groupId: string;
  repositoryId: string;
  releaseId: string;
  message?: string;
  /** The repository's name and the release's number, where the reader can still see them. */
  repositoryName?: string;
  version?: string;
  createdBy: string;
  createdAt: string;
  /**
   * For a member organisation: its own most up-to-date fork of the repository, if it has one,
   * and whether that fork already took the recommended release (or a later one).
   */
  ownFork?: { repositoryId: string; currentRelease?: string; taken: boolean };
}

/** One copied value of a shared metric. */
export interface SharedMetricValue {
  /** The date the value was measured, as the Company Brain records it. */
  asOf: string;
  value: QuantityValue;
}

/** C9 SharedMetric: a metric a member chose to share with the portfolio owner, as copied. */
export interface SharedMetric {
  id: string;
  groupId: string;
  /** The sharing (member) organisation. */
  orgId: string;
  orgName: string;
  label: string;
  /** Only for the sharing organisation: the Company Brain entry the values are copied from. */
  brainEntryId?: string;
  /** Newest first. */
  values: SharedMetricValue[];
  sharedBy: string;
  sharedAt: string;
}

/** A metric value in the actor's own Company Brain that could be shared. */
export interface MetricChoice {
  brainEntryId: string;
  name: string;
  value: QuantityValue;
  asOf: string;
}
