/**
 * Forking (C3 FORK_RULES) and where a fork came from. A fork is a copy of one release: its history
 * starts at that release, it is private to the forking organisation, and the licence acceptance
 * and the adoption (which release it is on) are recorded in the forking organisation's
 * transaction. The source's owner sees the adoption, never the fork.
 */
import { and, count, eq } from 'drizzle-orm';
import {
  HubError,
  REPOSITORY_KIND_RULES,
  compareReleaseVersions,
  validationError,
  type Actor,
} from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { copyRelease, createRef, openRepository } from '@hub/vcs';
import { recordCommitProvenance } from '../provenance/index.js';
import {
  loadRepository,
  toRepository,
  type RepositoryDetails,
  type RepositoryResource,
} from '../repositories/index.js';
import { defineService } from '../service/index.js';
import {
  loadFork,
  readLicenceAcceptance,
  readReleases,
  readSource,
  recordSourceAccess,
  type ForkResource,
} from './load.js';
import {
  iso,
  toReleaseSummary,
  type Adoption,
  type ForkReleaseRow,
  type ForkSourceDetails,
  type ForkUpdateRow,
} from './model.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const SLUG_PATTERN = '^[a-z0-9][a-z0-9-]{1,62}$';

/** The person behind an actor: the user, or the person an agent acts for. */
export function personOf(actor: Actor): string {
  const person = actor.kind === 'agent' ? actor.onBehalfOf : actor.id;
  if (actor.kind === 'system' || !person)
    throw new HubError('FORBIDDEN', {
      message: 'Only a person, or an agent for a person, can do this.',
    });
  return person;
}

// ------------------------------------------------------------ web address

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

