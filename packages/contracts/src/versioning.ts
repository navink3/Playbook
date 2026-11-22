/**
 * C3 Versioning model: repositories, versions (commits), drafts (branches), releases, forks,
 * change requests, reviews, compare and merge. Modelled on git; works on entries and fields.
 * On screen these use the C10 vocabulary: never commit, branch, merge, pull request or diff.
 */
import type { Entry, RepositoryKind } from './ontology.js';
import type { Actor, Authorship, EntryProvenance } from './provenance.js';
import type { Visibility } from './permissions.js';

export const CONTRACT_VERSION_VERSIONING = '1.1.0';

// ---------------------------------------------------------------- repositories

export interface RepositoryKindRules {
  /** At most this many per organisation (null = unlimited). */
  perOrganisation: number | null;
  visibilities: readonly Visibility[];
  forkable: boolean;
  releases: boolean;
  /** Only the operator organisation may own repositories of this kind. */
  operatorOwned: boolean;
}

export const REPOSITORY_KIND_RULES: Record<RepositoryKind, RepositoryKindRules> = {
  knowledge: {
    perOrganisation: null,
    visibilities: ['private', 'shared', 'public'],
    forkable: true,
    releases: true,
    operatorOwned: false,
  },
  /** The Company Brain. Created with the organisation. Never shared, forked or released. */
  brain: {
    perOrganisation: 1,
    visibilities: ['private'],
    forkable: false,
    releases: false,
    operatorOwned: false,
  },
  /** Industry packs. Read by everyone, written only by operators, referenced rather than forked. */
  industry: {
    perOrganisation: null,
    visibilities: ['public'],
    forkable: false,
    releases: true,
    operatorOwned: true,
  },
};

export const LICENCES = [
  'all-rights-reserved',
  'hub-standard',
  'cc-by-4.0',
  'cc-by-nc-4.0',
  'cc-by-sa-4.0',
] as const;
export type Licence = (typeof LICENCES)[number];

export interface ForkSource {
  repositoryId: string;
  /** The release forked. Forks are always taken from a release. */
  releaseId: string;
  commitId: string;
}

