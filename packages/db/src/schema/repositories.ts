/**
 * Repositories and their versioned content (C3). Every row carries org_id: the organisation that
 * owns the repository. Inside that organisation everything is readable. Outside it, where the
 * repository is visible, only releases are: published objects and commits, releases and their
 * authorship and provenance snapshots. Drafts and unreleased versions never leave the organisation.
 */
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  Authorship,
  CommitBody,
  Entry,
  EntryProvenance,
  TreeObject,
  UpdateDecision,
  Resolution,
} from '@hub/contracts';
import {
  actorKind,
  commitKind,
  createdAt,
  forkUpdateStatus,
  id,
  licence,
  objectKind,
  ref,
  refKind,
  repositoryKind,
  shareGranteeKind,
  ts,
  updatedAt,
  visibility,
} from './_common.js';
import { organization, user } from './identity.js';

export const repositories = pgTable(
  'repositories',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    kind: repositoryKind('kind').notNull(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    summary: text('summary'),
    objective: text('objective'),
    industryCodes: text('industry_codes').array().notNull().default([]),
    functions: text('functions').array().notNull().default([]),
    useCases: text('use_cases').array().notNull().default([]),
    licence: licence('licence').notNull().default('hub-standard'),
    visibility: visibility('visibility').notNull().default('private'),
    reviewRequired: boolean('review_required').notNull().default(false),
    requiredApprovals: integer('required_approvals').notNull().default(1),
    acceptsContributions: boolean('accepts_contributions').notNull().default(false),
    allowExportAndAgents: boolean('allow_export_and_agents').notNull().default(true),
    containsPrivateClass: boolean('contains_private_class').notNull().default(false),
    defaultBranch: text('default_branch').notNull().default('main'),
    forkOfRepositoryId: ref('fork_of_repository_id'),
    forkOfReleaseId: ref('fork_of_release_id'),
    forkOfCommitId: text('fork_of_commit_id'),
    /** Set when the fork's organisation loses read access to the source. */
    sourceAccessRevokedAt: ts('source_access_revoked_at'),
    status: text('status').notNull().default('active'),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('repositories_org_slug_uq').on(t.orgId, t.slug),
    index('repositories_fork_of_idx').on(t.forkOfRepositoryId),
    index('repositories_visibility_idx').on(t.visibility),
  ],
);

export const repositoryShares = pgTable(
  'repository_shares',
  {
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    granteeKind: shareGranteeKind('grantee_kind').notNull(),
    /** An organisation id or a group id. */
    granteeId: ref('grantee_id').notNull(),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.repositoryId, t.granteeKind, t.granteeId] }),
    index('repository_shares_grantee_idx').on(t.granteeKind, t.granteeId),
  ],
);

/** Entry and tree objects, content-addressed, stored per repository. */
export const objects = pgTable(
  'objects',
  {
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    hash: text('hash').notNull(),
    kind: objectKind('kind').notNull(),
    body: jsonb('body').$type<Entry | TreeObject>().notNull(),
    /** For entry objects: whether the entry's type is company-private. */
    companyPrivate: boolean('company_private').notNull().default(false),
    /**
     * True once a release includes this object. Outside the owning organisation only published
     * objects are readable. Set by the release service (WP-08); never set back to false.
     */
    published: boolean('published').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.repositoryId, t.hash] })],
);

export const commits = pgTable(
  'commits',
  {
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    id: text('id').notNull(),
    treeHash: text('tree_hash').notNull(),
    parents: text('parents').array().notNull(),
    authorKind: actorKind('author_kind').notNull(),
    authorId: text('author_id').notNull(),
    onBehalfOf: text('on_behalf_of'),
    message: text('message').notNull(),
    kind: commitKind('kind').notNull(),
    /** The full hashed body, including provenance. */
    body: jsonb('body').$type<CommitBody>().notNull(),
    /** True for commits that are a release. Outside the owning organisation only these are readable. */
    published: boolean('published').notNull().default(false),
    committedAt: ts('committed_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.repositoryId, t.id] }),
    index('commits_committed_at_idx').on(t.repositoryId, t.committedAt),
  ],
);

/** Main, drafts and contribution refs. Moves are compare-and-swap on commit_id. */
export const refs = pgTable(
  'refs',
  {
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    name: text('name').notNull(),
    kind: refKind('kind').notNull(),
    commitId: text('commit_id').notNull(),
    ownerUserId: ref('owner_user_id').references(() => user.id),
    title: text('title'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.repositoryId, t.name] })],
);

