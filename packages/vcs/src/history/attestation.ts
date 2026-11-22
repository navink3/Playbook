/**
 * Re-attested provenance (change request 012): a version may hold a provenance record for an
 * entry whose content it does not change, when the record says something new about that content
 * (its basis, sources or AI involvement differ from the record behind it). That is how an
 * assumption is confirmed as a verified fact without editing it.
 */
import type { EntryProvenance, TreeObject } from '@hub/contracts';
import type { Transaction } from '@hub/db';
import { canonicalize } from '../hashing/index.js';
import { readObjectRows } from '../objects/object-store.js';
import { listHistory } from './history.js';

/** Whether two records attest the same thing about an entry: basis, sources and AI involvement. */
export function sameAttestation(a: EntryProvenance, b: EntryProvenance): boolean {
  return (
    a.basis === b.basis && a.ai === b.ai && canonicalize(a.sources) === canonicalize(b.sources)
  );
}

/**
 * The record behind each entry's content as of a commit: among the commits in its full history
 * whose tree holds the entry with that content and that carry a record for it, the newest
 * record. `entries` maps entry ids to the content identity to look for. An entry with no such
 * record (a fork's first version) is absent from the result.
 */
export async function currentProvenance(
  tx: Transaction,
  repositoryId: string,
  commitId: string,
  entries: ReadonlyMap<string, string>,
): Promise<Map<string, EntryProvenance>> {
  const out = new Map<string, EntryProvenance>();
  if (entries.size === 0) return out;
  const { commits } = await listHistory(tx, repositoryId, { commitId }, { mode: 'full' });
  const rows = await readObjectRows(
    tx,
    repositoryId,
    commits.map((c) => c.tree),
  );
  const at = new Map<string, string>();
  for (const commit of commits) {
    const tree = rows.get(commit.tree)?.body as TreeObject | undefined;
    if (!tree) continue;
    for (const record of commit.provenance) {
      const hash = entries.get(record.entryId);
      if (hash === undefined || tree.entries[record.entryId] !== hash) continue;
      const newest = at.get(record.entryId);
      // Commits come newest first (each before its parents); a later time wins over that order.
      if (newest === undefined || Date.parse(commit.createdAt) > Date.parse(newest)) {
        out.set(record.entryId, record);
        at.set(record.entryId, commit.createdAt);
      }
    }
  }
  return out;
}