export interface Repository {
  id: string;
  orgId: string;
  kind: RepositoryKind;
  slug: string;
  name: string;
  summary?: string;
  objective?: string;
  industryCodes: string[];
  functions: string[];
  useCases: string[];
  licence: Licence;
  visibility: Visibility;
  /** When true, the main version changes only through an approved change request. */
  reviewRequired: boolean;
  /** When true, forks may propose changes back. */
  acceptsContributions: boolean;
  /** When false, export and outside AI tools (MCP) cannot read it. Forks inherit the source's value. */
  allowExportAndAgents: boolean;
  /**
   * Sticky: set once any version has contained a company-private entry. Such a repository can
   * never be shared or made public, because its history contains company data.
   */
  containsPrivateClass: boolean;
  defaultBranch: 'main';
  forkOf: ForkSource | null;
  status: 'active' | 'archived';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- objects and commits

/**
 * Content identity. Objects are serialised with RFC 8785 (JSON Canonicalization Scheme), prefixed
 * with their domain tag and a newline, and hashed with SHA-256, written as 64 lower-case hex chars.
 * The same content therefore has the same identity in every repository; objects are still stored
 * per repository and forks copy them.
 */
export const HASH_DOMAINS = {
  entry: 'hub-entry-v1',
  tree: 'hub-tree-v1',
  commit: 'hub-commit-v1',
} as const;
export const HASH_PATTERN = '^[0-9a-f]{64}$';

/** An entry object is exactly an Entry (C1). */
export type EntryObject = Entry;

/** A tree maps every entry id in a version to its entry object hash. Keys sorted by canonical JSON. */
export interface TreeObject {
  entries: Record<string, string>;
}

export const COMMIT_KINDS = [
  'edit',
  'merge',
  'fork',
  'update-from-source',
  'contribution',
  'import',
  'initial',
] as const;
export type CommitKind = (typeof COMMIT_KINDS)[number];

/** The hashed body of a commit. A version, on screen. */
export interface CommitBody {
  tree: string;
  /** First parent is the version it was made on. Merges have two. The first commit has none. */
  parents: string[];
  author: Actor;
  message: string;
  createdAt: string;
  kind: CommitKind;
  /**
   * One record per entry added or changed. Removals need none. An entry kept unchanged may have a
   * re-attested record whose basis, sources or AI involvement differ from the record behind its
   * content (change request 012).
   */
  provenance: EntryProvenance[];
  /** For update-from-source and contribution: the release or change request involved. */
  related?: { releaseId?: string; changeRequestId?: string; sourceRepositoryId?: string };
}

export interface Commit extends CommitBody {
  id: string;
}

// ---------------------------------------------------------------- refs, drafts, releases

export const DEFAULT_BRANCH = 'main';
export const REF_KINDS = ['main', 'draft', 'contribution'] as const;
export type RefKind = (typeof REF_KINDS)[number];

/** draft/<uuid> for drafts; contribution/<changeRequestId> for contributions held in a source. */
export const REF_NAME_PATTERN = '^(main|draft/[0-9a-f-]{36}|contribution/[0-9a-f-]{36})$';

export interface Ref {
  repositoryId: string;
  name: string;
  kind: RefKind;
  commitId: string;
  /** Drafts belong to the person who started them; others in the organisation may read them. */
  ownerUserId?: string;
  title?: string;
  updatedAt: string;
}

/**
 * Moving a ref is compare-and-swap: the caller names the commit it expects the ref to point at;
 * if another writer moved it first the move fails with CONFLICT_STALE and nothing is lost.
 */
export interface MoveRef {
  repositoryId: string;
  name: string;
  expected: string | null;
  next: string;
}

/** Unsaved changes in a draft. Saving a version turns them into a commit on the draft. */
export interface DraftChange {
  entryId: string;
  /** null means the entry is removed. */
  entry: Entry | null;
  provenance?: EntryProvenance;
  updatedBy: string;
  updatedAt: string;
}

/** Release numbers are MAJOR.MINOR or MAJOR.MINOR.PATCH, each a whole number. */
export const RELEASE_VERSION_PATTERN =
  '^(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})(\\.(0|[1-9][0-9]{0,5}))?$';

export interface Release {
  id: string;
  repositoryId: string;
  version: string;
  commitId: string;
  notes: string;
  createdBy: string;
  createdAt: string;
  /**
   * Taken when the release is published, from the full history, so readers outside the
   * organisation see who wrote each entry and its provenance without seeing unreleased versions.
   */
  authorship: Record<string, Authorship>;
  entryProvenance: Record<string, EntryProvenance>;
}

/**
 * What readers outside the owning organisation can see. Releases are the moment of publication:
 * an expert's drafts, unreleased versions and anything removed before a release stay private.
 */
export const VISIBILITY_RULES = [
  "releases-only: outside the owning organisation, a visible repository shows only its releases: release rows, the release commits, the trees and entries they contain, and the release snapshots. Drafts, unreleased versions, refs and change requests (other than a reader's own contributions) never leave the organisation.",
  'publish-on-release: creating a release marks its commit and every object reachable from its tree as published, sets published_in_repository_id on every file its entries reference, and writes the authorship and provenance snapshot. Published is never unset.',
  "history-for-outsiders: an outsider's history of a repository is its list of releases; compare works between any two releases.",
  'no-release-no-content: a visible repository with no release shows its name and description only.',
] as const;

/** Company data and visibility. */
export const PRIVATE_CLASS_RULES = [
  'private-repositories-only: a company-private entry can be added only to a repository whose visibility is private. Otherwise the write is refused with VISIBILITY_NOT_ALLOWED.',
  'sticky: adding one sets containsPrivateClass, after which the repository can never be shared or made public (its history contains company data).',
  'never-published: company-private objects are never marked published and are never copied by a fork.',
] as const;

export function parseReleaseVersion(v: string): [number, number, number] | null {
  if (!new RegExp(RELEASE_VERSION_PATTERN).test(v)) return null;
  const [a = 0, b = 0, c = 0] = v.split('.').map(Number);
  return [a, b, c];
}

/** Negative if a < b, zero if equal, positive if a > b. 1.1 equals 1.1.0. */
export function compareReleaseVersions(a: string, b: string): number {
  const pa = parseReleaseVersion(a);
  const pb = parseReleaseVersion(b);
  if (!pa || !pb) throw new Error('Invalid release version');
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

// ---------------------------------------------------------------- compare

export interface FieldChange {
  /** JSON Pointer into entry data, at top-level field granularity (e.g. /steps). */
  path: string;
  before?: unknown;
  after?: unknown;
}

export interface EntryChange {
  entryId: string;
  typeId: string;
  title: string;
  change: 'added' | 'removed' | 'changed';
  /** For changed entries. */
  fields: FieldChange[];
  typeVersionChanged?: { from: number; to: number };
}

export interface Comparison {
  from: string;
  to: string;
  changes: EntryChange[];
  /** Plain-language sentences produced by describeChanges (WP-05). */
  summary: string[];
}

// ---------------------------------------------------------------- merge

export const CONFLICT_KINDS = ['field', 'delete-modify', 'type-version', 'add-add'] as const;
export type ConflictKind = (typeof CONFLICT_KINDS)[number];

/**
 * field: both sides changed the same top-level field to different values.
 * delete-modify: one side removed an entry the other changed.
 * type-version: the sides hold the entry at different type versions and at least one also changed it.
 * add-add: both sides added an entry with the same id and different content.
 */
export interface Conflict {
  /** Stable within one merge: `${entryId}` or `${entryId}${fieldPath}`. */
  id: string;
  kind: ConflictKind;
  entryId: string;
  fieldPath?: string;
  base?: unknown;
  ours?: unknown;
  theirs?: unknown;
}

export type ResolutionChoice = 'ours' | 'theirs' | 'edited';

export interface Resolution {
  conflictId: string;
  choice: ResolutionChoice;
  /** Required with `edited`; validated against the entry type like any other edit. */
  value?: unknown;
}

export interface MergeResult {
  /** Present when there are no unresolved conflicts. */
  tree?: TreeObject;
  conflicts: Conflict[];
  /** Changes taken automatically, so the screen can show everything that will happen. */
  applied: EntryChange[];
}

/** The rules WP-05 implements. Each has a randomised or named test. */
export const MERGE_RULES = [
  'base: for merges inside one repository (drafts and change requests), the merge base is the lowest common ancestor. With several, they are merged first into a virtual base; any conflict inside the virtual base leaves that field absent from the base.',
  'one-side-only: a change made on one side only is taken.',
  'same-change: identical changes on both sides are taken once.',
  'field-granularity: conflicts are detected per top-level field. Lists, groups and rich text are compared as whole values.',
  'never-auto-resolve: every conflict needs an explicit resolution. No last-writer-wins, no silent overwrite.',
  'complete-or-nothing: a merge with unresolved conflicts produces no commit.',
  'validated: every resolved or edited entry is validated against its type before the commit is written.',
] as const;

// ---------------------------------------------------------------- forks and updates

export const FORK_RULES = [
  'from-release: a fork is taken from a release of a knowledge repository the organisation can read.',
  'licence: the forking organisation accepts the repository licence; the acceptance is recorded.',
  'release-only-copy: forking copies the release commit, its tree and its entries, and nothing earlier. The fork history starts at that release; the release commit parents are recorded but not copied.',
  'knowledge-only: only published, knowledge-class objects are copied. A repository with containsPrivateClass can never be visible to another organisation, so its content can never be forked into one.',
  'receiving-rights: forking needs repo.fork on the source and repo.create in the receiving organisation (C7 COMPOSITE_ACTIONS).',
  'private: a fork starts private to the forking organisation.',
  'never-public-if-private-source: a fork of a repository that is not public can never be made shared or public.',
  'source-unaware: the source organisation cannot see the fork or anything in it, only that a fork exists and at which release (adoption).',
  'revocation: if the forking organisation loses read access to the source, the fork keeps its current versions and is offered no further updates.',
  'export-flag: a fork copies the source allowExportAndAgents value and cannot turn it on if the source has it off.',
] as const;

export interface IncomingChange extends EntryChange {
  /** True when it overlaps a change the company made since the base. */
  conflicts: boolean;
  conflictIds: string[];
}

/** What an update from source would do, before anything changes. */
export interface UpdatePreview {
  forkRepositoryId: string;
  fromRelease: { id: string; version: string };
  toRelease: { id: string; version: string };
  baseCommitId: string;
  incoming: IncomingChange[];
  conflicts: Conflict[];
}

/** The company's choice for each incoming change. Conflicting changes need a Resolution too. */
export interface UpdateDecision {
  entryId: string;
  decision: 'accept' | 'decline';
}

export const UPDATE_RULES = [
  "base-is-last-adopted-release: the merge base for an update is the release commit the fork last took (fork_adoptions.current_release_id), not a search of the history graph, because a fork never holds the source's unreleased versions.",
  'copy-release: applying an update copies the new release commit, tree and entries into the fork, as when forking.',
  'explicit: nothing in the fork changes until the company applies an update with a decision for every incoming change.',
  'decline-keeps-ours: a declined change keeps the fork value; the decision is recorded and shown in history.',
  'two-parents: the applied update is a commit whose parents are the fork head and the release commit, so the same change is not offered again.',
  'automations: if an accepted change touches an entry an automation is basedOn, that automation returns to draft with reason source-updated.',
] as const;

// ---------------------------------------------------------------- change requests

export const CHANGE_REQUEST_KINDS = ['internal', 'contribution'] as const;
export type ChangeRequestKind = (typeof CHANGE_REQUEST_KINDS)[number];

export const CHANGE_REQUEST_STATUSES = ['open', 'merged', 'closed'] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];

export interface ChangeRequest {
  id: string;
  /** Sequential per target repository, shown as #12. */
  number: number;
  kind: ChangeRequestKind;
  targetRepositoryId: string;
  targetBranch: 'main';
  /** internal: a draft in the same repository. contribution: contribution/<id> held in the target. */
  sourceRef: string;
  baseCommitId: string;
  headCommitId: string;
  title: string;
  description: string;
  status: ChangeRequestStatus;
  createdBy: Actor;
  /** For contributions: the organisation that proposed it and its fork. */
  contributor?: { orgId: string; forkRepositoryId: string };
  aiProposed: boolean;
  mergedCommitId?: string;
  mergedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export const REVIEW_DECISIONS = ['approve', 'request-changes', 'comment'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export interface Review {
  id: string;
  changeRequestId: string;
  reviewer: string;
  decision: ReviewDecision;
  body?: string;
  /** Approvals count only for the head they were given on. */
  headCommitId: string;
  createdAt: string;
}

export interface ReviewComment {
  id: string;
  changeRequestId: string;
  author: Actor;
  entryId?: string;
  fieldPath?: string;
  body: string;
  resolvedAt?: string;
  createdAt: string;
}

/** Per repository. Defaults apply when a repository sets nothing. */
export interface ReviewPolicy {
  requiredApprovals: number;
  /** Roles in the target organisation whose approval counts. */
  approverRoles: ('owner' | 'admin' | 'approver')[];
}
export const DEFAULT_REVIEW_POLICY: ReviewPolicy = {
  requiredApprovals: 1,
  approverRoles: ['owner', 'admin', 'approver'],
};

export const CHANGE_REQUEST_RULES = [
  'no-self-approval: the author of a change request, and the person an agent acted for, cannot approve it.',
  'agents-never-approve: agent accounts can open and comment on change requests but never review or merge.',
  'approvals-on-head: an approval counts only for the head it was given on; new changes need fresh approval.',
  'stale: if main has moved, the request must be brought up to date and any conflicts resolved before merging.',
  'ai-marked: change requests proposed by AI carry aiProposed and show it on screen.',
] as const;

export const CONTRIBUTION_RULES = [
  'clean-commit: a contribution is a new commit built on the release the fork last took from the source. It contains only the knowledge-class entries the company selected. The fork history, commit messages and authorship of other company members are never copied.',
  'no-company-entries: company-private entries and references to them are removed. If a knowledge entry references a company-private entry, that reference is removed and listed in the preview.',
  'no-company-sources: provenance sources pointing at company material are replaced per PROVENANCE_RULES.',
  'scan: text fields are scanned for ids of company files, datasets, connections and brain entries, and for the company name; any hit blocks sending until edited.',
  'preview: the contributor sees exactly the entries and fields that will be sent before sending.',
  'accepts-contributions: only repositories with acceptsContributions receive contributions, and only from forks of them.',
] as const;