/** Unsaved changes in a draft. */
export const draftChanges = pgTable(
  'draft_changes',
  {
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    refName: text('ref_name').notNull(),
    entryId: text('entry_id').notNull(),
    /** Null when the entry is removed in the draft. */
    entry: jsonb('entry').$type<Entry | null>(),
    provenance: jsonb('provenance').$type<EntryProvenance>(),
    updatedBy: ref('updated_by')
      .notNull()
      .references(() => user.id),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.repositoryId, t.refName, t.entryId] })],
);

export const releases = pgTable(
  'releases',
  {
    id: id(),
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    version: text('version').notNull(),
    major: integer('major').notNull(),
    minor: integer('minor').notNull(),
    patch: integer('patch').notNull().default(0),
    commitId: text('commit_id').notNull(),
    notes: text('notes').notNull().default(''),
    /**
     * Snapshot taken when the release is published, so readers outside the organisation see
     * authorship and provenance without reading unreleased history. Keyed by entry id.
     */
    authorship: jsonb('authorship').$type<Record<string, Authorship>>().notNull().default({}),
    entryProvenance: jsonb('entry_provenance')
      .$type<Record<string, EntryProvenance>>()
      .notNull()
      .default({}),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('releases_repo_version_uq').on(t.repositoryId, t.major, t.minor, t.patch),
    index('releases_repo_idx').on(t.repositoryId, t.createdAt),
  ],
);

/** Indexed provenance, mirrored from commit bodies for queries. */
export const provenance = pgTable(
  'provenance',
  {
    id: id(),
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    commitId: text('commit_id').notNull(),
    entryId: text('entry_id').notNull(),
    basis: text('basis').notNull(),
    sources: jsonb('sources').notNull(),
    ai: text('ai').notNull(),
    aiCallId: ref('ai_call_id'),
    acceptedBy: ref('accepted_by'),
    /** Mirrors commits.published. */
    published: boolean('published').notNull().default(false),
    actorKind: actorKind('actor_kind').notNull(),
    actorId: text('actor_id').notNull(),
    onBehalfOf: text('on_behalf_of'),
    createdAt: createdAt(),
  },
  (t) => [index('provenance_entry_idx').on(t.repositoryId, t.entryId)],
);

export const licenceAcceptances = pgTable(
  'licence_acceptances',
  {
    id: id(),
    /** The forking organisation. */
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    sourceRepositoryId: ref('source_repository_id').notNull(),
    releaseId: ref('release_id').notNull(),
    forkRepositoryId: ref('fork_repository_id').notNull(),
    licence: licence('licence').notNull(),
    acceptedBy: ref('accepted_by')
      .notNull()
      .references(() => user.id),
    acceptedAt: createdAt(),
  },
  (t) => [index('licence_acceptances_source_idx').on(t.sourceRepositoryId)],
);

export const forkUpdates = pgTable(
  'fork_updates',
  {
    id: id(),
    forkRepositoryId: ref('fork_repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    fromReleaseId: ref('from_release_id').notNull(),
    toReleaseId: ref('to_release_id').notNull(),
    status: forkUpdateStatus('status').notNull().default('previewed'),
    decisions: jsonb('decisions').$type<UpdateDecision[]>().notNull().default([]),
    resolutions: jsonb('resolutions').$type<Resolution[]>().notNull().default([]),
    resultCommitId: text('result_commit_id'),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    appliedAt: ts('applied_at'),
  },
  (t) => [index('fork_updates_fork_idx').on(t.forkRepositoryId)],
);

/**
 * Adoption, visible to the source owner: which organisations forked which release and which
 * release they last took. Written by the fork service; holds no fork content.
 */
export const forkAdoptions = pgTable(
  'fork_adoptions',
  {
    forkRepositoryId: ref('fork_repository_id')
      .primaryKey()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    /** The source repository's owner: readers of this row. */
    orgId: ref('org_id').notNull(),
    sourceRepositoryId: ref('source_repository_id').notNull(),
    forkOrgId: ref('fork_org_id').notNull(),
    forkedReleaseId: ref('forked_release_id').notNull(),
    currentReleaseId: ref('current_release_id').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [index('fork_adoptions_source_idx').on(t.sourceRepositoryId)],
);

export const watches = pgTable(
  'watches',
  {
    userId: ref('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.repositoryId] })],
);
