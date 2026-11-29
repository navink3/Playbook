/**
 * Source readers, registered by source kind. Each reads one source through the actor's own
 * transaction, so row-level security applies, and throws NOT_FOUND when the actor cannot read
 * it. Later packages register richer readers (Company Brain, dataset rows) with
 * registerSourceReader; a registration replaces the reader for that kind.
 */
import { PlaybookError, SOURCE_KINDS, type Actor, type SourceRef } from '@playbook/contracts';
import { resolveSources } from '@playbook/core';
import type { Transaction } from '@playbook/db';
import { readEntryAt } from '@playbook/vcs';

export type SourceKind = SourceRef['kind'];

/** What a reader found: a short label and the text placed in the prompt. */
export interface SourceContent {
  label: string;
  text: string;
}

/** Reads one source as the actor. Throws PlaybookError NOT_FOUND when the actor cannot read it. */
export type SourceReader<K extends SourceKind = SourceKind> = (
  tx: Transaction,
  actor: Actor,
  source: Extract<SourceRef, { kind: K }>,
) => Promise<SourceContent>;

export interface SourceReaders {
  /** Sets the reader for a kind, replacing the one before. */
  register<K extends SourceKind>(kind: K, reader: SourceReader<K>): void;
  /** The reader for a kind, if any. */
  get(kind: SourceKind): SourceReader | undefined;
}

/** Label and excerpt from resolveSources; refused unless the source is readable. */
async function resolved(tx: Transaction, actor: Actor, source: SourceRef) {
  const [result] = await resolveSources(tx, actor, [source]);
  if (!result?.accessible) throw new PlaybookError('NOT_FOUND');
  return result;
}

/** An entry at a version, through @playbook/vcs. The whole entry is placed in the prompt. */
export const readEntrySource: SourceReader<'entry'> = async (tx, actor, source) => {
  const entry = await readEntryAt(tx, source.repositoryId, source.commitId, source.entryId);
  const { label } = await resolved(tx, actor, source);
  const body = {
    type: `${entry.typeId}@${entry.typeVersion}`,
    ...(source.fieldPath ? { citedField: source.fieldPath } : {}),
    data: entry.data,
  };
  return { label, text: JSON.stringify(body, null, 2) };
};

/**
 * Company material and outside publications, through resolveSources. Company sources resolve only
 * inside the actor's own organisation. The text is the excerpt where there is one (files and
 * guided-capture answers); otherwise only the label is known.
 */
export const readResolvedSource: SourceReader = async (tx, actor, source) => {
  const result = await resolved(tx, actor, source);
  return { label: result.label, text: result.excerpt ?? '' };
};

/** A registry with the default readers for every source kind. */
export function createSourceReaders(): SourceReaders {
  const readers = new Map<SourceKind, SourceReader>();
  const registry: SourceReaders = {
    register(kind, reader) {
      readers.set(kind, reader as unknown as SourceReader);
    },
    get: (kind) => readers.get(kind),
  };
  for (const kind of SOURCE_KINDS) registry.register(kind, readResolvedSource);
  registry.register('entry', readEntrySource);
  return registry;
}

/** The registry buildContext uses unless given another. */
export const sourceReaders: SourceReaders = createSourceReaders();

/** Registers a reader for a source kind in the default registry. */
export function registerSourceReader<K extends SourceKind>(kind: K, reader: SourceReader<K>): void {
  sourceReaders.register(kind, reader);
}
