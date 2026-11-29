/**
 * Export and import (Exchange), and the publisher's switch "allow export and outside AI tools"
 * (Repository.allowExportAndAgents) that both export and the MCP server obey.
 *
 * - exportRepository (repo.export): a version the actor may read, as the exchange folder
 *   (format.ts). Outsiders get what they may read anyway: a release, with only the sources that
 *   are outside material.
 * - importRepository (draft.create): the folder into a new draft owned by the person, every
 *   entry checked against its type and the repository before anything is stored, every problem
 *   named by file and field. The draft then holds exactly the imported entries, as unsaved
 *   changes a person saves or discards.
 * - checkOutsideToolAccess (repo.export): whether an outside AI tool may work with a
 *   repository or the Company Brain. The MCP server asks before every tool that names one.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  DEFAULT_BASIS,
  PlaybookError,
  validationError,
  type Actor,
  type Entry,
  type EntryProvenance,
  type SourceRef,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import {
  createRef,
  entryTitle,
  hashEntry,
  hashTree,
  openRepository,
  putDraftChange,
  readRef,
  readVersion,
} from '@playbook/vcs';
import { provenanceIssues } from '../provenance/index.js';
import { entryProvenanceOf, loadHistoryIndex } from '../repositories/authorship.js';
import { checkEntries, type VersionState } from '../repositories/entries.js';
import {
  assertActive,
  isOutsider,
  loadRepository,
  personOf,
  type RepositoryResource,
} from '../repositories/load.js';
import {
  draftIdOf,
  draftRefName,
  type DraftDetails,
  type PendingChange,
  type RepositoryRow,
} from '../repositories/model.js';
import { registryFor } from '../repositories/registry.js';
import { resolveVersion } from '../repositories/versions.js';
import { defineService } from '../service/index.js';
import { readUpload, zipFolder } from './archive.js';
import {
  ENTRIES_FOLDER,
  EXPORT_FORMAT,
  FileIssues,
  MANIFEST_FILE,
  README_FILE,
  filePointer,
  parseEntryFile,
  parseManifest,
  slugify,
  writeEntryFile,
  writeManifest,
  writeReadme,
  type ExportManifest,
  type ExportedFile,
  type ParsedEntryFile,
} from './format.js';

const UUID = { type: 'string', format: 'uuid' } as const;

/** Refuses when the publisher has turned off export and outside AI tools (EXPORT_DISABLED). */
function assertExportAllowed(row: RepositoryRow): void {
  if (!row.allowExportAndAgents) throw new PlaybookError('EXPORT_DISABLED');
}

// ---------------------------------------------------------------- the switch

export interface OutsideToolAccessInput {
  /** The repository a tool names. */
  repositoryId?: string;
  /** Or the organisation whose Company Brain a tool reads. */
  brainOf?: string;
}

async function loadBrain(tx: Transaction, orgId: string): Promise<RepositoryResource | null> {
  const r = schema.repositories;
  const [row] = await tx
    .select({ id: r.id })
    .from(r)
    .where(and(eq(r.orgId, orgId), eq(r.kind, 'brain')))
    .limit(1);
  return row ? loadRepository(tx, row.id) : null;
}

/**
 * Whether an outside AI tool may work with this repository (or the organisation's Company
 * Brain): NOT_FOUND when the actor cannot see it, EXPORT_DISABLED when its publisher has turned
 * off export and outside AI tools. Returns the repository id when it may.
 */
export const checkOutsideToolAccess = defineService<
  OutsideToolAccessInput,
  RepositoryResource,
  { repositoryId: string; allowed: true }
>({
  action: 'repo.export',
  input: {
    type: 'object',
    additionalProperties: false,
    minProperties: 1,
    maxProperties: 1,
    properties: { repositoryId: UUID, brainOf: { type: 'string', minLength: 1, maxLength: 100 } },
  },
  load: (tx, input) =>
    input.repositoryId !== undefined
      ? loadRepository(tx, input.repositoryId)
      : loadBrain(tx, input.brainOf!),
  act: async ({ resource }) => {
    assertExportAllowed(resource.row);
    return { repositoryId: resource.id, allowed: true as const };
  },
  auditDetails: () => ({ channel: 'mcp' }),
});

