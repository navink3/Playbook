import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createObjectStore, hashEntry, hashTree, openRepository } from '../src/index.js';
import {
  PRIVATE_TYPE,
  createHarness,
  entry,
  expectPlaybookError,
  isCompanyPrivate,
  type Harness,
  type Member,
} from './fixtures.js';

describe('object store', () => {
  let h: Harness;
  let member: Member;
  let repoA: string;
  let repoB: string;

  beforeAll(async () => {
    h = await createHarness();
    member = await h.createMember();
    repoA = await h.createRepository(member);
    repoB = await h.createRepository(member);
  });
  afterAll(async () => {
    await h?.close();
  });

  it('objects in one repository cannot be read through another repository store', async () => {
    const e = entry({ title: 'Price for value' });
    const { entryHash, treeHash } = await h.as(member, async (tx) => {
      const store = createObjectStore(tx, await openRepository(tx, repoA), { isCompanyPrivate });
      const entryHash = await store.putEntry(e);
      const treeHash = await store.putTree({ entries: { [e.id]: entryHash } });
      expect(await store.getEntry(entryHash)).toEqual(e);
      expect(await store.getTree(treeHash)).toEqual({ entries: { [e.id]: entryHash } });
      return { entryHash, treeHash };
    });

    await h.as(member, async (tx) => {
      const other = createObjectStore(tx, await openRepository(tx, repoB), { isCompanyPrivate });
      expect(await other.has(entryHash)).toBe(false);
      expect(await other.has(treeHash)).toBe(false);
      await expectPlaybookError(other.getEntry(entryHash), 'NOT_FOUND');
      await expectPlaybookError(other.getTree(treeHash), 'NOT_FOUND');
      await expectPlaybookError(other.getEntries([entryHash]), 'NOT_FOUND');
      // A tree in B cannot point at an entry only A holds.
      await expectPlaybookError(
        other.putTree({ entries: { [e.id]: entryHash } }),
        'VALIDATION_FAILED',
      );
      // The same content stored in B has the same identity, as its own row.
      expect(await other.putEntry(e)).toBe(entryHash);
      expect(await other.getEntry(entryHash)).toEqual(e);
    });
  });

  it('records company_private from the caller and never sets published', async () => {
    const knowledge = entry({ title: 'Knowledge' });
    const company = entry({ note: 'Our margins' }, PRIVATE_TYPE);
    await h.as(member, async (tx) => {
      const store = createObjectStore(tx, await openRepository(tx, repoA), { isCompanyPrivate });
      await store.putEntry(knowledge);
      await store.putEntry(company);
    });
    const rows = await h.owner.query<{
      hash: string;
      company_private: boolean;
      published: boolean;
    }>(
      `select hash, company_private, published from objects where repository_id = $1 and hash = any($2)`,
      [repoA, [hashEntry(knowledge), hashEntry(company)]],
    );
    const byHash = new Map(rows.rows.map((r) => [r.hash, r]));
    expect(byHash.get(hashEntry(knowledge))).toMatchObject({
      company_private: false,
      published: false,
    });
    expect(byHash.get(hashEntry(company))).toMatchObject({
      company_private: true,
      published: false,
    });
  });

  it('refuses to store an entry without a sharing class callback', async () => {
    await h.as(member, async (tx) => {
      const store = createObjectStore(tx, await openRepository(tx, repoA));
      await expectPlaybookError(store.putEntry(entry()), 'INTERNAL');
    });
  });

  it('refuses malformed entries and trees, listing every issue', async () => {
    await h.as(member, async (tx) => {
      const store = createObjectStore(tx, await openRepository(tx, repoA), { isCompanyPrivate });
      const error = await expectPlaybookError(
        store.putEntry({ id: '', typeId: '', typeVersion: 1.5, data: { a: 'x\u0000y' } }),
        'VALIDATION_FAILED',
      );
      expect(error.details?.issues?.map((i) => i.field).sort()).toEqual(
        ['/data/a', '/id', '/typeId', '/typeVersion'].sort(),
      );
      await expectPlaybookError(
        store.putTree({ entries: { x: 'not-a-hash' } }),
        'VALIDATION_FAILED',
      );
      const e = entry();
      const hash = await store.putEntry(e);
      // A tree must name each entry by its own id.
      await expectPlaybookError(
        store.putTree({ entries: { 'another-id': hash } }),
        'VALIDATION_FAILED',
      );
      expect(await store.putTree({ entries: {} })).toBe(hashTree({ entries: {} }));
    });
  });

  it('opening a repository that does not exist is NOT_FOUND', async () => {
    await h.as(member, async (tx) => {
      await expectPlaybookError(
        openRepository(tx, '00000000-0000-0000-0000-000000000000'),
        'NOT_FOUND',
      );
    });
  });
});
