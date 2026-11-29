/**
 * The merge base of two versions in one repository (MERGE_RULES base): the lowest common ancestor
 * through the full history. When there are several (a criss-cross history), they are merged first
 * into a virtual base, in which anything they conflict on is left absent.
 */
import type { EntryObject, TreeObject } from '@playbook/contracts';
import type { Transaction } from '@playbook/db';
import { listHistory, readVersion } from '../history/history.js';
import { entryObjectsOf } from '../diff/values.js';
import { agreedState, mergeTrees } from './merge-trees.js';

export interface MergeBase {
  /** The lowest common ancestors, sorted. Empty when the two versions share no history. */
  candidates: string[];
  /** The base version when there is exactly one candidate; null for a virtual or empty base. */
  commitId: string | null;
  /** The base state: the candidate's tree, the virtual base, or an empty tree. */
  tree: TreeObject;
  /** Entry objects of the base tree, by identity. */
  entries: Map<string, EntryObject>;
}

type Graph = ReadonlyMap<string, readonly string[]>;

/** Every commit reachable from `starts`, including them, within the graph. */
function ancestors(graph: Graph, starts: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const stack = starts.filter((s) => graph.has(s));
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const p of graph.get(id) ?? []) if (graph.has(p) && !seen.has(p)) stack.push(p);
  }
  return seen;
}

/**
 * The lowest common ancestors of two sets of commits: common ancestors that are not an ancestor
 * of another common ancestor. Sorted.
 */
export function lowestCommonAncestors(
  graph: Graph,
  a: readonly string[],
  b: readonly string[],
): string[] {
  const fromA = ancestors(graph, a);
  const common = [...ancestors(graph, b)].filter((id) => fromA.has(id));
  const belowCommon = ancestors(
    graph,
    common.flatMap((id) => graph.get(id) ?? []),
  );
  return common.filter((id) => !belowCommon.has(id)).sort();
}

interface State {
  tree: TreeObject;
  entries: Map<string, EntryObject>;
}

const EMPTY: State = { tree: { entries: {} }, entries: new Map() };

/**
 * Finds the merge base of versions `a` and `b` of a repository. History stops at parents the
 * repository does not hold (a fork's release). NOT_FOUND when either version is not held.
 */
export async function findMergeBase(
  tx: Transaction,
  repositoryId: string,
  a: string,
  b: string,
): Promise<MergeBase> {
  const graph = new Map<string, readonly string[]>();
  for (const start of [a, b]) {
    const history = await listHistory(tx, repositoryId, { commitId: start }, { mode: 'full' });
    for (const commit of history.commits) graph.set(commit.id, commit.parents);
  }

  const versions = new Map<string, Promise<State>>();
  const versionOf = (commitId: string): Promise<State> => {
    let state = versions.get(commitId);
    if (!state) {
      state = readVersion(tx, repositoryId, commitId).then((v) => ({
        tree: v.tree,
        entries: entryObjectsOf(v),
      }));
      versions.set(commitId, state);
    }
    return state;
  };

  const bases = new Map<string, Promise<State>>();
  const baseOf = (candidates: readonly string[]): Promise<State> => {
    const key = candidates.join(',');
    let state = bases.get(key);
    if (!state) {
      state = virtualBase(candidates);
      bases.set(key, state);
    }
    return state;
  };

  /** Merges candidates one at a time, each against the base of what is merged so far. */
  async function virtualBase(candidates: readonly string[]): Promise<State> {
    if (candidates.length === 0) return EMPTY;
    if (candidates.length === 1) return versionOf(candidates[0]!);
    const heads = [candidates[0]!];
    let state = await versionOf(candidates[0]!);
    for (const next of candidates.slice(1)) {
      const inner = await baseOf(lowestCommonAncestors(graph, heads, [next]));
      const other = await versionOf(next);
      const entries = new Map([...inner.entries, ...state.entries, ...other.entries]);
      state = agreedState(
        mergeTrees({ base: inner.tree, ours: state.tree, theirs: other.tree, entries }),
      );
      heads.push(next);
    }
    return state;
  }

  const candidates = lowestCommonAncestors(graph, [a], [b]);
  const state = await baseOf(candidates);
  return {
    candidates,
    commitId: candidates.length === 1 ? candidates[0]! : null,
    tree: state.tree,
    entries: state.entries,
  };
}