// ---------------------------------------------------------------- export

export interface ExportRepositoryInput {
  repositoryId: string;
  /** main (default), a version id, a release number or draft:<id>, as reads take. */
  at?: string;
}

/** An exported version: the folder's name, what it holds, and its files. */
export interface RepositoryExport {
  /** The folder's name, and the archive's without .zip. */
  folder: string;
  /** The archive's file name. */
  fileName: string;
  manifest: ExportManifest;
  files: ExportedFile[];
}

/** The sources a reader takes away: all of them inside the organisation, outside material elsewhere. */
function exportedSources(sources: readonly SourceRef[], outsider: boolean): SourceRef[] {
  return outsider ? sources.filter((s) => s.kind === 'external') : [...sources];
}

function entryPath(typeId: string, title: string, entryId: string, taken: Set<string>): string {
  const base = `${ENTRIES_FOLDER}/${typeId}/${slugify(title)}`;
  let path = `${base}-${entryId.slice(0, 8)}.md`;
  if (taken.has(path)) path = `${base}-${entryId}.md`;
  taken.add(path);
  return path;
}

/**
 * Exports a version of a repository as the exchange folder (exportRepository): one Markdown file
 * per entry, hub.yaml and a README. EXPORT_DISABLED when the publisher has turned off export and
 * outside AI tools; versions the actor may not read are NOT_FOUND, as for every read.
 */
export const exportRepository = defineService<
  ExportRepositoryInput,
  RepositoryResource,
  RepositoryExport
>({
  action: 'repo.export',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID, at: { type: 'string', minLength: 1, maxLength: 200 } },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const row = resource.row;
    assertExportAllowed(row);
    const resolved = await resolveVersion(tx, actor, row, input.at);
    const version = await readVersion(tx, row.id, resolved.commitId);
    const registry = await registryFor(tx);
    const outsider = isOutsider(actor, row);
    const provenance: Record<string, EntryProvenance> = outsider
      ? (resolved.release?.entryProvenance ?? {})
      : entryProvenanceOf(await loadHistoryIndex(tx, row.id, resolved.commitId), row.kind);

    const taken = new Set<string>();
    const entries = Object.values(version.entries) as Entry[];
    const entryFiles: ExportedFile[] = entries
      .map((entry) => ({ entry, title: entryTitle(registry, entry) }))
      .sort(
        (a, b) =>
          a.entry.typeId.localeCompare(b.entry.typeId) ||
          a.title.localeCompare(b.title) ||
          a.entry.id.localeCompare(b.entry.id),
      )
      .map(({ entry, title }) => {
        const record = provenance[entry.id];
        const def = registry.getType({ id: entry.typeId, version: entry.typeVersion });
        return {
          path: entryPath(entry.typeId, title, entry.id, taken),
          text: writeEntryFile(entry, def, title, {
            ...(record ? { basis: record.basis, ai: record.ai } : {}),
            sources: exportedSources(record?.sources ?? [], outsider),
          }),
        };
      });

    const manifest: ExportManifest = {
      format: EXPORT_FORMAT,
      repository: {
        id: row.id,
        name: row.name,
        slug: row.slug,
        kind: row.kind,
        ...(row.summary ? { summary: row.summary } : {}),
      },
      version: version.commit.id,
      tree: version.commit.tree,
      ...(resolved.release ? { release: resolved.release.version } : {}),
      exportedAt: new Date().toISOString(),
      entries: entries.length,
    };
    const folder = `${row.slug}-${resolved.release ? resolved.release.version : version.commit.id.slice(0, 12)}`;
    return {
      folder,
      fileName: `${folder}.zip`,
      manifest,
      files: [
        { path: MANIFEST_FILE, text: writeManifest(manifest) },
        { path: README_FILE, text: writeReadme(manifest) },
        ...entryFiles,
      ],
    };
  },
  auditDetails: (out) => ({ versionId: out.manifest.version, entries: out.manifest.entries }),
});

