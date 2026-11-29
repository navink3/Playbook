/**
 * The context builder: the only way sources reach a prompt. Every source is read through the
 * actor's own transaction by the reader registered for its kind. One source the actor cannot read
 * fails the whole call with NOT_FOUND, so nothing partial is ever sent.
 */
import { PlaybookError, type Actor, type SourceRef } from '@playbook/contracts';
import type { Transaction } from '@playbook/db';
import { canonicalize } from '@playbook/vcs';
import { renderContext } from './prompt.js';
import { sourceReaders, type SourceReaders } from './readers.js';

/** One source as placed in the prompt. */
export interface ContextBlock {
  /** The identifier the model cites, e.g. source-1. */
  id: string;
  source: SourceRef;
  label: string;
  text: string;
}

export interface Context {
  blocks: ContextBlock[];
  /** Every source placed in the prompt, in order, duplicates removed. Logged in ai_calls. */
  sources: SourceRef[];
  /** The rendered context, each source in its own data block. */
  text: string;
}

export interface BuildContextOptions {
  readers?: SourceReaders;
}

/** Removes repeated sources, keeping the first of each. */
export function uniqueSources(sources: readonly SourceRef[]): SourceRef[] {
  const seen = new Set<string>();
  const out: SourceRef[] = [];
  for (const source of sources) {
    const key = canonicalize(source);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(source);
  }
  return out;
}

/** Reads every source as the actor and renders them as delimited data blocks. */
export async function buildContext(
  tx: Transaction,
  actor: Actor,
  sources: readonly SourceRef[],
  options: BuildContextOptions = {},
): Promise<Context> {
  const readers = options.readers ?? sourceReaders;
  const unique = uniqueSources(sources);
  const blocks: ContextBlock[] = [];
  for (const [index, source] of unique.entries()) {
    const reader = readers.get(source.kind);
    if (!reader)
      throw new PlaybookError('INTERNAL', {
        message: `No reader is registered for sources of kind "${source.kind}".`,
      });
    const content = await reader(tx, actor, source);
    blocks.push({ id: `source-${index + 1}`, source, label: content.label, text: content.text });
  }
  return {
    blocks,
    sources: unique,
    text: renderContext(blocks.map((b) => ({ ...b, kind: b.source.kind }))),
  };
}
