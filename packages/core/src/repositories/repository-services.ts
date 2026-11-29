/**
 * Repositories: create, read, list, settings, visibility and sharing (versioning
 * REPOSITORY_KIND_RULES, PRIVATE_CLASS_RULES, FORK_RULES; permission repo.*).
 */
import { and, asc, count, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  PlaybookError,
  LICENCES,
  REPOSITORY_KINDS,
  REPOSITORY_KIND_RULES,
  VISIBILITIES,
  validationError,
  type Licence,
  type RepositoryKind,
  type ValidationIssue,
  type Visibility,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { TypeRegistry } from '@playbook/ontology';
import { registryFor } from './registry.js';
import { createCommit, createObjectStore, createRef, openRepository } from '@playbook/vcs';
import { authorize } from '../access/index.js';
import { recordCommitProvenance } from '../provenance/index.js';
import { defineService } from '../service/index.js';
import { indexRepository } from '../discovery/indexing.js';
import {
  latestReleaseRow,
  loadRepository,
  organisationResource,
  personOf,
  readRepositoryRow,
  type OrganisationResource,
  type RepositoryResource,
} from './load.js';
import { toRepository, type RepositoryDetails, type RepositoryRow, type Share } from './model.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const SLUG_PATTERN = '^[a-z0-9][a-z0-9-]{1,62}$';
const TEXT_LIST = {
  type: 'array',
  maxItems: 50,
  items: { type: 'string', minLength: 1, maxLength: 200 },
} as const;

/** The descriptive settings shared by create and update. */
const METADATA_PROPERTIES = {
  name: { type: 'string', minLength: 1, maxLength: 200 },
  summary: { type: 'string', maxLength: 500 },
  objective: { type: 'string', maxLength: 2000 },
  industryCodes: { type: 'array', maxItems: 20, items: { type: 'string' } },
  functions: TEXT_LIST,
  useCases: TEXT_LIST,
  licence: { enum: [...LICENCES] },
  reviewRequired: { type: 'boolean' },
  requiredApprovals: { type: 'integer', minimum: 1, maximum: 10 },
  acceptsContributions: { type: 'boolean' },
  allowExportAndAgents: { type: 'boolean' },
} as const;

interface Metadata {
  name?: string;
  summary?: string;
  objective?: string;
  industryCodes?: string[];
  functions?: string[];
  useCases?: string[];
  licence?: Licence;
  reviewRequired?: boolean;
  requiredApprovals?: number;
  acceptsContributions?: boolean;
  allowExportAndAgents?: boolean;
}

function refuseVisibility(message: string, field = '/visibility'): PlaybookError {
  return new PlaybookError('VISIBILITY_NOT_ALLOWED', { field, message });
}

/** Industry codes must come from the industry list, loaded as data. */
function checkIndustries(registry: TypeRegistry, codes: readonly string[] | undefined): void {
  if (!codes) return;
  const known = new Set(registry.industries.industries.map((i) => i.code));
  const issues: ValidationIssue[] = [];
  codes.forEach((code, i) => {
    if (!known.has(code))
      issues.push({
        field: `/industryCodes/${i}`,
        code: 'not-an-option',
        message: 'This industry is not in the industry list.',
      });
  });
  if (new Set(codes).size !== codes.length)
    issues.push({
      field: '/industryCodes',
      code: 'not-unique',
      message: 'Each industry can be listed once.',
    });
  if (issues.length > 0) throw validationError(issues);
}

function checkContributions(kind: RepositoryKind, accepts: boolean | undefined): void {
  if (accepts && !REPOSITORY_KIND_RULES[kind].forkable)
    throw validationError([
      {
        field: '/acceptsContributions',
        code: 'invalid',
        message: 'Only playbook repositories can receive contributions.',
      },
    ]);
}

/**
 * FORK_RULES never-public-if-private-source and export-flag. Whether the source was public can only
 * be confirmed while it is still visible; otherwise the fork is treated as a fork of a private one.
 */
async function forkSource(tx: Transaction, row: RepositoryRow): Promise<RepositoryRow | null> {
  return row.forkOfRepositoryId ? readRepositoryRow(tx, row.forkOfRepositoryId) : null;
}

/** Why the repository may not be visible outside its organisation, or null when it may. */
async function outsideVisibilityRefusal(
  tx: Transaction,
  row: RepositoryRow,
  target: Visibility,
): Promise<string | null> {
  if (target === 'private') return null;
  if (!REPOSITORY_KIND_RULES[row.kind].visibilities.includes(target))
    return row.kind === 'brain'
      ? 'A Company Brain is always private.'
      : 'This kind of repository cannot have that visibility.';
  if (row.containsPrivateClass)
    return 'This repository has held company information, so it can never be shared or made public.';
  if (row.forkOfRepositoryId) {
    const source = await forkSource(tx, row);
    if (!source || source.visibility !== 'public')
      return 'This is a copy of a repository that is not public, so it cannot be shared or made public.';
  }
  return null;
}

function slugFrom(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
  return base.length >= 2 ? base : `repository${base ? `-${base}` : ''}`;
}

async function slugTaken(tx: Transaction, orgId: string, slug: string): Promise<boolean> {
  const r = schema.repositories;
  const [row] = await tx
    .select({ n: count() })
    .from(r)
    .where(and(eq(r.orgId, orgId), eq(r.slug, slug)));
  return (row?.n ?? 0) > 0;
}

/** A repository's web address: the one given (refused if taken), or one made from its name. */
export async function chooseSlug(
  tx: Transaction,
  orgId: string,
  name: string,
  given: string | undefined,
): Promise<string> {
  if (given !== undefined) {
    if (await slugTaken(tx, orgId, given))
      throw validationError([
        {
          field: '/slug',
          code: 'not-unique',
          message: 'Another repository in your organisation already uses this web address.',
        },
      ]);
    return given;
  }
  const base = slugFrom(name);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (!(await slugTaken(tx, orgId, candidate))) return candidate;
  }
}