/** An export as one ZIP file holding its folder. */
export function exportArchive(exported: RepositoryExport): Uint8Array {
  return zipFolder(exported.folder, exported.files);
}

// ---------------------------------------------------------------- import

export interface ImportRepositoryInput {
  repositoryId: string;
  /** The uploaded file: a ZIP of the exchange folder, or one Markdown entry file. */
  bytes: Uint8Array;
  /** The uploaded file's name. */
  fileName?: string;
  /** The new draft's title. */
  title?: string;
}

export interface ImportedRepository {
  /** The new draft, holding the imported entries as unsaved changes. */
  draft: DraftDetails;
  /** How many entries the files held. */
  entries: number;
  /** The identity (tree hash) the draft has once saved: the same as the export's for an unchanged folder. */
  treeId: string;
  /** When the folder has hub.yaml: whether its content is exactly what was exported. */
  sameAsExport?: boolean;
  /** The provenance each added or changed entry is written with. */
  provenance: EntryProvenance[];
}

function parseImportInput(raw: unknown): ImportRepositoryInput {
  const issues: ValidationIssue[] = [];
  const value = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  for (const key of Object.keys(value))
    if (!['repositoryId', 'bytes', 'fileName', 'title'].includes(key))
      issues.push({ field: `/${key}`, code: 'unknown-field', message: 'This is not expected.' });
  if (typeof value.repositoryId !== 'string' || !/^[0-9a-f-]{36}$/.test(value.repositoryId))
    issues.push({
      field: '/repositoryId',
      code: 'invalid-format',
      message: 'This is not a repository id.',
    });
  if (!(value.bytes instanceof Uint8Array))
    issues.push({
      field: '/file',
      code: 'required',
      message: 'This is required. Choose a file to import.',
    });
  if (value.fileName !== undefined && typeof value.fileName !== 'string')
    issues.push({
      field: '/fileName',
      code: 'wrong-type',
      message: 'This is the wrong kind of value.',
    });
  if (value.title !== undefined && (typeof value.title !== 'string' || value.title.length > 200))
    issues.push({
      field: '/title',
      code: 'too-long',
      message: 'A title has at most 200 characters.',
    });
  if (issues.length > 0) throw validationError(issues);
  return value as unknown as ImportRepositoryInput;
}

interface ImportPlan {
  manifest?: Partial<ExportManifest>;
  entries: ParsedEntryFile[];
}

/** Reads every file of the folder, collecting every problem by file and field. */
function readFolder(input: ImportRepositoryInput): ImportPlan {
  const files = readUpload(input.bytes, input.fileName);
  const issues = new FileIssues();
  const plan: ImportPlan = { entries: [] };
  for (const file of files) {
    if (file.path === MANIFEST_FILE) {
      if (file.text !== null) {
        const manifest = parseManifest(file.text, issues);
        if (manifest) plan.manifest = manifest;
      }
      continue;
    }
    if (file.path === README_FILE) continue;
    if (file.text === null || !/\.md$/i.test(file.path)) {
      issues.add(file.path, '', 'invalid', 'Only Markdown (.md) entry files can be imported.');
      continue;
    }
    const parsed = parseEntryFile(file.path, file.text, issues);
    if (parsed) plan.entries.push(parsed);
  }
  if (plan.entries.length === 0 && issues.items.length === 0)
    throw validationError([
      { field: '/file', code: 'required', message: 'This file holds no entries to import.' },
    ]);
  if (issues.items.length > 0) throw validationError(issues.items);
  return plan;
}

