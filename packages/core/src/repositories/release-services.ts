/**
 * Releases: numbered, immutable versions with notes. Creating one is the moment of publication
 * (VISIBILITY_RULES publish-on-release): the version, its tree and its knowledge entries are marked
 * published, files its entries attach become readable where the release is, the provenance rows of
 * the version are published, and the authorship and provenance snapshot is stored on the release.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  PlaybookError,
  REPOSITORY_KIND_RULES,
  compareReleaseVersions,
  parseReleaseVersion,
  validationError,
  type Authorship,
  type Entry,
  type EntryProvenance,
  type Release,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { TypeRegistry } from '@playbook/ontology';
import { registryFor } from './registry.js';
import { listHistory, readRef, readVersion } from '@playbook/vcs';
import { defineService } from '../service/index.js';
import { indexRepository } from '../discovery/indexing.js';
import { authorshipOf, entryProvenanceOf, loadHistoryIndex } from './authorship.js';
import { fileIdsOf } from './entries.js';
import {
  assertActive,
  loadRepository,
  personOf,
  readReleaseRows,
  readRepositoryRow,
  type RepositoryResource,
} from './load.js';
import {
  toRelease,
  toReleaseSummary,
  type ReleaseRow,
  type ReleaseSummary,
  type RepositoryRow,
} from './model.js';
import { findRelease } from './versions.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const HASH = { type: 'string', pattern: '^[0-9a-f]{64}$' } as const;

function isUniqueViolation(error: unknown): boolean {
  for (let e: unknown = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause)
    if ((e as { code?: unknown }).code === '23505') return true;
  return false;
}

export interface PublishedVersion {
  /** Knowledge entries published with the version. Company-private entries never are. */
  publishedEntryIds: string[];
  fileIds: string[];
  authorship: Record<string, Authorship>;
  entryProvenance: Record<string, EntryProvenance>;
}

/**
 * Marks a version published (VISIBILITY_RULES publish-on-release; PRIVATE_CLASS_RULES
 * never-published) and builds its authorship and provenance snapshot. Published is never unset.
 */
export async function publishVersion(
  tx: Transaction,
  registry: TypeRegistry,
  row: RepositoryRow,
  commitId: string,
): Promise<PublishedVersion> {
  const version = await readVersion(tx, row.id, commitId);
  const entryHashes = Object.values(version.tree.entries);
  const o = schema.objects;
  const flags =
    entryHashes.length === 0
      ? []
      : await tx
          .select({ hash: o.hash, companyPrivate: o.companyPrivate })
          .from(o)
          .where(and(eq(o.repositoryId, row.id), inArray(o.hash, entryHashes)));
  const privateHashes = new Set(flags.filter((f) => f.companyPrivate).map((f) => f.hash));
  const knowledge = Object.entries(version.tree.entries)
    .filter(([, hash]) => !privateHashes.has(hash))
    .map(([entryId]) => entryId);

  const c = schema.commits;
  await tx
    .update(c)
    .set({ published: true })
    .where(and(eq(c.repositoryId, row.id), eq(c.id, commitId)));
  const hashes = [version.commit.tree, ...knowledge.map((id) => version.tree.entries[id]!)];
  await tx
    .update(o)
    .set({ published: true })
    .where(and(eq(o.repositoryId, row.id), inArray(o.hash, hashes), eq(o.companyPrivate, false)));

  const fileIds = [
    ...new Set(
      knowledge.flatMap((id) =>
        fileIdsOf(registry, version.entries[id] as Entry).map((f) => f.fileId),
      ),
    ),
  ];
  if (fileIds.length > 0) {
    const f = schema.files;
    // A file already published with another repository keeps it (the column is never cleared).
    await tx
      .update(f)
      .set({ publishedInRepositoryId: row.id })
      .where(
        and(inArray(f.id, fileIds), eq(f.orgId, row.orgId), isNull(f.publishedInRepositoryId)),
      );
  }

  const p = schema.provenance;
  await tx
    .update(p)
    .set({ published: true })
    .where(and(eq(p.repositoryId, row.id), eq(p.commitId, commitId)));

  const index = await loadHistoryIndex(tx, row.id, commitId);
  const allAuthorship = authorshipOf(index);
  const allProvenance = entryProvenanceOf(index, row.kind);
  const authorship: Record<string, Authorship> = {};
  const entryProvenance: Record<string, EntryProvenance> = {};
  for (const id of knowledge.sort()) {
    if (allAuthorship[id]) authorship[id] = allAuthorship[id];
    if (allProvenance[id]) entryProvenance[id] = allProvenance[id];
  }
  return { publishedEntryIds: knowledge, fileIds, authorship, entryProvenance };
}

// ------------------------------------------------------------ create

export interface CreateReleaseInput {
  repositoryId: string;
  /** MAJOR.MINOR or MAJOR.MINOR.PATCH, higher than every earlier release. */
  version: string;
  notes?: string;
  /** A version of the main version's history. Defaults to the main version. */
  versionId?: string;
}

/**
 * Publishes a release. RELEASE_VERSION_NOT_HIGHER unless its number is higher than every earlier
 * release; FORBIDDEN for a Company Brain, which has no releases.
 */
