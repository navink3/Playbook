/**
 * Fixtures for compare and merge tests: generated trees of entries with text, number, list and
 * rich-text fields (fast-check), and helpers to commit real base-type entries with chosen
 * Provenance.
 */
import fc from 'fast-check';
import { sql } from 'drizzle-orm';
import type {
  Actor,
  Commit,
  Entry,
  EntryObject,
  EntryProvenance,
  TreeObject,
} from '@playbook/contracts';
import type { Transaction } from '@playbook/db';
import { createBaseRegistry, sharingClassOf } from '@playbook/ontology';
import {
  changedEntryIds,
  createCommit,
  createObjectStore,
  hashEntry,
  readTreeAt,
  type RepositoryScope,
} from '../src/index.js';

// ------------------------------------------------------------ generated trees (pure)

/** Field keys of generated entries, by kind. */
export const FIELD_KINDS = {
  title: 'text',
  notes: 'text',
  count: 'number',
  tags: 'list',
  body: 'richText',
} as const;
export type FieldKey = keyof typeof FIELD_KINDS;
export const FIELD_KEYS = Object.keys(FIELD_KINDS) as FieldKey[];

export const TEST_TYPE = 'test.card';

/** A pool of entry ids, so generated sides share entries with the base. */
export const IDS = Array.from(
  { length: 8 },
  (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
);
/** Ids only one side adds, in the non-overlapping test: ours from the first, theirs the second. */
export const ADDED_IDS: [string[], string[]] = [
  Array.from({ length: 3 }, (_, i) => `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`),
  Array.from({ length: 3 }, (_, i) => `20000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`),
];

const words = fc.constantFrom(
  'cash',
  'margin',
  'review',
  'price',
  'owner',
  'step',
  'weekly',
  'risk',
);
const text = fc.array(words, { minLength: 0, maxLength: 4 }).map((w) => w.join(' '));
const paragraph = fc.array(words, { minLength: 1, maxLength: 6 }).map((w) => w.join(' '));
const richText = fc
  .array(paragraph, { minLength: 1, maxLength: 3 })
  .map((ps) => ps.map((p, i) => (i === 0 ? `# ${p}` : `- ${p}`)).join('\n\n'));
const numberValue = fc.oneof(
  fc.integer({ min: -1000, max: 1000 }),
  fc
    .double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true })
    .map((n) => (Object.is(n, -0) ? 0 : n)),
);
const list = fc.array(words, { maxLength: 4 });

/** A value for a field key, of that field's kind. */
export function fieldValue(key: FieldKey): fc.Arbitrary<unknown> {
  switch (FIELD_KINDS[key]) {
    case 'text':
      return text;
    case 'number':
      return numberValue;
    case 'list':
      return list;
    case 'richText':
      return richText;
  }
}

/** Entry data with any subset of the fields. */
export const entryData: fc.Arbitrary<Record<string, unknown>> = fc.record(
  Object.fromEntries(FIELD_KEYS.map((k) => [k, fieldValue(k)])) as Record<
    FieldKey,
    fc.Arbitrary<unknown>
  >,
  { requiredKeys: [] },
);

export type State = Map<string, EntryObject>;

export function card(id: string, data: Record<string, unknown>, typeVersion = 1): EntryObject {
  return { id, typeId: TEST_TYPE, typeVersion, data };
}

/** A state over the shared id pool. */
export const stateArb: fc.Arbitrary<State> = fc
  .uniqueArray(fc.constantFrom(...IDS), { maxLength: IDS.length })
  .chain((ids) =>
    fc
      .tuple(...ids.map(() => fc.tuple(entryData, fc.constantFrom(1, 1, 2))))
      .map((rows) => new Map(ids.map((id, i) => [id, card(id, rows[i]![0], rows[i]![1])]))),
  );

/** A tree and its entry objects. */
export function treeOf(state: State): { tree: TreeObject; entries: Map<string, EntryObject> } {
  const tree: TreeObject = { entries: {} };
  const entries = new Map<string, EntryObject>();
  for (const id of [...state.keys()].sort()) {
    const entry = state.get(id)!;
    const hash = hashEntry(entry);
    tree.entries[id] = hash;
    entries.set(hash, entry);
  }
  return { tree, entries };
}

/** Entry objects of several states, by identity. */
export function lookupOf(...states: State[]): Map<string, EntryObject> {
  const out = new Map<string, EntryObject>();
  for (const s of states) for (const [hash, e] of treeOf(s).entries) out.set(hash, e);
  return out;
}

/** An edit to one entry: removed, fields set or cleared, and possibly a new type version. */
export interface EntryEdit {
  remove: boolean;
  set: Partial<Record<FieldKey, unknown>>;
  clear: FieldKey[];
  typeVersion?: number;
}

