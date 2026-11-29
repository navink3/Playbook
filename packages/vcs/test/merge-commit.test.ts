import { randomUUID } from 'node:crypto';
import type { Entry, EntryProvenance } from '@playbook/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyResolutions,
  changedEntryIds,
  commitMerge,
  createRef,
  entryObjectsOf,
  findMergeBase,
  mergeTrees,
  moveRef,
  openRepository,
  readCommit,
  readRef,
  readTreeAt,
  readVersion,
} from '../src/index.js';
import {
  createHarness,
  draftName,
  expectPlaybookError,
  type Harness,
  type Member,
} from './fixtures.js';
import { commitEntries, countRows, principle, registry } from './merge-fixtures.js';

const id = () => randomUUID();

describe('commitMerge', () => {
  let h: Harness;
  let author: Member;
  let colleague: Member;

  beforeAll(async () => {
    h = await createHarness();
    author = await h.createMember();
    const userId = randomUUID();
    await h.owner.query(`insert into "user" (id, name, email) values ($1, $2, $3)`, [
      userId,
      'Colleague',
      `${userId}@example.test`,
    ]);
    await h.owner.query(
      `insert into member (organization_id, user_id, role) values ($1, $2, 'editor')`,
      [author.orgId, userId],
    );
    colleague = {
      orgId: author.orgId,
      userId,
      actor: { kind: 'user', id: userId, orgId: author.orgId },
    };
  });
  afterAll(async () => {
    await h?.close();
  });

  /** main and a draft from the same first version, each with its own changes. */
  async function diverged(main: Entry[][], draft: Entry[][], first: Entry[]) {
    const repositoryId = await h.createRepository(author);
    const draftRef = draftName();
    return h.as(author, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const c0 = await commitEntries(tx, scope, author.actor, first);
      await createRef(tx, scope, { name: 'main', commitId: c0.id });
      await createRef(tx, scope, { name: draftRef, commitId: c0.id, ownerUserId: author.userId });
      let ours = c0.id;
      for (const entries of main) {
        const c = await commitEntries(tx, scope, author.actor, entries, [ours]);
        await moveRef(tx, { repositoryId, name: 'main', expected: ours, next: c.id });
        ours = c.id;
      }
      let theirs = c0.id;
      for (const entries of draft) {
        const c = await commitEntries(tx, scope, author.actor, entries, [theirs]);
        await moveRef(tx, { repositoryId, name: draftRef, expected: theirs, next: c.id });
        theirs = c.id;
      }
      return { repositoryId, base: c0.id, ours, theirs };
    });
  }

  it('applyResolutions refuses while any conflict is unresolved, and commitMerge writes no object, commit or ref move', async () => {
    const [p, q] = [id(), id()];
    const { repositoryId, ours, theirs } = await diverged(
      [[principle(p, 'Cash first'), principle(q, 'Know your margin')]],
      [
        [
          principle(p, 'Cash comes first'),
          principle(q, 'Know your margin', { rationale: 'Margins hide cash.' }),
          principle(id(), 'A new principle'),
        ],
      ],
      [principle(p, 'Cash before profit'), principle(q, 'Know your margin')],
    );

    const before = await h.as(author, (tx) => countRows(tx, repositoryId));
    await h.as(author, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const base = await findMergeBase(tx, repositoryId, ours, theirs);
      const o = await readVersion(tx, repositoryId, ours);
      const t = await readVersion(tx, repositoryId, theirs);
      const merge = mergeTrees({
        base: base.tree,
        ours: o.tree,
        theirs: t.tree,
        entries: new Map([...base.entries, ...entryObjectsOf(o, t)]),
      });
      expect(merge.conflicts.map((c) => c.id)).toEqual([`${p}/name`]);
      expect(merge.tree).toBeUndefined();
      await expectPlaybookError(applyResolutions(merge, [], registry), 'VALIDATION_FAILED');

      const input = {
        ref: 'main',
        ours,
        theirs,
        registry,
        author: author.actor,
        message: 'Accept the draft',
      };
      const unresolved = await expectPlaybookError(
        commitMerge(tx, scope, { ...input, resolutions: [] }),
        'MERGE_CONFLICTS',
      );
      expect(unresolved.details?.conflicts).toMatchObject([{ id: `${p}/name`, kind: 'field' }]);
      await expectPlaybookError(
        commitMerge(tx, scope, {
          ...input,
          resolutions: [
            { conflictId: `${p}/name`, choice: 'ours' },
            { conflictId: 'not-a-conflict', choice: 'theirs' },
          ],
        }),
        'VALIDATION_FAILED',
      );
      await expectPlaybookError(
        commitMerge(tx, scope, {
          ...input,
          resolutions: [{ conflictId: `${p}/name`, choice: 'edited', value: '' }],
        }),
        'VALIDATION_FAILED',
      );
      // Checked in the same transaction, so nothing written could have been rolled back.
      expect(await countRows(tx, repositoryId)).toEqual(before);
    });
    expect(await h.as(author, (tx) => countRows(tx, repositoryId))).toEqual(before);
    const owner = await h.owner.query<{ commit_id: string }>(
      `select commit_id from refs where repository_id = $1 and name = 'main'`,
      [repositoryId],
    );
    expect(owner.rows[0]!.commit_id).toBe(ours);
  });

  it('a merge commit records both parents and one provenance record per changed entry, attributed by side', async () => {
    const [p, q, w, v, r, y, z] = [id(), id(), id(), id(), id(), id(), id()];
    const repositoryId = await h.createRepository(author);
    const draftRef = draftName();
    const external = { kind: 'external' as const, title: 'Working capital survey' };

    const setup = await h.as(author, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const first = [
        principle(p, 'Cash before profit'),
        principle(q, 'Know your margin'),
        principle(w, 'Weekly rhythm', { rationale: 'r0' }),
        principle(v, 'Old idea'),
        principle(z, 'Review terms'),
      ];
      const c0 = await commitEntries(tx, scope, author.actor, first);
      await createRef(tx, scope, { name: 'main', commitId: c0.id });
      await createRef(tx, scope, { name: draftRef, commitId: c0.id, ownerUserId: author.userId });

      // ours: the author changes P's name and W's statement, adds Y and removes Z.
      const c1 = await commitEntries(
        tx,
        scope,
        author.actor,
        [
          principle(p, 'Cash first'),
          principle(q, 'Know your margin'),
          principle(w, 'Weekly rhythm', { rationale: 'r0', statement: 'Review every week.' }),
          principle(v, 'Old idea'),
          principle(y, 'Ours only'),
        ],
        [c0.id],
      );
      await moveRef(tx, { repositoryId, name: 'main', expected: c0.id, next: c1.id });
      return { scope, c0, c1 };
    });

    // theirs: a colleague's draft. d1 changes P, Q and Z; d2 changes W, adds R and removes V.
    const recordsD1: Record<string, Omit<EntryProvenance, 'entryId'>> = {
      [p]: { basis: 'industry-knowledge', sources: [external], ai: 'none' },
      [q]: {
        basis: 'assumption',
        sources: [external],
        ai: 'ai-proposed',
        aiCallId: randomUUID(),
        acceptedBy: colleague.userId,
      },
      [z]: { basis: 'verified-fact', sources: [external], ai: 'none' },
    };
    const recordsD2: Record<string, Omit<EntryProvenance, 'entryId'>> = {
      [w]: { basis: 'assumption', sources: [], ai: 'none' },
      [r]: { basis: 'expert-knowledge', sources: [external], ai: 'none' },
    };
    const theirs = await h.as(colleague, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const d1Entries = [
        principle(p, 'Cash comes first'),
        principle(q, 'Know your margin', { rationale: 'Margins hide cash.' }),
        principle(w, 'Weekly rhythm', { rationale: 'r0' }),
        principle(v, 'Old idea'),
        principle(z, 'Review terms', { rationale: 'Terms drift.' }),
      ];
      const d1 = await commitEntries(
        tx,
        scope,
        colleague.actor,
        d1Entries,
        [setup.c0.id],
        recordsD1,
      );
      const d2Entries = [
        ...d1Entries.filter((e) => e.id !== v && e.id !== w),
        principle(w, 'Weekly rhythm', { rationale: 'Habits beat heroics.' }),
        principle(r, 'Added in the draft'),
      ];
      const d2 = await commitEntries(tx, scope, colleague.actor, d2Entries, [d1.id], recordsD2);
      await moveRef(tx, { repositoryId, name: draftRef, expected: setup.c0.id, next: d2.id });
      return d2.id;
    });

    const out = await h.as(author, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      return commitMerge(tx, scope, {
        ref: 'main',
        ours: setup.c1.id,
        theirs,
        registry,
        author: author.actor,
        message: 'Accept the draft',
        resolutions: [
          { conflictId: `${p}/name`, choice: 'theirs' },
          {
            conflictId: z,
            choice: 'edited',
            value: principle(z, 'Review terms quarterly'),
          },
        ],
      });
    });

    expect(out.commit.parents).toEqual([setup.c1.id, theirs]);
    expect(out.commit.kind).toBe('merge');
    expect(out.commit.author).toEqual(author.actor);
    expect(out.merge.conflicts.map((c) => [c.id, c.kind])).toEqual(
      [
        [`${p}/name`, 'field'],
        [z, 'delete-modify'],
      ].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    );

    const stored = await h.as(author, async (tx) => {
      const commit = await readCommit(tx, repositoryId, out.commit.id);
      const tree = await readTreeAt(tx, repositoryId, out.commit.id);
      const oursTree = await readTreeAt(tx, repositoryId, setup.c1.id);
      const ref = await readRef(tx, repositoryId, 'main');
      return { commit, tree, oursTree, ref };
    });
    expect(stored.ref.commitId).toBe(out.commit.id);
    expect(stored.commit).toEqual(out.commit);
    expect(Object.keys(stored.tree.entries).sort()).toEqual([p, q, r, w, y, z].sort());

    const changed = changedEntryIds(stored.tree, stored.oursTree).sort();
    expect(changed).toEqual([p, q, r, w, z].sort());
    const byEntry = new Map(stored.commit.provenance.map((x) => [x.entryId, x]));
    expect(stored.commit.provenance).toHaveLength(changed.length);
    // Taken from the draft: copied from the draft version that last changed the entry.
    expect(byEntry.get(q)).toEqual({ entryId: q, ...recordsD1[q] });
    expect(byEntry.get(w)).toEqual({ entryId: w, ...recordsD2[w] });
    expect(byEntry.get(r)).toEqual({ entryId: r, ...recordsD2[r] });
    // Resolved: a new record for the person who resolved it, ai none, the chosen side's basis.
    expect(byEntry.get(p)).toEqual({
      entryId: p,
      basis: 'industry-knowledge',
      sources: [external],
      ai: 'none',
    });
    expect(byEntry.get(z)).toEqual({
      entryId: z,
      basis: 'verified-fact',
      sources: [external],
      ai: 'none',
    });
    // The field-level merge of W keeps both sides' changes.
    expect(out.entries[w]!.data).toMatchObject({
      statement: 'Review every week.',
      rationale: 'Habits beat heroics.',
    });
  });

  it('merges cleanly when nothing overlaps, and refuses when main has moved', async () => {
    const [p, q] = [id(), id()];
    const { repositoryId, ours, theirs } = await diverged(
      [[principle(p, 'Cash first'), principle(q, 'Know your margin')]],
      [[principle(p, 'Cash before profit'), principle(q, 'Know your margins well')]],
      [principle(p, 'Cash before profit'), principle(q, 'Know your margin')],
    );
    await h.as(author, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const before = await countRows(tx, repositoryId);
      await expectPlaybookError(
        commitMerge(tx, scope, {
          ref: 'main',
          ours: theirs,
          theirs: ours,
          registry,
          author: author.actor,
          message: 'Stale',
        }),
        'CONFLICT_STALE',
      );
      expect(await countRows(tx, repositoryId)).toEqual(before);
      const out = await commitMerge(tx, scope, {
        ref: 'main',
        ours,
        theirs,
        registry,
        author: author.actor,
        message: 'Accept the draft',
      });
      expect(out.merge.conflicts).toEqual([]);
      expect(out.entries[p]!.data.name).toBe('Cash first');
      expect(out.entries[q]!.data.name).toBe('Know your margins well');
      expect(out.commit.provenance.map((x) => x.entryId)).toEqual([q]);
      expect((await readRef(tx, repositoryId, 'main')).commitId).toBe(out.commit.id);
    });
  });

  it('uses a given base and kind for an update from source', async () => {
    const [p] = [id()];
    const { repositoryId, base, ours, theirs } = await diverged(
      [[principle(p, 'Cash first', { rationale: 'Ours' })]],
      [[principle(p, 'Cash before profit', { evidence: 'Theirs' })]],
      [principle(p, 'Cash before profit')],
    );
    const out = await h.as(author, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      return commitMerge(tx, scope, {
        ref: 'main',
        ours,
        theirs,
        base,
        kind: 'update-from-source',
        related: { releaseId: randomUUID() },
        registry,
        author: author.actor,
        message: 'Update from source',
      });
    });
    expect(out.commit.kind).toBe('update-from-source');
    expect(out.entries[p]!.data).toMatchObject({
      name: 'Cash first',
      rationale: 'Ours',
      evidence: 'Theirs',
    });
  });
});
