/**
 * Change request 006: releases are immutable in the database. Neither the application role nor
 * the table owner can change or remove a release, or change, withdraw or remove released content;
 * deleting the whole repository still removes it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { withActor } from '@hub/db';
import { createRelease } from '../src/index.js';
import {
  createRepositoryHarness,
  principle,
  type RepositoryHarness,
} from './repositories-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});
afterAll(async () => {
  await h?.close();
});

async function released() {
  const repo = await h.newRepository(h.org.owner, { name: `Released ${Math.random()}` });
  const written = await h.write(h.org.editor, repo.id, [principle('Cash before profit')]);
  const fileId = await h.createFile(h.org.id, h.org.editor.id);
  await h.owner.query(`update files set published_in_repository_id = $1 where id = $2`, [
    repo.id,
    fileId,
  ]);
  const release = await createRelease(h.db, h.org.approver, {
    repositoryId: repo.id,
    version: '1.0',
    notes: 'First release',
  });
  return { repo, release, commitId: written.version.id, fileId };
}

/** Every message in an error and its causes (drizzle wraps the database's message). */
function messagesOf(error: unknown): string {
  const parts: string[] = [];
  for (let e: unknown = error; e instanceof Error; e = (e as { cause?: unknown }).cause)
    parts.push(e.message);
  return parts.join(' | ');
}

/** Each statement is refused by the guard, as the application role and as the table owner. */
async function refusedForEveryone(statement: string, params: unknown[]) {
  const asApp = await withActor(h.db, h.org.owner, (tx) =>
    tx.execute(sql.raw(bind(statement, params))),
  ).then(
    () => 'allowed',
    (e: unknown) => messagesOf(e),
  );
  expect(asApp).toMatch(/cannot|stays/);
  const asOwner = await h.owner.query(statement, params).then(
    () => 'allowed',
    (e: unknown) => messagesOf(e),
  );
  expect(asOwner).toMatch(/cannot|stays/);
}

/** Inlines parameters for the drizzle path (ids and versions only, all generated here). */
function bind(statement: string, params: unknown[]): string {
  return statement.replace(/\$(\d+)/g, (_, n: string) => `'${String(params[Number(n) - 1])}'`);
}

describe('change request 006: releases are immutable in the database', () => {
  it('a release cannot be changed or deleted', async () => {
    const { repo, release } = await released();
    await refusedForEveryone(`update releases set notes = 'Rewritten' where id = $1`, [release.id]);
    await refusedForEveryone(`delete from releases where id = $1`, [release.id]);
    const { rows } = await h.owner.query(`select notes from releases where repository_id = $1`, [
      repo.id,
    ]);
    expect(rows).toEqual([{ notes: 'First release' }]);
  });

  it('released content cannot be withdrawn, changed or deleted', async () => {
    const { repo, commitId } = await released();
    await refusedForEveryone(
      `update commits set published = false where repository_id = $1 and id = $2`,
      [repo.id, commitId],
    );
    await refusedForEveryone(
      `update commits set message = 'Rewritten' where repository_id = $1 and id = $2`,
      [repo.id, commitId],
    );
    await refusedForEveryone(`update objects set published = false where repository_id = $1`, [
      repo.id,
    ]);
    await refusedForEveryone(`delete from objects where repository_id = $1 and published`, [
      repo.id,
    ]);
    await refusedForEveryone(`update provenance set published = false where repository_id = $1`, [
      repo.id,
    ]);
    await refusedForEveryone(`delete from provenance where repository_id = $1`, [repo.id]);
  });

  it('a file published with a release stays with it', async () => {
    const { fileId } = await released();
    await refusedForEveryone(`update files set published_in_repository_id = null where id = $1`, [
      fileId,
    ]);
  });

  it('marking content published again changes nothing and is allowed', async () => {
    const { repo } = await released();
    await h.owner.query(`update objects set published = true where repository_id = $1`, [repo.id]);
  });

  it('deleting the whole repository still removes its releases and content', async () => {
    const { repo } = await released();
    await h.owner.query(`delete from repositories where id = $1`, [repo.id]);
    for (const table of ['releases', 'commits', 'objects', 'provenance']) {
      const { rows } = await h.owner.query(
        `select count(*)::int as n from ${table} where repository_id = $1`,
        [repo.id],
      );
      expect(rows[0]).toEqual({ n: 0 });
    }
  });
});
