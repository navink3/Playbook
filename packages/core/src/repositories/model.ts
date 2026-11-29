/**
 * What the repository service returns: versioning shapes built from database rows. Nothing here
 * touches the Database; load.ts reads the rows through the actor's transaction.
 */
import {
  DEFAULT_REVIEW_POLICY,
  type Actor,
  type Authorship,
  type Commit,
  type CommitKind,
  type EntryProvenance,
  type Release,
  type Repository,
  type ResolvedSource,
  type ReviewPolicy,
} from '@playbook/contracts';
import type { schema } from '@playbook/db';

export type RepositoryRow = typeof schema.repositories.$inferSelect;
export type ReleaseRow = typeof schema.releases.$inferSelect;
export type RefRow = typeof schema.refs.$inferSelect;

/** A release without its authorship and provenance snapshot, for lists. */
export interface ReleaseSummary {
  id: string;
  repositoryId: string;
  version: string;
  commitId: string;
  notes: string;
  createdBy: string;
  createdAt: string;
}

/** A repository as the service returns it: versioning Repository plus its review rule and latest release. */
export interface RepositoryDetails extends Repository {
  /** The repository's review rule: required approvals from its column, roles from the versioning default. */
  reviewPolicy: ReviewPolicy;
  latestRelease: ReleaseSummary | null;
}

/** One version (commit) as shown in history. */
export interface VersionSummary {
  id: string;
  parents: string[];
  author: Actor;
  message: string;
  createdAt: string;
  kind: CommitKind;
  /** The release number, when this version is a release. */
  releaseVersion?: string;
}

/** An entry as read from a version. */
export interface EntryView {
  id: string;
  typeId: string;
  typeVersion: number;
  title: string;
  data: Record<string, unknown>;
  companyPrivate: boolean;
}

/**
 * An entry in a list; with listEntries withAuthorship, who wrote it, and with withProvenance, what
 * it rests on and its sources resolved for the reader.
 */
export interface ListedEntry extends EntryView {
  authorship?: Authorship | null;
  provenance?: EntryProvenance | null;
  /** Provenance.sources resolved for the reader, in the same order. */
  sources?: ResolvedSource[];
}

/** An entry with who wrote it and what it rests on. */
export interface EntryDetails extends EntryView {
  /** The version it was read at. */
  versionId: string;
  authorship: Authorship | null;
  provenance: EntryProvenance | null;
  /** Provenance.sources resolved for the reader, in the same order. */
  sources: ResolvedSource[];
}

export interface PendingChange {
  entryId: string;
  change: 'added' | 'changed' | 'removed';
  title: string;
}

/** A draft: a person's working copy. */
export interface DraftDetails {
  /** The uuid in draft/<id>. */
  id: string;
  refName: string;
  title: string;
  ownerUserId: string | null;
  /** The version the draft and the main version last had in common. */
  baseVersionId: string | null;
  headVersionId: string;
  pendingChanges: PendingChange[];
  updatedAt: string;
}

/** Someone who wrote versions of a repository. */
export interface Contributor {
  actor: Actor;
  /**
   * Inside the organisation: versions they saved that added or changed entries. Outside it:
   * releases whose authorship lists them.
   */
  versions: number;
  lastContributedAt: string;
}

export interface Share {
  granteeKind: 'organisation' | 'group';
  granteeId: string;
  createdBy: string;
  createdAt: string;
}

function iso(value: string): string {
  return new Date(value).toISOString();
}

export function toReleaseSummary(row: ReleaseRow): ReleaseSummary {
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    version: row.version,
    commitId: row.commitId,
    notes: row.notes,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
  };
}

export function toRelease(row: ReleaseRow): Release {
  return {
    ...toReleaseSummary(row),
    authorship: row.authorship,
    entryProvenance: row.entryProvenance,
  };
}

export function toRepository(
  row: RepositoryRow,
  latestRelease: ReleaseRow | null = null,
): RepositoryDetails {
  return {
    id: row.id,
    orgId: row.orgId,
    kind: row.kind,
    slug: row.slug,
    name: row.name,
    ...(row.summary !== null ? { summary: row.summary } : {}),
    ...(row.objective !== null ? { objective: row.objective } : {}),
    industryCodes: row.industryCodes,
    functions: row.functions,
    useCases: row.useCases,
    licence: row.licence,
    visibility: row.visibility,
    reviewRequired: row.reviewRequired,
    acceptsContributions: row.acceptsContributions,
    allowExportAndAgents: row.allowExportAndAgents,
    containsPrivateClass: row.containsPrivateClass,
    defaultBranch: 'main',
    forkOf:
      row.forkOfRepositoryId && row.forkOfReleaseId && row.forkOfCommitId
        ? {
            repositoryId: row.forkOfRepositoryId,
            releaseId: row.forkOfReleaseId,
            commitId: row.forkOfCommitId,
          }
        : null,
    status: row.status === 'archived' ? 'archived' : 'active',
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    reviewPolicy: {
      requiredApprovals: row.requiredApprovals,
      approverRoles: [...DEFAULT_REVIEW_POLICY.approverRoles],
    },
    latestRelease: latestRelease ? toReleaseSummary(latestRelease) : null,
  };
}

export function toVersionSummary(commit: Commit, releaseVersion?: string): VersionSummary {
  return {
    id: commit.id,
    parents: [...commit.parents],
    author: commit.author,
    message: commit.message,
    createdAt: commit.createdAt,
    kind: commit.kind,
    ...(releaseVersion !== undefined ? { releaseVersion } : {}),
  };
}

/** The draft id (uuid) in a draft ref name. */
export function draftIdOf(refName: string): string {
  return refName.slice('draft/'.length);
}

export function draftRefName(draftId: string): string {
  return `draft/${draftId}`;
}