export const createRelease = defineService<CreateReleaseInput, RepositoryResource, Release>({
  action: 'release.create',
  input: {
    type: 'object',
    required: ['repositoryId', 'version'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      version: { type: 'string', maxLength: 32 },
      notes: { type: 'string', maxLength: 20000 },
      versionId: HASH,
    },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource, emit }) => {
    // Lock the repository so releases are numbered one at a time.
    const row = (await readRepositoryRow(tx, resource.id, { forUpdate: true }))!;
    assertActive(row);
    if (!REPOSITORY_KIND_RULES[row.kind].releases)
      throw new PlaybookError('FORBIDDEN', { message: 'A Company Brain has no releases.' });
    const parsed = parseReleaseVersion(input.version);
    if (!parsed)
      throw validationError([
        {
          field: '/version',
          code: 'invalid-format',
          message: 'Use a release number such as 1.0, 1.2 or 2.0.1.',
        },
      ]);
    const latest = (await readReleaseRows(tx, row.id))[0];
    if (latest && compareReleaseVersions(input.version, latest.version) <= 0)
      throw new PlaybookError('RELEASE_VERSION_NOT_HIGHER', {
        field: '/version',
        message: `The release number must be higher than the last release, ${latest.version}.`,
        details: { latestVersion: latest.version },
      });

    const main = await readRef(tx, row.id, 'main');
    const commitId = input.versionId ?? main.commitId;
    if (input.versionId && input.versionId !== main.commitId) {
      const { commits } = await listHistory(tx, row.id, { ref: 'main' }, { mode: 'full' });
      if (!commits.some((c) => c.id === input.versionId))
        throw validationError([
          {
            field: '/versionId',
            code: 'invalid-reference',
            message: 'Only a version of the main version can be released.',
          },
        ]);
    }

    const registry = await registryFor(tx);
    const published = await publishVersion(tx, registry, row, commitId);
    const [major, minor, patch] = parsed;
    let inserted: ReleaseRow | undefined;
    try {
      [inserted] = await tx
        .insert(schema.releases)
        .values({
          repositoryId: row.id,
          orgId: row.orgId,
          version: input.version,
          major,
          minor,
          patch,
          commitId,
          notes: input.notes ?? '',
          authorship: published.authorship,
          entryProvenance: published.entryProvenance,
          createdBy: personOf(actor),
        })
        .returning();
    } catch (error) {
      if (isUniqueViolation(error))
        throw new PlaybookError('RELEASE_VERSION_NOT_HIGHER', { field: '/version', cause: error });
      throw error;
    }
    // The library lists the repository at this release.
    await indexRepository(tx, row.id);
    // Delivered after commit, to every fork's maintainers and the repository's watchers.
    emit({
      name: 'release.published',
      subject: { kind: 'release', id: inserted!.id },
      payload: {
        repositoryId: row.id,
        repositoryName: row.name,
        version: inserted!.version,
        releaseId: inserted!.id,
      },
    });
    return toRelease(inserted!);
  },
  auditDetails: (out) => ({ releaseId: out.id, version: out.version, versionId: out.commitId }),
});

// ------------------------------------------------------------ read

export const listReleases = defineService<
  { repositoryId: string },
  RepositoryResource,
  ReleaseSummary[]
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, resource }) => (await readReleaseRows(tx, resource.id)).map(toReleaseSummary),
});

export interface ReleaseInput {
  repositoryId: string;
  /** The release id, or its number such as 1.2. */
  release: string;
}

interface ReleaseResource extends RepositoryResource {
  release: ReleaseRow;
}

async function loadRelease(tx: Transaction, input: ReleaseInput): Promise<ReleaseResource | null> {
  const repository = await loadRepository(tx, input.repositoryId);
  if (!repository) return null;
  const releases = await readReleaseRows(tx, repository.id);
  const release = parseReleaseVersion(input.release)
    ? findRelease(releases, input.release)
    : (releases.find((r) => r.id === input.release) ?? null);
  return release ? { ...repository, release } : null;
}

const RELEASE_INPUT = {
  type: 'object',
  required: ['repositoryId', 'release'],
  additionalProperties: false,
  properties: { repositoryId: UUID, release: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;

/** One release with its authorship and provenance snapshot. */
export const getRelease = defineService<ReleaseInput, ReleaseResource, Release>({
  action: 'repo.view',
  input: RELEASE_INPUT,
  load: (tx, input) => loadRelease(tx, input),
  act: async ({ resource }) => toRelease(resource.release),
});

export interface UpdateReleaseInput extends ReleaseInput {
  version?: string;
  notes?: string;
  versionId?: string;
}

/** Releases never change: always RELEASE_IMMUTABLE for anyone who could publish one. */
export const updateRelease = defineService<UpdateReleaseInput, ReleaseResource, never>({
  action: 'release.create',
  input: {
    type: 'object',
    required: ['repositoryId', 'release'],
    additionalProperties: false,
    properties: {
      ...RELEASE_INPUT.properties,
      version: { type: 'string' },
      notes: { type: 'string' },
      versionId: { type: 'string' },
    },
  },
  load: (tx, input) => loadRelease(tx, input),
  act: async () => {
    throw new PlaybookError('RELEASE_IMMUTABLE');
  },
});