// ------------------------------------------------------------ create

export interface CreateRepositoryInput extends Metadata {
  /** Defaults to the actor's organisation; any other is NOT_FOUND. */
  orgId?: string;
  kind?: RepositoryKind;
  name: string;
  /** Web address within the organisation. Made from the name when left out. */
  slug?: string;
  visibility?: Visibility;
}

/**
 * Creates a repository with its first version (an empty initial commit) and its main version.
 * Industry packs need an operator organisation (FORBIDDEN otherwise); an organisation has at most
 * one Company Brain (SINGLETON_EXISTS).
 */
export const createRepository = defineService<
  CreateRepositoryInput,
  OrganisationResource,
  RepositoryDetails
>({
  action: 'repo.create',
  resourceKind: 'repository',
  input: {
    type: 'object',
    required: ['name'],
    additionalProperties: false,
    properties: {
      orgId: { type: 'string' },
      kind: { enum: [...REPOSITORY_KINDS] },
      slug: { type: 'string', pattern: SLUG_PATTERN },
      visibility: { enum: [...VISIBILITIES] },
      ...METADATA_PROPERTIES,
    },
  },
  load: async (_tx, input, actor) => organisationResource(actor, input.orgId),
  act: async ({ tx, actor, input, decision, resource }) => {
    const kind = input.kind ?? 'knowledge';
    const rules = REPOSITORY_KIND_RULES[kind];
    if (rules.operatorOwned && !decision.principal?.isOperator)
      throw new PlaybookError('FORBIDDEN', {
        field: '/kind',
        message: 'Only Playbook operators can create industry packs.',
      });
    const visibility =
      input.visibility ??
      (rules.visibilities.includes('private') ? 'private' : rules.visibilities[0]!);
    if (!rules.visibilities.includes(visibility))
      throw refuseVisibility(
        kind === 'brain'
          ? 'A Company Brain is always private.'
          : 'This kind of repository cannot have that visibility.',
      );
    // Starting outside private is the same decision as changing visibility later, so it needs
    // the same right (owners and admins; never an agent). Kinds with one visibility have no choice.
    if (visibility !== 'private' && rules.visibilities.includes('private'))
      await authorize(tx, actor, 'repo.change-visibility', resource);
    if (rules.perOrganisation !== null) {
      // Serialise creators in this organisation so two cannot both pass the count.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`repositories:${kind}:${actor.orgId}`}))`,
      );
      const r = schema.repositories;
      const [existing] = await tx
        .select({ n: count() })
        .from(r)
        .where(and(eq(r.orgId, actor.orgId), eq(r.kind, kind)));
      if ((existing?.n ?? 0) >= rules.perOrganisation)
        throw new PlaybookError('SINGLETON_EXISTS', {
          field: '/kind',
          message: 'Your organisation already has a Company Brain.',
        });
    }
    checkContributions(kind, input.acceptsContributions);
    const registry = await registryFor(tx);
    checkIndustries(registry, input.industryCodes);
    const slug = await chooseSlug(tx, actor.orgId, input.name, input.slug);

    const [row] = await tx
      .insert(schema.repositories)
      .values({
        orgId: actor.orgId,
        kind,
        slug,
        name: input.name,
        summary: input.summary ?? null,
        objective: input.objective ?? null,
        industryCodes: input.industryCodes ?? [],
        functions: input.functions ?? [],
        useCases: input.useCases ?? [],
        licence: input.licence ?? 'hub-standard',
        visibility,
        reviewRequired: input.reviewRequired ?? false,
        requiredApprovals: input.requiredApprovals ?? 1,
        acceptsContributions: input.acceptsContributions ?? false,
        allowExportAndAgents: input.allowExportAndAgents ?? true,
        createdBy: personOf(actor),
      })
      .returning();

    const scope = await openRepository(tx, row!.id);
    const store = createObjectStore(tx, scope, {
      isCompanyPrivate: () => true, // only the empty tree is stored here
    });
    const tree = await store.putTree({ entries: {} });
    const commit = await createCommit(tx, scope, {
      tree,
      parents: [],
      author: actor,
      message: 'Created the repository',
      kind: 'initial',
      provenance: [],
    });
    await recordCommitProvenance(tx, scope, commit);
    await createRef(tx, scope, { name: 'main', commitId: commit.id });
    return toRepository(row!);
  },
  auditDetails: (out) => ({ repositoryId: out.id, kind: out.kind }),
});

