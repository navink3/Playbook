/** Compare two versions of a repository, read through @playbook/vcs history (Comparison). */
import type { Comparison } from '@playbook/contracts';
import type { Transaction } from '@playbook/db';
import { loadRegistryInTransaction, type TypeRegistry } from '@playbook/ontology';
import { describeChanges, entryTitle } from '../describe/describe.js';
import { readVersion } from '../history/history.js';
import { compareTrees } from './compare-trees.js';
import { entryObjectsOf } from './values.js';

export interface CompareVersionsOptions {
  /** The type registry for titles and labels. Loaded in the transaction when not given. */
  registry?: TypeRegistry;
}

/**
 * What changed from one version to another, entry by entry and field by field, with a
 * plain-language summary. NOT_FOUND when the repository does not hold either version.
 */
export async function compareVersions(
  tx: Transaction,
  repositoryId: string,
  fromCommit: string,
  toCommit: string,
  options: CompareVersionsOptions = {},
): Promise<Comparison> {
  const from = await readVersion(tx, repositoryId, fromCommit);
  const to = await readVersion(tx, repositoryId, toCommit);
  const registry = options.registry ?? (await loadRegistryInTransaction(tx));
  const changes = compareTrees(from.tree, to.tree, entryObjectsOf(from, to), {
    titleOf: (entry) => entryTitle(registry, entry),
  });
  return { from: fromCommit, to: toCommit, changes, summary: describeChanges(changes, registry) };
}
