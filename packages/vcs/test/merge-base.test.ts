import type { Entry } from '@hub/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findMergeBase,
  lowestCommonAncestors,
  mergeTrees,
  openRepository,
  readVersion,
  entryObjectsOf,
} from '../src/index.js';
import { commitState, createHarness, entry, type Harness, type Member } from './fixtures.js';

describe('findMergeBase', () => {
  let h: Harness;
  let member: Member;

  beforeAll(async () => {
    h = await createHarness();
    member = await h.createMember();
  });
  afterAll(async () => {
    await h?.close();
  });

  const withData = (e: Entry, data: Record<string, unknown>): Entry => ({ ...e, data });

  it('acceptance 7: returns the common ancestor for a branch-and-merge history, and a virtual base for a criss-cross history with two candidates', async () => {
    const repositoryId = await h.createRepository(member);
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const a = member.actor;
      const p = entry({ name: 'Base', notes: 'n0' });
      const q = entry({ name: 'Q' });

      // Branch and merge: main c0 - c1 - m1 - c2; draft c0 - d1 - d2, with d1 merged into m1.
      const c0 = await commitState(tx, scope, a, [p]);
      const c1 = await commitState(
        tx,
        scope,
        a,
        [withData(p, { name: 'Main', notes: 'n0' })],
        [c0.id],
      );
      const d1 = await commitState(tx, scope, a, [p, q], [c0.id]);
      const m1 = await commitState(
        tx,
        scope,
        a,
        [withData(p, { name: 'Main', notes: 'n0' }), q],
        [c1.id, d1.id],
      );
      const c2 = await commitState(
        tx,
        scope,
        a,
        [withData(p, { name: 'Main 2', notes: 'n0' }), q],
        [m1.id],
      );
      const d2 = await commitState(tx, scope, a, [p, withData(q, { name: 'Q2' })], [d1.id]);

      const simple = await findMergeBase(tx, repositoryId, c1.id, d1.id);
      expect(simple.candidates).toEqual([c0.id]);
      expect(simple.commitId).toBe(c0.id);
      expect(simple.tree).toEqual((await readVersion(tx, repositoryId, c0.id)).tree);

      const afterMerge = await findMergeBase(tx, repositoryId, c2.id, d2.id);
      expect(afterMerge.candidates).toEqual([d1.id]);
      expect(afterMerge.commitId).toBe(d1.id);
      // The base is symmetric, and a version is its own base with an ancestor.
      expect((await findMergeBase(tx, repositoryId, d2.id, c2.id)).candidates).toEqual([d1.id]);
      expect((await findMergeBase(tx, repositoryId, c2.id, c1.id)).candidates).toEqual([c1.id]);

      // Criss-cross: x1 and y1 from c0 overlap on P's name; x2 and y2 each take in the other.
      const x1 = await commitState(
        tx,
        scope,
        a,
        [withData(p, { name: 'X', notes: 'n1' })],
        [c0.id],
      );
      const y1 = await commitState(
        tx,
        scope,
        a,
        [withData(p, { name: 'Y', notes: 'n0' }), q],
        [c0.id],
      );
      const x2 = await commitState(
        tx,
        scope,
        a,
        [withData(p, { name: 'X', notes: 'n1' }), q],
        [x1.id, y1.id],
      );
      const y2 = await commitState(
        tx,
        scope,
        a,
        [withData(p, { name: 'Y', notes: 'n1' }), q],
        [y1.id, x1.id],
      );

      const criss = await findMergeBase(tx, repositoryId, x2.id, y2.id);
      expect(criss.candidates).toEqual([x1.id, y1.id].sort());
      expect(criss.commitId).toBeNull();
      // Virtual base: x1 and y1 merged on c0. Their overlap on P's name is left absent.
      const at = (entryId: string) => criss.entries.get(criss.tree.entries[entryId]!)!;
      expect(Object.keys(criss.tree.entries).sort()).toEqual([p.id, q.id].sort());
      expect(at(p.id).data).toEqual({ notes: 'n1' });
      expect(at(q.id).data).toEqual({ name: 'Q' });

      // So merging x2 and y2 still shows the overlap on P's name, rather than picking a side.
      const ox = await readVersion(tx, repositoryId, x2.id);
      const oy = await readVersion(tx, repositoryId, y2.id);
      const result = mergeTrees({
        base: criss.tree,
        ours: ox.tree,
        theirs: oy.tree,
        entries: new Map([...criss.entries, ...entryObjectsOf(ox, oy)]),
      });
      expect(result.conflicts.map((c) => c.id)).toEqual([`${p.id}/name`]);
    });
  });

  it('returns an empty base for versions with no history in common', async () => {
    const repositoryId = await h.createRepository(member);
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const a = await commitState(tx, scope, member.actor, [entry({ name: 'A' })]);
      const b = await commitState(tx, scope, member.actor, [entry({ name: 'B' })]);
      const base = await findMergeBase(tx, repositoryId, a.id, b.id);
      expect(base).toMatchObject({ candidates: [], commitId: null, tree: { entries: {} } });
    });
  });

  it('finds lowest common ancestors with three candidates', () => {
    // r is the root; a, b, c each come from r; m1 and m2 each take in all three.
    const graph = new Map<string, string[]>([
      ['r', []],
      ['a', ['r']],
      ['b', ['r']],
      ['c', ['r']],
      ['m1', ['a', 'b', 'c']],
      ['m2', ['c', 'b', 'a']],
    ]);
    expect(lowestCommonAncestors(graph, ['m1'], ['m2'])).toEqual(['a', 'b', 'c']);
    expect(lowestCommonAncestors(graph, ['a'], ['b'])).toEqual(['r']);
    expect(lowestCommonAncestors(graph, ['a'], ['m1'])).toEqual(['a']);
  });
});