// ------------------------------------------------------------ read and list

export const getRepository = defineService<
  { repositoryId: string },
  RepositoryResource,
  RepositoryDetails
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, resource }) =>
    toRepository(resource.row, await latestReleaseRow(tx, resource.id)),
});

export interface ListRepositoriesInput {
  orgId?: string;
  kind?: RepositoryKind;
  /** true: only forks; false: only originals. */
  forks?: boolean;
  limit?: number;
}

/** The repositories the actor's organisation owns, by name. */
export const listRepositories = defineService<
  ListRepositoriesInput,
  OrganisationResource,
  RepositoryDetails[]
>({
  action: 'repo.view',
  resourceKind: 'repository',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: {
      orgId: { type: 'string' },
      kind: { enum: [...REPOSITORY_KINDS] },
      forks: { type: 'boolean' },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
  },
  load: async (_tx, input, actor) => organisationResource(actor, input.orgId),
  act: async ({ tx, actor, input }) => {
    const r = schema.repositories;
    const conditions = [eq(r.orgId, actor.orgId)];
    if (input.kind) conditions.push(eq(r.kind, input.kind));
    if (input.forks === true) conditions.push(isNotNull(r.forkOfRepositoryId));
    if (input.forks === false) conditions.push(isNull(r.forkOfRepositoryId));
    const rows = await tx
      .select()
      .from(r)
      .where(and(...conditions))
      .orderBy(asc(r.name), asc(r.id))
      .limit(input.limit ?? 50);
    return rows.map((row) => toRepository(row));
  },
});

// ------------------------------------------------------------ settings

/** Settings the library card shows, or that take a repository in or out of the library. */
const CARD_SETTINGS = [
  'name',
  'summary',
  'objective',
  'industryCodes',
  'functions',
  'useCases',
  'status',
] as const;

export interface UpdateRepositoryInput extends Metadata {
  repositoryId: string;
  status?: 'active' | 'archived';
}

/**
 * Updates a repository's description, licence, review rule and other settings. Archiving or
 * restoring also needs repo.archive. A fork cannot allow export and outside AI tools when its
 * source does not (FORK_RULES export-flag).
 */
export const updateRepository = defineService<
  UpdateRepositoryInput,
  RepositoryResource,
  RepositoryDetails
>({
  action: 'repo.update-settings',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      status: { enum: ['active', 'archived'] },
      ...METADATA_PROPERTIES,
    },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const row = resource.row;
    if (input.status !== undefined && input.status !== row.status)
      await authorize(tx, actor, 'repo.archive', resource);
    checkContributions(row.kind, input.acceptsContributions);
    if (input.industryCodes) checkIndustries(await registryFor(tx), input.industryCodes);
    if (
      input.allowExportAndAgents === true &&
      !row.allowExportAndAgents &&
      row.forkOfRepositoryId
    ) {
      const source = await forkSource(tx, row);
      if (!source || !source.allowExportAndAgents)
        throw new PlaybookError('FORBIDDEN', {
          field: '/allowExportAndAgents',
          message:
            'The author of the original has turned off export and outside AI tools, so this copy cannot turn them on.',
        });
    }
    const { repositoryId: _id, ...patch } = input;
    if (Object.keys(patch).length === 0)
      return toRepository(row, await latestReleaseRow(tx, row.id));
    const [updated] = await tx
      .update(schema.repositories)
      .set({ ...patch, updatedAt: sql`now()` })
      .where(eq(schema.repositories.id, row.id))
      .returning();
    // The library card shows these settings; archiving takes the repository out of it.
    if (CARD_SETTINGS.some((key) => key in patch)) await indexRepository(tx, row.id);
    return toRepository(updated!, await latestReleaseRow(tx, row.id));
  },
  auditDetails: (_out, { input }) => ({
    fields: Object.keys(input).filter((k) => k !== 'repositoryId'),
  }),
});