/** Puts the file into every issue of a check that knows only entry ids, field paths and messages. */
function inFiles(error: unknown, pathOfEntry: Map<string, string>): unknown {
  if (!(error instanceof PlaybookError)) return error;
  const fileOf = (field: string | undefined) => {
    for (const path of pathOfEntry.values()) if (field?.startsWith(filePointer(path))) return path;
    return undefined;
  };
  const named = (field: string | undefined, message: string) => {
    const file = fileOf(field);
    return file && !message.startsWith(`${file}:`) ? `${file}: ${message}` : message;
  };
  const issues = error.details?.issues?.map((i: ValidationIssue) => ({
    ...i,
    message: named(i.field, i.message),
  }));
  return new PlaybookError(error.code, {
    message: issues ? error.message : named(error.field, error.message),
    ...(error.field !== undefined ? { field: error.field } : {}),
    ...(error.details !== undefined
      ? { details: { ...error.details, ...(issues ? { issues } : {}) } }
      : {}),
    cause: error.cause,
  });
}

/** The provenance an imported entry is written with: what its file says, the importer standing behind it. */
function importProvenance(
  actor: Actor,
  row: RepositoryRow,
  entry: ParsedEntryFile,
  entryId: string,
): EntryProvenance {
  const sources: SourceRef[] = [...(entry.provenance.sources ?? [])];
  // As when a person types into the Company Brain: the person importing is its source.
  if (row.kind === 'brain' && sources.length === 0 && actor.kind === 'user')
    sources.push({ kind: 'person', userId: actor.id, statedAt: new Date().toISOString() });
  const ai = entry.provenance.ai ?? 'none';
  return {
    entryId,
    basis: entry.provenance.basis ?? DEFAULT_BASIS[row.kind],
    sources,
    ai,
    // AI-proposed content was accepted by someone before it was exported; the importer now
    // brings it in, and a person still reviews the draft before it reaches anyone.
    ...(ai !== 'none' ? { acceptedBy: personOf(actor) } : {}),
  };
}

/** Provenance problems for one file, at the file's own header fields. */
function provenanceProblems(
  row: RepositoryRow,
  record: EntryProvenance,
  path: string,
): ValidationIssue[] {
  const at = filePointer(path);
  return provenanceIssues(row.kind, [record], { path: '/p' }).map((issue) => {
    const field = issue.field.replace(/^\/p\/0/, '').replace(/^\/acceptedBy/, '/ai');
    return {
      ...issue,
      field: `${at}${field.replace(/^\/entryId$/, '/id')}`,
      message: `${path}: ${issue.message}`,
    };
  });
}

/**
 * Imports the exchange folder into a new draft (importRepository). The draft starts from the main
 * version and is changed to hold exactly the imported entries: each one added or changed, anything
 * the files leave out removed. Every entry is checked first (its header, its type and data, the
 * repository's rules, its provenance), and any problem rejects the whole import with
 * VALIDATION_FAILED naming each file and field; nothing is stored. A person then saves the draft.
 */
export const importRepository = defineService<
  ImportRepositoryInput,
  RepositoryResource,
  ImportedRepository
