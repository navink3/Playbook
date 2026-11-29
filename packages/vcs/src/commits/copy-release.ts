/**
 * copyRelease (FORK_RULES release-only-copy and knowledge-only, UPDATE_RULES copy-release): copies
 * one released commit, its tree and its entries from one repository into another, for forks and
 * updates from source. Nothing earlier is copied: the commit's parents are recorded in its body but
 * not brought across, so the target's history starts at this commit.
 */
import { PlaybookError, type Commit, type EntryObject, type TreeObject } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { hashCommit, hashEntry, hashTree } from '../hashing/index.js';
import { invalid, notFound } from '../objects/issues.js';
import { readObjectRows } from '../objects/object-store.js';
import type { RepositoryScope } from '../objects/repository-scope.js';
import { insertCommitRow, readCommitRows, toCommit } from './commits.js';

const INSERT_BATCH = 1_000;

function integrityError(what: string): PlaybookError {
  return new PlaybookError('INTERNAL', {
    details: { reason: `Stored ${what} does not match its identity.` },
  });
}

/**
 * Copies a release commit, its tree and its knowledge entries from `from` into `to`, in the
 * caller's transaction. The commit and every object must be published (a release) and readable
 * by the actor, else NOT_FOUND. A release holding a company-private entry is refused with
 * VISIBILITY_NOT_ALLOWED and nothing is copied. Copied rows are not published in the target and
 * keep their identities. Copying what the target already holds is a no-op.
 */
export async function copyRelease(
  tx: Transaction,
  from: RepositoryScope,
  to: RepositoryScope,
  commitId: string,
): Promise<Commit> {
  if (from.repositoryId === to.repositoryId)
    throw invalid(
      '/toRepository',
      'invalid',
      'A release cannot be copied into its own repository.',
    );

  const commitRow = (await readCommitRows(tx, from.repositoryId, [commitId])).get(commitId);
  if (!commitRow || !commitRow.published) throw notFound();
  const body = commitRow.body;
  if (hashCommit(body) !== commitId) throw integrityError('version');

  const treeRow = (await readObjectRows(tx, from.repositoryId, [body.tree])).get(body.tree);
  if (!treeRow || treeRow.kind !== 'tree' || !treeRow.published) throw notFound();
  const tree = treeRow.body as TreeObject;
  if (hashTree(tree) !== body.tree) throw integrityError('version content');

  const hashes = Object.values(tree.entries);
  const entryRows = await readObjectRows(tx, from.repositoryId, hashes);
  const entries: { hash: string; body: EntryObject }[] = [];
  for (const hash of new Set(hashes)) {
    const row = entryRows.get(hash);
    if (row?.kind === 'entry' && row.companyPrivate)
      throw new PlaybookError('VISIBILITY_NOT_ALLOWED', {
        message: 'This release holds company information, so it cannot be copied.',
      });
    if (!row || row.kind !== 'entry' || !row.published) throw notFound();
    const entry = row.body as EntryObject;
    if (hashEntry(entry) !== hash) throw integrityError('entry');
    entries.push({ hash, body: entry });
  }

  const base = { repositoryId: to.repositoryId, orgId: to.orgId, companyPrivate: false };
  for (let i = 0; i < entries.length; i += INSERT_BATCH)
    await tx
      .insert(schema.objects)
      .values(
        entries
          .slice(i, i + INSERT_BATCH)
          .map((e) => ({ ...base, hash: e.hash, kind: 'entry' as const, body: e.body })),
      )
      .onConflictDoNothing();
  await tx
    .insert(schema.objects)
    .values({ ...base, hash: body.tree, kind: 'tree', body: tree })
    .onConflictDoNothing();
  await insertCommitRow(tx, to, commitId, body);
  return toCommit(commitId, body);
}