/**
 * Changes who can see a repository. Refused with VISIBILITY_NOT_ALLOWED for a visibility its kind
 * does not allow, once it has held company-private entries (PRIVATE_CLASS_RULES sticky), and for a
 * fork of a source that is not public.
 */
export const setVisibility = defineService<
  { repositoryId: string; visibility: Visibility },
  RepositoryResource,
  RepositoryDetails
>({
  action: 'repo.change-visibility',
  input: {
    type: 'object',
    required: ['repositoryId', 'visibility'],
    additionalProperties: false,
    properties: { repositoryId: UUID, visibility: { enum: [...VISIBILITIES] } },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, input, resource }) => {
    const row = (await readRepositoryRow(tx, resource.id, { forUpdate: true }))!;
    if (input.visibility !== row.visibility) {
      const refusal = await outsideVisibilityRefusal(tx, row, input.visibility);
      if (refusal) throw refuseVisibility(refusal);
      const [updated] = await tx
        .update(schema.repositories)
        .set({ visibility: input.visibility, updatedAt: sql`now()` })
        .where(eq(schema.repositories.id, row.id))
        .returning();
      await indexRepository(tx, row.id);
      return toRepository(updated!, await latestReleaseRow(tx, row.id));
    }
    return toRepository(row, await latestReleaseRow(tx, row.id));
  },
  auditDetails: (out, { resource }) => ({ from: resource.row.visibility, to: out.visibility }),
});

// ------------------------------------------------------------ sharing

export interface ShareInput {
  repositoryId: string;
  granteeKind: 'organisation' | 'group';
  granteeId: string;
}

const SHARE_INPUT = {
  type: 'object',
  required: ['repositoryId', 'granteeKind', 'granteeId'],
  additionalProperties: false,
  properties: {
    repositoryId: UUID,
    granteeKind: { enum: ['organisation', 'group'] },
    granteeId: UUID,
  },
} as const;

type ShareRow = typeof schema.repositoryShares.$inferSelect;

function toShare(row: ShareRow): Share {
  return {
    granteeKind: row.granteeKind,
    granteeId: row.granteeId,
    createdBy: row.createdBy,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

/**
 * Shares a repository with an organisation or a group (portfolio or network). The share takes
 * effect while the repository's visibility is "shared". Refused with VISIBILITY_NOT_ALLOWED where
 * the repository could never be shared.
 */
export const addShare = defineService<ShareInput, RepositoryResource, Share>({
  action: 'repo.share',
  input: SHARE_INPUT,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const row = (await readRepositoryRow(tx, resource.id, { forUpdate: true }))!;
    const refusal = await outsideVisibilityRefusal(tx, row, 'shared');
    if (refusal) throw refuseVisibility(refusal, '/granteeId');
    if (input.granteeKind === 'organisation' && input.granteeId === row.orgId)
      throw validationError([
        {
          field: '/granteeId',
          code: 'invalid',
          message: 'Everyone in your organisation can already see this repository.',
        },
      ]);
    const s = schema.repositoryShares;
    await tx
      .insert(s)
      .values({
        repositoryId: row.id,
        orgId: row.orgId,
        granteeKind: input.granteeKind,
        granteeId: input.granteeId,
        createdBy: personOf(actor),
      })
      .onConflictDoNothing();
    const [share] = await tx
      .select()
      .from(s)
      .where(
        and(
          eq(s.repositoryId, row.id),
          eq(s.granteeKind, input.granteeKind),
          eq(s.granteeId, input.granteeId),
        ),
      );
    return toShare(share!);
  },
  auditDetails: (out) => ({ granteeKind: out.granteeKind, granteeId: out.granteeId }),
});

/** Stops sharing a repository with an organisation or group. NOT_FOUND when it was not shared. */
export const removeShare = defineService<ShareInput, RepositoryResource, { removed: true }>({
  action: 'repo.share',
  input: SHARE_INPUT,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, input, resource }) => {
    const s = schema.repositoryShares;
    const rows = await tx
      .delete(s)
      .where(
        and(
          eq(s.repositoryId, resource.id),
          eq(s.granteeKind, input.granteeKind),
          eq(s.granteeId, input.granteeId),
        ),
      )
      .returning({ granteeId: s.granteeId });
    if (rows.length === 0) throw new PlaybookError('NOT_FOUND');
    return { removed: true };
  },
  auditDetails: (_out, { input }) => ({
    granteeKind: input.granteeKind,
    granteeId: input.granteeId,
  }),
});

/** The organisations and groups a repository is shared with. Only its own organisation sees them. */
export const listShares = defineService<{ repositoryId: string }, RepositoryResource, Share[]>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, resource }) => {
    const s = schema.repositoryShares;
    const rows = await tx
      .select()
      .from(s)
      .where(eq(s.repositoryId, resource.id))
      .orderBy(asc(s.createdAt), asc(s.granteeId));
    return rows.map(toShare);
  },
});