/** The fork's web address: the one given (refused if taken), or one made from its name. */
async function chooseSlug(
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

// ------------------------------------------------------------ fork

export interface ForkRepositoryInput {
  /** The source repository. */
  repositoryId: string;
  /** The release to fork. Forks are always taken from a release. */
  releaseId: string;
  /** Defaults to the source's name. */
  name?: string;
  /** Web address in the forking organisation; made from the name when left out. */
  slug?: string;
  /** Must be true: the organisation accepts the source's licence (LICENCE_NOT_ACCEPTED otherwise). */
  acceptLicence?: boolean;
}

/**
 * Forks a release into the actor's organisation (C3 FORK_RULES). Needs repo.fork on the source and
 * repo.create in the receiving organisation (C7 COMPOSITE_ACTIONS, checked by defineService).
 * Copies the release only (copyRelease), never earlier versions, and records the source, the
 * release, the licence acceptance and the adoption. The fork is private, kind knowledge, and
 * copies the source's licence and export setting (FORK_RULES export-flag).
 */
export const forkRepository = defineService<
  ForkRepositoryInput,
  RepositoryResource,
  RepositoryDetails
>({
  action: 'repo.fork',
  input: {
    type: 'object',
    required: ['repositoryId', 'releaseId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      releaseId: UUID,
      name: { type: 'string', minLength: 1, maxLength: 200 },
      slug: { type: 'string', pattern: SLUG_PATTERN },
      acceptLicence: { type: 'boolean' },
    },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const source = resource.row;
    if (!REPOSITORY_KIND_RULES[source.kind].forkable)
      throw new HubError('FORBIDDEN', {
        message:
          source.kind === 'industry'
            ? 'Industry packs are used by reference, so they cannot be forked.'
            : 'A Company Brain cannot be forked.',
      });
    const release = (await readReleases(tx, source.id)).find((r) => r.id === input.releaseId);
    if (!release)
      throw new HubError('NOT_FOUND', {
        field: '/releaseId',
        message: 'We could not find that release.',
      });
    if (input.acceptLicence !== true)
      throw new HubError('LICENCE_NOT_ACCEPTED', { field: '/acceptLicence' });

    const person = personOf(actor);
    const name = input.name ?? source.name;
    const slug = await chooseSlug(tx, actor.orgId, name, input.slug);
    const [row] = await tx
      .insert(schema.repositories)
      .values({
        orgId: actor.orgId,
        kind: 'knowledge',
        slug,
        name,
        summary: source.summary,
        objective: source.objective,
        industryCodes: source.industryCodes,
        functions: source.functions,
        useCases: source.useCases,
        licence: source.licence,
        visibility: 'private',
        allowExportAndAgents: source.allowExportAndAgents,
        forkOfRepositoryId: source.id,
        forkOfReleaseId: release.id,
        forkOfCommitId: release.commitId,
        createdBy: person,
      })
      .returning();
    const fork = row!;

    const from = await openRepository(tx, source.id);
    const to = await openRepository(tx, fork.id);
    const commit = await copyRelease(tx, from, to, release.commitId);
    await recordCommitProvenance(tx, to, commit);
    await createRef(tx, to, { name: 'main', commitId: commit.id });

    await tx.insert(schema.licenceAcceptances).values({
      orgId: actor.orgId,
      sourceRepositoryId: source.id,
      releaseId: release.id,
      forkRepositoryId: fork.id,
      licence: source.licence,
      acceptedBy: person,
    });
    await tx.insert(schema.forkAdoptions).values({
      forkRepositoryId: fork.id,
      orgId: source.orgId,
      sourceRepositoryId: source.id,
      forkOrgId: actor.orgId,
      forkedReleaseId: release.id,
      currentReleaseId: release.id,
    });
    return toRepository(fork);
  },
  auditDetails: (out) => ({
    forkRepositoryId: out.id,
    releaseId: out.forkOf?.releaseId,
    versionId: out.forkOf?.commitId,
  }),
});

// ------------------------------------------------------------ detecting updates

/**
 * The update offered from the release the fork last took to a newer one: the fork_updates row
 * still waiting (status previewed) for that pair, or a new one. One row per pair, so the same
 * update keeps the same id however often it is detected or previewed.
 */
export async function offerUpdate(
  tx: Transaction,
  actor: Actor,
  fork: ForkResource,
  fromReleaseId: string,
  toReleaseId: string,
): Promise<ForkUpdateRow> {
  const u = schema.forkUpdates;
  const [existing] = await tx
    .select()
    .from(u)
    .where(
      and(
        eq(u.forkRepositoryId, fork.id),
        eq(u.fromReleaseId, fromReleaseId),
        eq(u.toReleaseId, toReleaseId),
        eq(u.status, 'previewed'),
      ),
    )
    .limit(1);
  if (existing) return existing;
  const [created] = await tx
    .insert(u)
    .values({
      forkRepositoryId: fork.id,
      orgId: fork.orgId,
      fromReleaseId,
      toReleaseId,
      createdBy: personOf(actor),
    })
    .returning();
  return created!;
}

/** Releases newer than the current one, oldest first. */
export function newerThan(releases: readonly ForkReleaseRow[], current: ForkReleaseRow | null) {
  if (!current) return [];
  return releases
    .filter((r) => compareReleaseVersions(r.version, current.version) > 0)
    .sort((a, b) => compareReleaseVersions(a.version, b.version));
}

/**
 * Where a fork came from, the release it is on, and whether the source has a newer release
 * (detection). A newer release is recorded as an update offered to the fork (fork_updates), so
 * it keeps one id from detection to applying. Once the organisation can no longer see the source,
 * nothing is offered and accessRevoked is true; the fork itself is unchanged and still opens.
 * Only the forking organisation can ask; anyone else gets NOT_FOUND.
 */
export const getForkSource = defineService<
  { repositoryId: string },
  ForkResource,
  ForkSourceDetails
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: (tx, input, actor) => loadFork(tx, actor, input.repositoryId),
  act: async ({ tx, actor, resource }) => {
    const view = await readSource(tx, resource);
    const accessRevokedAt = await recordSourceAccess(tx, resource, view.source !== null);
    const byId = (id: string) => view.releases.find((r) => r.id === id) ?? null;
    const current = byId(view.currentReleaseId);
    const latest = view.releases[0] ?? null;
    const newer = newerThan(view.releases, current);
    const pending =
      newer.length > 0 && latest
        ? await offerUpdate(tx, actor, resource, view.currentReleaseId, latest.id)
        : null;
    const forked = byId(resource.fork.forkedReleaseId);
    const licence = await readLicenceAcceptance(tx, resource.id);
    return {
      forkRepositoryId: resource.id,
      forkOf: {
        repositoryId: resource.fork.sourceRepositoryId,
        releaseId: resource.fork.forkedReleaseId,
        commitId: resource.fork.forkedCommitId,
      },
      repository: view.source ? toRepository(view.source.row, latest) : null,
      forkedRelease: forked ? toReleaseSummary(forked) : null,
      currentReleaseId: view.currentReleaseId,
      currentRelease: current ? toReleaseSummary(current) : null,
      latestRelease: latest ? toReleaseSummary(latest) : null,
      newerReleases: newer.map(toReleaseSummary),
      updateAvailable: newer.length > 0,
      pendingUpdateId: pending?.id ?? null,
      accessRevoked: view.source === null,
      accessRevokedAt: accessRevokedAt ? iso(accessRevokedAt) : null,
      licence: licence
        ? {
            licence: licence.licence,
            releaseId: licence.releaseId,
            acceptedBy: licence.acceptedBy,
            acceptedAt: iso(licence.acceptedAt),
          }
        : null,
    };
  },
  auditDetails: (out) => ({
    updateAvailable: out.updateAvailable,
    accessRevoked: out.accessRevoked,
  }),
});

// ------------------------------------------------------------ adoption, for the source's owner

/**
 * Which organisations forked a repository and which release each is on (C3 FORK_RULES
 * source-unaware): the adoption only, never the fork or anything in it. For the repository's own
 * organisation; anyone else gets NOT_FOUND.
 */
export const listAdoptions = defineService<
  { repositoryId: string },
  RepositoryResource,
  Adoption[]
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: async (tx, input, actor) => {
    const resource = await loadRepository(tx, input.repositoryId);
    return resource && resource.orgId === actor.orgId ? resource : null;
  },
  act: async ({ tx, resource }) => {
    const a = schema.forkAdoptions;
    const rows = await tx
      .select()
      .from(a)
      .where(and(eq(a.sourceRepositoryId, resource.id), eq(a.orgId, resource.orgId)))
      .orderBy(a.updatedAt);
    return rows.map((row) => ({
      forkOrgId: row.forkOrgId,
      forkedReleaseId: row.forkedReleaseId,
      currentReleaseId: row.currentReleaseId,
      updatedAt: iso(row.updatedAt),
    }));
  },
});
