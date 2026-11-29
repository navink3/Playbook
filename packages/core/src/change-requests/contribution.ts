/**
 * The contribution builder (CONTRIBUTION_RULES, contributions-strip-company-sources). A
 * contribution back to the source is built fresh, on top of the release the fork last took:
 *
 * 1. only the knowledge entries the company selects, as they stand on the fork's main version;
 *    company-private entries (data links, private notes, parameter values, automations) are
 *    dropped and listed;
 * 2. inside those entries, links to company-private entries, the company's own files and any
 *    company data source are removed and listed;
 * 3. provenance sources pointing at company material are replaced by one "Contributed by
 *    <organisation>" source; AI call ids are dropped, and the person sending accepts any AI
 *    suggestion;
 * 4. text is scanned for ids of the company's files, datasets, connections, Company Brain and
 *    private entries, and for the company's name; every hit blocks sending until edited;
 * 5. the result is validated against its types, as the source will hold it.
 *
 * The fork's history, version messages and colleagues' names are never read into the payload.
 * The preview shows exactly the entries, fields and provenance that would be sent.
 */
import { and, eq, inArray } from 'drizzle-orm';
import {
  COMPANY_SOURCE_KINDS,
  DEFAULT_BASIS,
  PlaybookError,
  validationError,
  type Actor,
  type CommitBody,
  type Entry,
  type EntryChange,
  type EntryProvenance,
  type FieldDefinition,
  type SourceRef,
  type TreeObject,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { isAllowedIn, validateEntry, type TypeRegistry } from '@playbook/ontology';
import {
  compareTrees,
  describeChanges,
  entryTitle,
  hashCommit,
  hashEntry,
  hashTree,
  readVersion,
  type Version,
} from '@playbook/vcs';
import {
  entryProvenanceOf,
  isCompanyPrivateEntry,
  loadHistoryIndex,
} from '../repositories/index.js';
import { CONTRIBUTED_BY, refHead, type RepositoryRow } from './load.js';

/** Something taken out of the contribution, and why. */
export interface ContributionRemoval {
  entryId: string;
  /** Where inside the entry's data, when only part of it was removed. */
  fieldPath?: string;
  kind:
    | 'company-private-entry'
    | 'company-private-reference'
    | 'company-file'
    | 'company-data'
    | 'company-source';
  reason: string;
}

/** Something that blocks sending until it is edited. */
export interface ContributionBlock {
  /** The entry, or '' for the request's title and description. */
  entryId: string;
  /** Where inside the entry's data (or /title, /description). */
  fieldPath: string;
  kind:
    | 'company-name'
    | 'company-file'
    | 'dataset'
    | 'connection'
    | 'company-brain'
    | 'company-private-entry'
    | 'invalid';
  reason: string;
}

/** One entry as it would be sent: null for an entry the contribution removes. */
export interface ContributionEntry {
  entryId: string;
  change: EntryChange['change'];
  title: string;
  entry: Entry | null;
  provenance: EntryProvenance | null;
}

/** Exactly what a contribution would send, before anything is sent. */
export interface ContributionPreview {
  forkRepositoryId: string;
  sourceRepositoryId: string;
  /** The release the contribution is built on: the one the fork last took. */
  baseRelease: { id: string; version: string; commitId: string };
  /** The changes relative to that release, field by field (EntryChange). */
  entries: EntryChange[];
  /** The entries, and their provenance, exactly as they would be sent. */
  payload: ContributionEntry[];
  summary: string[];
  removed: ContributionRemoval[];
  blocked: ContributionBlock[];
  /** True when nothing blocks sending and there is something to send. */
  canSend: boolean;
  /** The identity of the content that would be sent; pass it back to send exactly this. */
  contentId: string;
}

/** A built contribution: its preview and the objects and version it would store. */
export interface BuiltContribution {
  preview: ContributionPreview;
  tree: TreeObject;
  treeHash: string;
  /** Entry objects the source does not hold yet, by identity. */
  newEntries: Map<string, Entry>;
  provenance: EntryProvenance[];
  /** The contributing organisation's name, as its sources are labelled. */
  organisationName: string;
  /** Whether any entry sent was suggested by AI. */
  aiInvolved: boolean;
}

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function segment(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

// ---------------------------------------------------------------- cleaning entry data

interface CleanContext {
  entryId: string;
  privateIds: ReadonlySet<string>;
  companyFiles: ReadonlySet<string>;
  removed: ContributionRemoval[];
}

function cleanValue(
  field: FieldDefinition,
  value: unknown,
  pointer: string,
  ctx: CleanContext,
): { keep: boolean; value: unknown } {
  const drop = (kind: ContributionRemoval['kind'], reason: string) => {
    ctx.removed.push({ entryId: ctx.entryId, fieldPath: pointer, kind, reason });
    return { keep: false, value };
  };
  switch (field.kind) {
    case 'group':
      return isRecord(value)
        ? { keep: true, value: cleanFields(field.fields, value, pointer, ctx) }
        : { keep: true, value };
    case 'reference': {
      const target = isRecord(value) ? value.entryId : undefined;
      if (typeof target === 'string' && ctx.privateIds.has(target))
        return drop(
          'company-private-reference',
          'A link to one of your company entries was removed. It stays in your copy.',
        );
      return { keep: true, value };
    }
    case 'file': {
      const fileId = isRecord(value) ? value.fileId : undefined;
      if (typeof fileId === 'string' && ctx.companyFiles.has(fileId))
        return drop(
          'company-file',
          'One of your company files was removed. It stays attached in your copy.',
        );
      return { keep: true, value };
    }
    case 'dataSource':
      return drop('company-data', 'A link to your company data was removed.');
    default:
      return { keep: true, value };
  }
}

function cleanFields(
  fields: readonly FieldDefinition[],
  data: Record<string, unknown>,
  pointer: string,
  ctx: CleanContext,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  for (const field of fields) {
    const raw = data[field.key];
    if (raw === undefined) continue;
    const path = `${pointer}/${segment(field.key)}`;
    if (field.many && Array.isArray(raw)) {
      const kept = raw
        .map((item, i) => cleanValue(field, item, `${path}/${i}`, ctx))
        .filter((r) => r.keep)
        .map((r) => r.value);
      if (kept.length === 0 && raw.length > 0) delete out[field.key];
      else out[field.key] = kept;
    } else {
      const result = cleanValue(field, raw, path, ctx);
      if (result.keep) out[field.key] = result.value;
      else delete out[field.key];
    }
  }
  return out;
}

/** Every file id an entry's file fields hold, through lists and groups. */
function fileIdsIn(fields: readonly FieldDefinition[], data: unknown, out: Set<string>): void {
  if (!isRecord(data)) return;
  for (const field of fields) {
    const raw = data[field.key];
    if (raw === undefined) continue;
    const items = field.many && Array.isArray(raw) ? raw : [raw];
    for (const item of items) {
      if (field.kind === 'group') fileIdsIn(field.fields, item, out);
      else if (field.kind === 'file' && isRecord(item) && typeof item.fileId === 'string')
        out.add(item.fileId);
    }
  }
}

/** Every piece of text in a value, with its JSON Pointer. */
function textsIn(value: unknown, pointer: string, out: { pointer: string; text: string }[]): void {
  if (typeof value === 'string') out.push({ pointer, text: value });
  else if (Array.isArray(value)) value.forEach((v, i) => textsIn(v, `${pointer}/${i}`, out));
  else if (isRecord(value))
    for (const [key, v] of Object.entries(value)) textsIn(v, `${pointer}/${segment(key)}`, out);
}

// ---------------------------------------------------------------- scanning

interface Scanner {
  scan(entryId: string, texts: { pointer: string; text: string }[]): ContributionBlock[];
}

async function idsOwned(
  tx: Transaction,
  table: typeof schema.files | typeof schema.datasets | typeof schema.connections,
  orgId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(eq(table.orgId, orgId), inArray(table.id, ids)));
  return new Set(rows.map((r) => r.id));
}

/** Entry ids in the main version of the organisation's Company Brain. */
async function brainEntryIds(tx: Transaction, orgId: string): Promise<Set<string>> {
  const r = schema.repositories;
  const [brain] = await tx
    .select({ id: r.id })
    .from(r)
    .where(and(eq(r.orgId, orgId), eq(r.kind, 'brain')))
    .limit(1);
  if (!brain) return new Set();
  const head = await refHead(tx, brain.id, 'main');
  if (!head) return new Set();
  const version = await readVersion(tx, brain.id, head);
  return new Set(Object.keys(version.tree.entries));
}

/**
 * Builds a scanner for text that is about to leave the organisation: it reports the company's
 * name, and ids of its files, datasets, connections, Company Brain entries and private entries.
 */
async function createScanner(
  tx: Transaction,
  orgId: string,
  companyName: string,
  privateIds: ReadonlySet<string>,
  allTexts: string[],
): Promise<Scanner> {
  const tokens = new Set<string>();
  for (const text of allTexts)
    for (const match of text.matchAll(UUID_PATTERN)) tokens.add(match[0].toLowerCase());
  const list = [...tokens];
  const files = await idsOwned(tx, schema.files, orgId, list);
  const datasets = await idsOwned(tx, schema.datasets, orgId, list);
  const connections = await idsOwned(tx, schema.connections, orgId, list);
  const brain = await brainEntryIds(tx, orgId);
  // Entry ids that are not uuids are matched as text, when long enough to be meaningful.
  const otherIds: { id: string; kind: ContributionBlock['kind'] }[] = [];
  for (const id of brain) if (id.length >= 8) otherIds.push({ id, kind: 'company-brain' });
  for (const id of privateIds)
    if (id.length >= 8) otherIds.push({ id, kind: 'company-private-entry' });
  const name = companyName.trim().toLowerCase();

  const reasons: Record<Exclude<ContributionBlock['kind'], 'invalid'>, string> = {
    'company-name': `This mentions your organisation's name (${companyName.trim()}). Remove it before sending.`,
    'company-file': 'This mentions one of your company files. Remove it before sending.',
    dataset: 'This mentions one of your datasets. Remove it before sending.',
    connection: 'This mentions one of your connected apps. Remove it before sending.',
    'company-brain': 'This mentions an entry in your Company Brain. Remove it before sending.',
    'company-private-entry':
      'This mentions one of your private company entries. Remove it before sending.',
  };

  return {
    scan(entryId, texts) {
      const out: ContributionBlock[] = [];
      for (const { pointer, text } of texts) {
        const kinds = new Set<Exclude<ContributionBlock['kind'], 'invalid'>>();
        const lower = text.toLowerCase();
        if (name.length >= 2 && lower.includes(name)) kinds.add('company-name');
        for (const match of text.matchAll(UUID_PATTERN)) {
          const token = match[0].toLowerCase();
          if (files.has(token)) kinds.add('company-file');
          if (datasets.has(token)) kinds.add('dataset');
          if (connections.has(token)) kinds.add('connection');
          if (brain.has(token)) kinds.add('company-brain');
          if (privateIds.has(token)) kinds.add('company-private-entry');
        }
        for (const { id, kind } of otherIds)
          if (kind !== 'invalid' && lower.includes(id.toLowerCase())) kinds.add(kind);
        for (const kind of kinds)
          out.push({ entryId, fieldPath: pointer, kind, reason: reasons[kind] });
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------- provenance

/** Contributions-strip-company-sources, and no ids of the company's AI calls or people. */
function stripProvenance(
  record: EntryProvenance,
  contributedBy: SourceRef,
  ownRepositories: ReadonlySet<string>,
  sender: string,
): { record: EntryProvenance; replaced: boolean } {
  const sources: SourceRef[] = [];
  let replaced = false;
  for (const source of record.sources) {
    const company =
      COMPANY_SOURCE_KINDS.includes(source.kind) ||
      (source.kind === 'entry' && ownRepositories.has(source.repositoryId));
    if (company) replaced = true;
    else sources.push(source);
  }
  if (replaced || (record.ai !== 'none' && sources.length === 0)) sources.push(contributedBy);
  return {
    record: {
      entryId: record.entryId,
      basis: record.basis,
      sources,
      ai: record.ai,
      ...(record.ai !== 'none' ? { acceptedBy: sender } : {}),
    },
    replaced,
  };
}

// ---------------------------------------------------------------- building

/** The person sending: the user, or the person an agent acts for. */
function senderOf(actor: Actor): string {
  return actor.kind === 'agent' && actor.onBehalfOf ? actor.onBehalfOf : actor.id;
}

/** The release a fork last took from its source: its adoption row, else the one it was forked from. */
async function baseReleaseOf(tx: Transaction, fork: RepositoryRow): Promise<string | null> {
  const a = schema.forkAdoptions;
  const [adoption] = await tx
    .select({ releaseId: a.currentReleaseId })
    .from(a)
    .where(eq(a.forkRepositoryId, fork.id))
    .limit(1);
  return adoption?.releaseId ?? fork.forkOfReleaseId ?? null;
}

export interface BuildInput {
  /** The entries to send. Left out, every changed knowledge entry is sent. */
  entryIds?: readonly string[];
  /** The request's title and description, scanned as well. */
  title?: string;
  description?: string;
}

/**
 * Builds a contribution from the fork's main version, as the actor, in the actor's transaction.
 * Reads only the fork (the actor's own organisation) and the source's release, which the actor
 * can read as a reader. Nothing is written.
 */
export async function buildContribution(
  tx: Transaction,
  actor: Actor,
  registry: TypeRegistry,
  fork: RepositoryRow,
  source: RepositoryRow,
  input: BuildInput,
): Promise<BuiltContribution> {
  const releaseId = await baseReleaseOf(tx, fork);
  const rel = schema.releases;
  const [release] = releaseId
    ? await tx
        .select()
        .from(rel)
        .where(and(eq(rel.id, releaseId), eq(rel.repositoryId, source.id)))
        .limit(1)
    : [];
  if (!release) throw new PlaybookError('SOURCE_ACCESS_REVOKED');
  const base: Version = await readVersion(tx, source.id, release.commitId);
  const forkHead = await refHead(tx, fork.id, 'main');
  if (!forkHead) throw new PlaybookError('NOT_FOUND');
  const forkVersion = await readVersion(tx, fork.id, forkHead);

  const baseEntries = base.tree.entries;
  const forkEntries = forkVersion.tree.entries;
  const changed = [...new Set([...Object.keys(baseEntries), ...Object.keys(forkEntries)])]
    .filter((id) => baseEntries[id] !== forkEntries[id])
    .sort();
  const changedSet = new Set(changed);

  // The selection: every entry must be one the fork changed since the release.
  const issues: ValidationIssue[] = [];
  const selected = input.entryIds ? [...new Set(input.entryIds)] : changed;
  input.entryIds?.forEach((id, i) => {
    if (!changedSet.has(id))
      issues.push({
        field: `/entryIds/${i}`,
        code: 'invalid-reference',
        message:
          'This entry has no changes since the version you took, so there is nothing to send.',
      });
  });
  if (issues.length > 0) throw validationError(issues);

  const privateIds = new Set(
    Object.entries(forkVersion.entries)
      .filter(([, entry]) => isCompanyPrivateEntry(registry, entry))
      .map(([id]) => id),
  );
  const removed: ContributionRemoval[] = [];

  // Company files attached to the selected entries.
  const attached = new Set<string>();
  for (const id of selected) {
    const entry = forkVersion.entries[id];
    const def = entry ? registry.getType({ id: entry.typeId, version: entry.typeVersion }) : null;
    if (entry && def) fileIdsIn(def.fields, entry.data, attached);
  }
  const companyFiles = await idsOwned(tx, schema.files, actor.orgId, [...attached]);

  // The contribution tree: the release, with the selected changes applied after cleaning.
  const tree: Record<string, string> = { ...baseEntries };
  const contents = new Map<string, Entry>();
  for (const [id, entry] of Object.entries(base.entries)) contents.set(baseEntries[id]!, entry);
  const sentIds: string[] = [];
  for (const id of selected) {
    const entry = forkVersion.entries[id];
    if (!entry) {
      delete tree[id];
      sentIds.push(id);
      continue;
    }
    if (privateIds.has(id)) {
      removed.push({
        entryId: id,
        kind: 'company-private-entry',
        reason: `"${entryTitle(registry, entry)}" holds company information, so it is never sent. It stays in your copy.`,
      });
      continue;
    }
    const def = registry.getType({ id: entry.typeId, version: entry.typeVersion })!;
    const data = cleanFields(def.fields, entry.data, '', {
      entryId: id,
      privateIds,
      companyFiles,
      removed,
    });
    const cleaned: Entry = { id, typeId: entry.typeId, typeVersion: entry.typeVersion, data };
    const hash = hashEntry(cleaned);
    if (hash === baseEntries[id]) continue;
    tree[id] = hash;
    contents.set(hash, cleaned);
    sentIds.push(id);
  }
  const treeObject: TreeObject = { entries: Object.fromEntries(Object.entries(tree).sort()) };
  const entryOf = (id: string): Entry | undefined => {
    const hash = treeObject.entries[id];
    return hash ? contents.get(hash) : undefined;
  };

  // Validation, as the source will hold it: types, references within the result, the kinds of
  // entry the source allows, and one entry of a singleton type.
  const blocked: ContributionBlock[] = [];
  const invalid = (entryId: string, fieldPath: string, reason: string) =>
    blocked.push({ entryId, fieldPath, kind: 'invalid', reason });
  for (const id of Object.keys(treeObject.entries)) {
    const entry = entryOf(id)!;
    const found = await validateEntry(
      registry,
      { id: entry.typeId, version: entry.typeVersion },
      entry.data,
      {
        resolveEntry: (target) => {
          const t = entryOf(target);
          return t ? { typeId: t.typeId, typeVersion: t.typeVersion } : null;
        },
      },
    );
    for (const issue of found) invalid(id, issue.field, issue.message);
  }
  for (const id of sentIds) {
    const entry = entryOf(id);
    if (!entry) continue;
    const def = registry.getType({ id: entry.typeId, version: entry.typeVersion })!;
    if (!isAllowedIn(registry, { id: entry.typeId, version: entry.typeVersion }, source.kind))
      invalid(id, '/typeId', `${def.label} entries cannot be used in this repository.`);
    if (
      def.singleton &&
      Object.keys(treeObject.entries).some(
        (other) => other !== id && entryOf(other)?.typeId === entry.typeId,
      )
    )
      invalid(id, '/typeId', `The original can only have one ${def.label.toLowerCase()}.`);
  }

  // The scan, over everything that leaves the organisation as text.
  const companyName = await organisationNameOf(tx, actor.orgId);
  const texts = new Map<string, { pointer: string; text: string }[]>();
  for (const id of sentIds) {
    const entry = entryOf(id);
    if (!entry) continue;
    const found: { pointer: string; text: string }[] = [];
    textsIn(entry.data, '', found);
    texts.set(id, found);
  }
  const requestTexts = [
    ...(input.title ? [{ pointer: '/title', text: input.title }] : []),
    ...(input.description ? [{ pointer: '/description', text: input.description }] : []),
  ];
  const scanner = await createScanner(tx, actor.orgId, companyName, privateIds, [
    ...[...texts.values()].flat().map((t) => t.text),
    ...requestTexts.map((t) => t.text),
  ]);
  for (const [id, found] of texts) blocked.push(...scanner.scan(id, found));
  blocked.push(...scanner.scan('', requestTexts));

  // Provenance, stripped of company sources.
  const index = await loadHistoryIndex(tx, fork.id, forkHead);
  const records = entryProvenanceOf(index, 'knowledge');
  const sourceRepositoryIds = new Set<string>();
  for (const id of sentIds)
    for (const s of records[id]?.sources ?? [])
      if (s.kind === 'entry') sourceRepositoryIds.add(s.repositoryId);
  const r = schema.repositories;
  const ownRepositories = new Set(
    sourceRepositoryIds.size === 0
      ? []
      : (
          await tx
            .select({ id: r.id })
            .from(r)
            .where(and(eq(r.orgId, actor.orgId), inArray(r.id, [...sourceRepositoryIds])))
        ).map((x) => x.id),
  );
  const contributedBy: SourceRef = {
    kind: 'external',
    title: `${CONTRIBUTED_BY}${companyName}`,
  };
  const provenance: EntryProvenance[] = [];
  const payload: ContributionEntry[] = [];
  const titleOf = (e: Entry) => entryTitle(registry, e);
  for (const id of sentIds) {
    const entry = entryOf(id);
    if (!entry) {
      const before = base.entries[id]!;
      payload.push({
        entryId: id,
        change: 'removed',
        title: titleOf(before),
        entry: null,
        provenance: null,
      });
      continue;
    }
    const original = records[id] ?? {
      entryId: id,
      basis: DEFAULT_BASIS.knowledge,
      sources: [],
      ai: 'none' as const,
    };
    const { record, replaced } = stripProvenance(
      original,
      contributedBy,
      ownRepositories,
      senderOf(actor),
    );
    if (replaced)
      removed.push({
        entryId: id,
        kind: 'company-source',
        reason: `Sources in your company are shown as "${contributedBy.title}".`,
      });
    provenance.push(record);
    payload.push({
      entryId: id,
      change: baseEntries[id] ? 'changed' : 'added',
      title: titleOf(entry),
      entry,
      provenance: record,
    });
  }

  const entries = compareTrees(base.tree, treeObject, contents, { titleOf });
  const treeHash = hashTree(treeObject);
  const newEntries = new Map<string, Entry>();
  for (const id of sentIds) {
    const hash = treeObject.entries[id];
    if (hash) newEntries.set(hash, contents.get(hash)!);
  }
  return {
    preview: {
      forkRepositoryId: fork.id,
      sourceRepositoryId: source.id,
      baseRelease: { id: release.id, version: release.version, commitId: release.commitId },
      entries,
      payload,
      summary: describeChanges(entries, registry),
      removed,
      blocked,
      canSend: blocked.length === 0 && entries.length > 0,
      contentId: treeHash,
    },
    tree: treeObject,
    treeHash,
    newEntries,
    provenance,
    organisationName: companyName,
    aiInvolved: provenance.some((p) => p.ai !== 'none'),
  };
}

async function organisationNameOf(tx: Transaction, orgId: string): Promise<string> {
  const o = schema.organization;
  const [organisation] = await tx.select({ name: o.name }).from(o).where(eq(o.id, orgId)).limit(1);
  return organisation?.name ?? '';
}

/**
 * Scans a contribution's title and description, when the contributor edits them, for the same
 * company information as the contribution itself. CONTRIBUTION_CONTAINS_PRIVATE on any hit.
 */
export async function assertTextSendable(
  tx: Transaction,
  actor: Actor,
  texts: { pointer: string; text: string }[],
): Promise<void> {
  if (texts.length === 0) return;
  const name = await organisationNameOf(tx, actor.orgId);
  const scanner = await createScanner(
    tx,
    actor.orgId,
    name,
    new Set(),
    texts.map((t) => t.text),
  );
  const hits = scanner.scan('', texts);
  if (hits.length > 0)
    throw new PlaybookError('CONTRIBUTION_CONTAINS_PRIVATE', {
      details: {
        issues: hits.map((h) => ({
          field: h.fieldPath,
          code: 'invalid' as const,
          message: h.reason,
        })),
      },
    });
}

/**
 * Refuses to send a contribution that is blocked: CONTRIBUTION_CONTAINS_PRIVATE when it mentions
 * company information, VALIDATION_FAILED when it would not be valid in the source, or when there
 * is nothing to send. Every problem is listed as an issue with its path.
 */
export function assertSendable(built: BuiltContribution): void {
  const { blocked, entries } = built.preview;
  const issues = (list: ContributionBlock[]): ValidationIssue[] =>
    list.map((b) => ({
      field: b.entryId ? `/entries/${segment(b.entryId)}/data${b.fieldPath}` : b.fieldPath,
      code: 'invalid',
      message: b.reason,
    }));
  const company = blocked.filter((b) => b.kind !== 'invalid');
  if (company.length > 0)
    throw new PlaybookError('CONTRIBUTION_CONTAINS_PRIVATE', {
      details: { issues: issues(company) },
    });
  if (blocked.length > 0) throw validationError(issues(blocked));
  if (entries.length === 0)
    throw validationError([
      {
        field: '/entryIds',
        code: 'required',
        message: 'There is nothing left to send. Choose entries with changes of your own.',
      },
    ]);
}

/**
 * Writes a built contribution into the source repository: its new entry objects, its tree and a
 * contribution version on top of the release. Runs under contribution.deliver, whose row-level
 * security allows inserting unpublished, knowledge-only objects and versions in the source but
 * not reading them back, so rows are written directly (with the identities @playbook/vcs computes)
 * rather than through the object store, which reads what it writes.
 */
export async function storeContribution(
  tx: Transaction,
  actor: Actor,
  source: RepositoryRow,
  built: BuiltContribution,
  related: { changeRequestId: string; message: string },
): Promise<string> {
  const scope = { repositoryId: source.id, orgId: source.orgId };
  for (const [hash, entry] of built.newEntries)
    await tx
      .insert(schema.objects)
      .values({ ...scope, hash, kind: 'entry', body: entry, companyPrivate: false })
      .onConflictDoNothing();
  await tx
    .insert(schema.objects)
    .values({
      ...scope,
      hash: built.treeHash,
      kind: 'tree',
      body: built.tree,
      companyPrivate: false,
    })
    .onConflictDoNothing();
  const body: CommitBody = {
    tree: built.treeHash,
    parents: [built.preview.baseRelease.commitId],
    author: {
      kind: actor.kind,
      id: actor.id,
      orgId: actor.orgId,
      ...(actor.onBehalfOf !== undefined ? { onBehalfOf: actor.onBehalfOf } : {}),
    },
    message: related.message,
    createdAt: new Date().toISOString(),
    kind: 'contribution',
    provenance: built.provenance,
    related: {
      changeRequestId: related.changeRequestId,
      releaseId: built.preview.baseRelease.id,
    },
  };
  const id = hashCommit(body);
  await tx
    .insert(schema.commits)
    .values({
      ...scope,
      id,
      treeHash: body.tree,
      parents: body.parents,
      authorKind: body.author.kind,
      authorId: body.author.id,
      onBehalfOf: body.author.onBehalfOf ?? null,
      message: body.message,
      kind: body.kind,
      body,
      committedAt: body.createdAt,
    })
    .onConflictDoNothing();
  return id;
}