>({
  action: 'draft.create',
  input: parseImportInput,
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const row = resource.row;
    assertActive(row);
    const plan = readFolder(input);
    const registry = await registryFor(tx);
    const issues = new FileIssues();

    // Entry ids and type versions, and the state the draft is to hold.
    const state: VersionState = new Map();
    const pathOfEntry = new Map<string, string>();
    const fileOfEntry = new Map<string, ParsedEntryFile>();
    for (const parsed of plan.entries) {
      const entryId = parsed.id ?? randomUUID();
      if (pathOfEntry.has(entryId)) {
        issues.add(
          parsed.path,
          '/id',
          'not-unique',
          `This entry id is also used by ${pathOfEntry.get(entryId)}.`,
        );
        continue;
      }
      const typeVersion = parsed.typeVersion ?? registry.latestType(parsed.type)?.version;
      if (
        typeVersion === undefined ||
        !registry.getType({ id: parsed.type, version: typeVersion })
      ) {
        issues.add(
          parsed.path,
          '/type',
          'invalid',
          `This kind of entry is not recognised (${parsed.type}${parsed.typeVersion ? `, version ${parsed.typeVersion}` : ''}).`,
        );
        continue;
      }
      pathOfEntry.set(entryId, parsed.path);
      fileOfEntry.set(entryId, parsed);
      state.set(entryId, { id: entryId, typeId: parsed.type, typeVersion, data: parsed.data });
    }
    if (issues.items.length > 0) throw validationError(issues.items);

    const records = new Map<string, EntryProvenance>();
    const problems: ValidationIssue[] = [];
    for (const [entryId, parsed] of fileOfEntry) {
      const record = importProvenance(actor, row, parsed, entryId);
      records.set(entryId, record);
      problems.push(...provenanceProblems(row, record, parsed.path));
    }

    const pointerOf = (entryId: string) => filePointer(pathOfEntry.get(entryId) ?? entryId);
    try {
      await checkEntries(tx, actor, registry, row, state, [...state.keys()], {
        pathOf: (entryId, path, part) =>
          `${pointerOf(entryId)}${part === 'data' ? `/data${path}` : path.replace(/^\/typeId/, '/type')}`,
        provenanceOf: (entryId) => records.get(entryId),
        provenancePathOf: (entryId) => pointerOf(entryId),
      });
    } catch (error) {
      if (
        error instanceof PlaybookError &&
        error.code === 'VALIDATION_FAILED' &&
        problems.length > 0
      )
        throw inFiles(
          validationError([...(error.details?.issues ?? []), ...problems]),
          pathOfEntry,
        );
      throw inFiles(error, pathOfEntry);
    }
    if (problems.length > 0) throw validationError(problems);

    // A new draft from the main version, changed to hold exactly the imported entries.
    const scope = await openRepository(tx, row.id);
    const main = await readRef(tx, row.id, 'main');
    const base = await readVersion(tx, row.id, main.commitId);
    const person = personOf(actor);
    const ref = await createRef(tx, scope, {
      name: draftRefName(randomUUID()),
      commitId: main.commitId,
      ownerUserId: person,
      title: input.title ?? `Imported from ${input.fileName ?? 'files'}`.slice(0, 200),
    });
    const pendingChanges: PendingChange[] = [];
    const written: EntryProvenance[] = [];
    const tree: Record<string, string> = {};
    for (const [entryId, entry] of state) {
      const hash = hashEntry(entry);
      tree[entryId] = hash;
      const before = base.entries[entryId];
      if (before && hashEntry(before) === hash) continue;
      const provenance = records.get(entryId)!;
      await putDraftChange(tx, scope, {
        refName: ref.name,
        entryId,
        entry,
        provenance,
        updatedBy: person,
      });
      written.push(provenance);
      pendingChanges.push({
        entryId,
        change: before ? 'changed' : 'added',
        title: entryTitle(registry, entry),
      });
    }
    for (const [entryId, before] of Object.entries(base.entries)) {
      if (state.has(entryId)) continue;
      await putDraftChange(tx, scope, {
        refName: ref.name,
        entryId,
        entry: null,
        updatedBy: person,
      });
      pendingChanges.push({ entryId, change: 'removed', title: entryTitle(registry, before) });
    }

    const treeId = hashTree({ entries: tree });
    return {
      draft: {
        id: draftIdOf(ref.name),
        refName: ref.name,
        title: ref.title ?? '',
        ownerUserId: ref.ownerUserId ?? person,
        baseVersionId: main.commitId,
        headVersionId: main.commitId,
        pendingChanges,
        updatedAt: new Date(ref.updatedAt).toISOString(),
      },
      entries: state.size,
      treeId,
      ...(typeof plan.manifest?.tree === 'string'
        ? { sameAsExport: plan.manifest.tree === treeId }
        : {}),
      provenance: written,
    };
  },
  provenance: (out, { resource }) => ({
    repositoryKind: resource.row.kind,
    changedEntryIds: out.provenance.map((p) => p.entryId),
    records: out.provenance,
  }),
  auditDetails: (out) => ({
    draftId: out.draft.id,
    entries: out.entries,
    changes: out.draft.pendingChanges.length,
  }),
});