/** An edit touching only the given fields (and never removing or retyping the entry). */
export function fieldEdit(keys: readonly FieldKey[]): fc.Arbitrary<EntryEdit> {
  if (keys.length === 0) return fc.constant({ remove: false, set: {}, clear: [] });
  return fc
    .tuple(
      fc.record(
        Object.fromEntries(keys.map((k) => [k, fieldValue(k)])) as Record<
          FieldKey,
          fc.Arbitrary<unknown>
        >,
        { requiredKeys: [] },
      ),
      fc.subarray([...keys]),
    )
    .map(([set, clear]) => ({
      remove: false,
      set,
      clear: clear.filter((k) => !(k in set)),
    }));
}

/** Any edit to a whole entry. */
export const entryEdit: fc.Arbitrary<EntryEdit> = fc.oneof(
  fc.constant<EntryEdit>({ remove: true, set: {}, clear: [] }),
  fieldEdit(FIELD_KEYS),
  fc
    .tuple(fieldEdit(FIELD_KEYS), fc.constantFrom(1, 2, 3))
    .map(([edit, typeVersion]) => ({ ...edit, typeVersion })),
);

export function applyEdit(entry: EntryObject, edit: EntryEdit): EntryObject | undefined {
  if (edit.remove) return undefined;
  const data: Record<string, unknown> = { ...entry.data };
  for (const [k, v] of Object.entries(edit.set)) data[k] = v;
  for (const k of edit.clear) delete data[k];
  return card(entry.id, data, edit.typeVersion ?? entry.typeVersion);
}

/** A side made from the base by editing, removing and adding entries. */
export function sideFrom(base: State): fc.Arbitrary<State> {
  const ids = [...base.keys()];
  const unused = IDS.filter((id) => !base.has(id));
  return fc
    .tuple(
      fc.tuple(...ids.map(() => fc.option(entryEdit, { nil: undefined }))),
      fc.subarray(unused),
      fc.array(fc.tuple(entryData, fc.constantFrom(1, 2)), {
        minLength: unused.length,
        maxLength: unused.length,
      }),
    )
    .map(([edits, added, addedData]) => {
      const out: State = new Map();
      ids.forEach((id, i) => {
        const edit = edits[i];
        const next = edit ? applyEdit(base.get(id)!, edit) : base.get(id)!;
        if (next) out.set(id, next);
      });
      added.forEach((id) => {
        const [data, v] = addedData[unused.indexOf(id)]!;
        out.set(id, card(id, data, v));
      });
      return out;
    });
}

// ------------------------------------------------------------ committing real entries

export const registry = createBaseRegistry();

export const isCompanyPrivate = (entry: Entry) =>
  sharingClassOf(registry, { id: entry.typeId, version: entry.typeVersion }) === 'company-private';

export function principle(id: string, name: string, extra: Record<string, unknown> = {}): Entry {
  return {
    id,
    typeId: 'hub.principle',
    typeVersion: 1,
    data: { name, statement: 'Fix the cash cycle before chasing margin.', ...extra },
  };
}

/**
 * Commits a version holding exactly `entries`, with provenance for each entry added or changed
 * relative to the first parent: `provenance[entryId]` when given, otherwise expert knowledge.
 */
export async function commitEntries(
  tx: Transaction,
  scope: RepositoryScope,
  author: Actor,
  entries: Entry[],
  parents: string[] = [],
  provenance: Record<string, Omit<EntryProvenance, 'entryId'>> = {},
): Promise<Commit> {
  const store = createObjectStore(tx, scope, { isCompanyPrivate });
  const tree: TreeObject = { entries: {} };
  for (const e of entries) tree.entries[e.id] = await store.putEntry(e);
  const treeHash = await store.putTree(tree);
  const parentTree = parents[0] ? await readTreeAt(tx, scope.repositoryId, parents[0]) : null;
  return createCommit(tx, scope, {
    tree: treeHash,
    parents,
    author,
    message: 'A version',
    kind: parents.length === 0 ? 'initial' : parents.length > 1 ? 'merge' : 'edit',
    provenance: changedEntryIds(tree, parentTree).map((entryId) => ({
      entryId,
      ...(provenance[entryId] ?? { basis: 'expert-knowledge', sources: [], ai: 'none' }),
    })),
  });
}

/** Rows a repository holds, counted in the caller's transaction. */
export async function countRows(
  tx: Transaction,
  repositoryId: string,
): Promise<{ objects: number; commits: number; refs: Record<string, string> }> {
  const objects = await tx.execute<{ n: string }>(
    sql`select count(*)::text as n from objects where repository_id = ${repositoryId}`,
  );
  const commits = await tx.execute<{ n: string }>(
    sql`select count(*)::text as n from commits where repository_id = ${repositoryId}`,
  );
  const refs = await tx.execute<{ name: string; commit_id: string }>(
    sql`select name, commit_id from refs where repository_id = ${repositoryId} order by name`,
  );
  return {
    objects: Number(objects.rows[0]!.n),
    commits: Number(commits.rows[0]!.n),
    refs: Object.fromEntries(refs.rows.map((r) => [r.name, r.commit_id])),
  };
}
