import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import type { Commit, Entry } from '@playbook/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  canonicalize,
  createRef,
  entryHistory,
  hashEntry,
  listHistory,
  moveRef,
  openRepository,
  putDraftChange,
  readCommit,
  readEntryAt,
  readRef,
  readVersion,
  saveDraft,
} from '../src/index.js';
import {
  commitState,
  createHarness,
  draftName,
  entry,
  expectPlaybookError,
  isCompanyPrivate,
  provenanceFor,
  type Harness,
  type Member,
} from './fixtures.js';

const NUL = String.fromCharCode(0);

/** JSON that PostgreSQL jsonb and RFC 8785 both hold exactly: no NUL, no -0, no __proto__. */
function storable(value: unknown): unknown {
  if (typeof value === 'string') return value.replaceAll(NUL, '');
  if (typeof value === 'number') return Object.is(value, -0) ? 0 : value;
  if (Array.isArray(value)) return value.map(storable);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value))
      if (k !== '__proto__') out[k.replaceAll(NUL, '')] = storable(v);
    return out;
  }
  return value;
}

const fieldValue = fc.jsonValue({ maxDepth: 3, stringUnit: 'grapheme' }).map(storable);
const SLOTS = 6;

const change = fc.record({
  slot: fc.integer({ min: 0, max: SLOTS - 1 }),
  remove: fc.boolean(),
  fields: fc
    .dictionary(fc.string({ minLength: 1, maxLength: 8, unit: 'grapheme' }), fieldValue, {
      maxKeys: 4,
    })
    .map((d) => storable(d) as Record<string, unknown>),
});

const operation = fc.record({
  target: fc.constantFrom('main', 'draft', 'draft', 'merge'),
  changes: fc.array(change, { minLength: 1, maxLength: 4 }),
});

describe('history', () => {
  let h: Harness;
  let member: Member;

  beforeAll(async () => {
    h = await createHarness();
    member = await h.createMember();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('after 100 random commits, every past state reads back exactly', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(operation, { minLength: 100, maxLength: 100 }), async (ops) => {
        const repositoryId = await h.createRepository(member);
        const ids = Array.from({ length: SLOTS }, () => randomUUID());
        const draft = draftName();
        const expected = new Map<string, Map<string, Entry>>();
        let main = new Map<string, Entry>();
        let draftState = new Map<string, Entry>();
        let mainHead: string;
        let draftHead: string;

        const root = await h.as(member, async (tx) => {
          const scope = await openRepository(tx, repositoryId);
          const root = await commitState(tx, scope, member.actor, []);
          await createRef(tx, scope, { name: 'main', commitId: root.id });
          await createRef(tx, scope, {
            name: draft,
            commitId: root.id,
            ownerUserId: member.userId,
          });
          return root;
        });
        expected.set(root.id, new Map());
        mainHead = draftHead = root.id;

        for (const [n, op] of ops.entries()) {
          // The first change of each operation always sets a new value, so every operation
          // makes exactly one new version.
          const first = op.changes[0]!.slot;
          const changes = op.changes.map((c, i) => ({
            ...c,
            remove: i === 0 || c.slot === first ? false : c.remove,
          }));
          const apply = (state: Map<string, Entry>) => {
            const next = new Map(state);
            for (const [i, c] of changes.entries()) {
              const id = ids[c.slot]!;
              if (c.remove) next.delete(id);
              else
                next.set(id, {
                  id,
                  typeId: 'playbook.principle',
                  typeVersion: 1 + (n % 3),
                  data: { ...c.fields, version: `${n}.${i}` },
                });
            }
            return next;
          };

          const commit: Commit = await h.as(member, async (tx) => {
            const scope = await openRepository(tx, repositoryId);
            if (op.target === 'draft') {
              const before = draftState;
              draftState = apply(draftState);
              for (const id of new Set(changes.map((c) => ids[c.slot]!))) {
                const e = draftState.get(id) ?? null;
                if (e === null && !before.has(id)) continue;
                await putDraftChange(tx, scope, {
                  refName: draft,
                  entryId: id,
                  entry: e,
                  ...(e ? { provenance: provenanceFor(id) } : {}),
                  updatedBy: member.userId,
                });
              }
              const c = await saveDraft(tx, scope, {
                refName: draft,
                author: member.actor,
                message: `Draft ${n}`,
                isCompanyPrivate,
              });
              draftHead = c.id;
              return c;
            }
            if (op.target === 'main') {
              main = apply(main);
              const c = await commitState(
                tx,
                scope,
                member.actor,
                [...main.values()],
                [mainHead],
                `Main ${n}`,
              );
              await moveRef(tx, { repositoryId, name: 'main', expected: mainHead, next: c.id });
              mainHead = c.id;
              return c;
            }
            // Publish the draft into main, taking the draft's version with one more change.
            main = apply(draftState);
            const c = await commitState(
              tx,
              scope,
              member.actor,
              [...main.values()],
              mainHead === draftHead ? [mainHead] : [mainHead, draftHead],
              `Merge ${n}`,
            );
            await moveRef(tx, { repositoryId, name: 'main', expected: mainHead, next: c.id });
            mainHead = c.id;
            return c;
          });
          expect(expected.has(commit.id)).toBe(false);
          expected.set(commit.id, new Map(op.target === 'draft' ? draftState : main));
        }
        expect(expected.size).toBe(101);

        await h.as(member, async (tx) => {
          for (const [commitId, state] of expected) {
            const version = await readVersion(tx, repositoryId, commitId);
            const want = Object.fromEntries(
              [...state.entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
            );
            expect(version.entries).toEqual(want);
            expect(canonicalize(version.entries)).toBe(canonicalize(want));
            for (const [id, e] of state) {
              expect(version.tree.entries[id]).toBe(hashEntry(e));
              expect(await readEntryAt(tx, repositoryId, commitId, id)).toEqual(e);
            }
          }
          // Every version is reachable from main or the draft.
          const all = new Set<string>();
          for (const ref of ['main', draft])
            for (const c of (await listHistory(tx, repositoryId, { ref }, { mode: 'full' }))
              .commits)
              all.add(c.id);
          expect(all).toEqual(new Set(expected.keys()));
        });
      }),
      { numRuns: 3, endOnFailure: true },
    );
  }, 300_000);

  it('first-parent history follows the version each was made on; full history includes merged drafts', async () => {
    const repositoryId = await h.createRepository(member);
    const a = entry({ title: 'A' });
    const commits = await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const root = await commitState(tx, scope, member.actor, [a], [], 'Root');
      const side = await commitState(
        tx,
        scope,
        member.actor,
        [{ ...a, data: { title: 'Side' } }],
        [root.id],
        'Side',
      );
      const mainline = await commitState(
        tx,
        scope,
        member.actor,
        [a, entry({ title: 'B' })],
        [root.id],
        'Main',
      );
      const merge = await commitState(
        tx,
        scope,
        member.actor,
        [{ ...a, data: { title: 'Side' } }],
        [mainline.id, side.id],
        'Merge',
      );
      await createRef(tx, scope, { name: 'main', commitId: merge.id });
      return { root, side, mainline, merge };
    });
    await h.as(member, async (tx) => {
      const first = await listHistory(tx, repositoryId, { ref: 'main' });
      expect(first.commits.map((c) => c.message)).toEqual(['Merge', 'Main', 'Root']);
      expect(first.missingParents).toEqual([]);
      const full = await listHistory(tx, repositoryId, { ref: 'main' }, { mode: 'full' });
      expect(full.commits).toHaveLength(4);
      expect(full.commits[0]!.id).toBe(commits.merge.id);
      expect(full.commits.at(-1)!.id).toBe(commits.root.id);
      // Each commit comes before its parents.
      const position = new Map(full.commits.map((c, i) => [c.id, i]));
      for (const c of full.commits)
        for (const p of c.parents) expect(position.get(p)!).toBeGreaterThan(position.get(c.id)!);
      const limited = await listHistory(tx, repositoryId, { ref: 'main' }, { limit: 2 });
      expect(limited.commits.map((c) => c.message)).toEqual(['Merge', 'Main']);
      expect(limited.missingParents).toEqual([]);
      expect(
        (await listHistory(tx, repositoryId, { commitId: commits.side.id })).commits,
      ).toHaveLength(2);
      await expectPlaybookError(listHistory(tx, repositoryId, { ref: draftName() }), 'NOT_FOUND');
      await expectPlaybookError(
        listHistory(tx, repositoryId, { commitId: 'f'.repeat(64) }),
        'NOT_FOUND',
      );

      // Entry history: added at the root, changed on the side; the merge took the side's value.
      const versions = await entryHistory(tx, repositoryId, { ref: 'main' }, a.id);
      expect(versions.map((v) => [v.commit.message, v.change])).toEqual([
        ['Side', 'changed'],
        ['Root', 'added'],
      ]);
      expect(await entryHistory(tx, repositoryId, { ref: 'main' }, 'never-held')).toEqual([]);
    });
  });

  it('entry history reports removal and re-adding', async () => {
    const repositoryId = await h.createRepository(member);
    const a = entry({ title: 'A' });
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const c1 = await commitState(tx, scope, member.actor, [a], [], 'Add');
      const c2 = await commitState(tx, scope, member.actor, [], [c1.id], 'Remove');
      const c3 = await commitState(tx, scope, member.actor, [a], [c2.id], 'Add again');
      const versions = await entryHistory(tx, repositoryId, { commitId: c3.id }, a.id);
      expect(versions.map((v) => [v.commit.message, v.change, v.entryHash])).toEqual([
        ['Add again', 'added', hashEntry(a)],
        ['Remove', 'removed', null],
        ['Add', 'added', hashEntry(a)],
      ]);
      await expectPlaybookError(readEntryAt(tx, repositoryId, c2.id, a.id), 'NOT_FOUND');
      expect((await readCommit(tx, repositoryId, c3.id)).parents).toEqual([c2.id]);
      await createRef(tx, scope, { name: 'main', commitId: c3.id });
      expect((await readRef(tx, repositoryId, 'main')).commitId).toBe(c3.id);
    });
  });
});
