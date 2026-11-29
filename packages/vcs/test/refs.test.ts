import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Commit } from '@playbook/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createRef,
  deleteRef,
  listDraftChanges,
  listHistory,
  listRefs,
  moveRef,
  openRepository,
  putDraftChange,
  readCommit,
  readRef,
  refKindOf,
} from '../src/index.js';
import {
  commitState,
  createHarness,
  draftName,
  entry,
  expectPlaybookError,
  provenanceFor,
  type Harness,
  type Member,
} from './fixtures.js';

describe('refs', () => {
  let h: Harness;
  let member: Member;

  beforeAll(async () => {
    h = await createHarness();
    member = await h.createMember();
  });
  afterAll(async () => {
    await h?.close();
  });

  /** A repository whose main points at an initial commit. */
  async function repositoryWithMain(): Promise<{ repositoryId: string; root: Commit }> {
    const repositoryId = await h.createRepository(member);
    const root = await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const root = await commitState(tx, scope, member.actor, [entry({ title: 'First' })]);
      await createRef(tx, scope, { name: 'main', commitId: root.id });
      return root;
    });
    return { repositoryId, root };
  }

  async function childOf(repositoryId: string, parent: Commit, title: string): Promise<Commit> {
    return h.as(member, async (tx) =>
      commitState(
        tx,
        await openRepository(tx, repositoryId),
        member.actor,
        [entry({ title })],
        [parent.id],
      ),
    );
  }

  /** Waits until the backend with this process id is waiting for a lock. */
  async function waitForLockWait(pid: Promise<number>): Promise<void> {
    const backend = await pid;
    for (let i = 0; i < 100; i++) {
      const r = await h.owner.query(`select 1 from pg_locks where pid = $1 and not granted`, [
        backend,
      ]);
      if (r.rowCount) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('The second writer never waited for the first');
  }

  it('two writers move one ref: one succeeds, the other gets CONFLICT_STALE, nothing lost', async () => {
    const { repositoryId, root } = await repositoryWithMain();
    const ours = await childOf(repositoryId, root, 'Ours');
    const theirs = await childOf(repositoryId, root, 'Theirs');

    // Writer A moves main and holds its transaction open; writer B tries while A is in flight.
    let moved!: () => void;
    const aMoved = new Promise<void>((resolve) => (moved = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const writerA = h.as(member, async (tx) => {
      const ref = await moveRef(tx, {
        repositoryId,
        name: 'main',
        expected: root.id,
        next: ours.id,
      });
      moved();
      await gate;
      return ref;
    });
    await aMoved;
    let reportPid!: (pid: number) => void;
    const bPid = new Promise<number>((resolve) => (reportPid = resolve));
    const writerB = h.as(member, async (tx) => {
      const r = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      reportPid(r.rows[0]!.pid);
      return moveRef(tx, { repositoryId, name: 'main', expected: root.id, next: theirs.id });
    });
    const bOutcome = writerB.then(
      () => 'moved',
      (e: unknown) => e,
    );
    try {
      await waitForLockWait(bPid);
    } finally {
      release();
    }

    expect((await writerA).commitId).toBe(ours.id);
    expect(await bOutcome).toMatchObject({ name: 'PlaybookError', code: 'CONFLICT_STALE' });

    // Nothing lost: main holds A's version, B's version is still stored, and B can retry on top.
    await h.as(member, async (tx) => {
      expect((await readRef(tx, repositoryId, 'main')).commitId).toBe(ours.id);
      expect((await readCommit(tx, repositoryId, theirs.id)).id).toBe(theirs.id);
    });
    const merged = await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const both = await commitState(
        tx,
        scope,
        member.actor,
        [entry({ title: 'Both' })],
        [ours.id, theirs.id],
      );
      await moveRef(tx, { repositoryId, name: 'main', expected: ours.id, next: both.id });
      return both;
    });
    await h.as(member, async (tx) => {
      const history = await listHistory(tx, repositoryId, { ref: 'main' }, { mode: 'full' });
      expect(history.commits.map((c) => c.id).sort()).toEqual(
        [merged.id, ours.id, theirs.id, root.id].sort(),
      );
    });
  });

  it('many concurrent writers with the same expectation: exactly one moves the ref', async () => {
    const { repositoryId, root } = await repositoryWithMain();
    const children: Commit[] = [];
    for (let i = 0; i < 6; i++) children.push(await childOf(repositoryId, root, `Writer ${i}`));
    const outcomes = await Promise.allSettled(
      children.map((c) =>
        h.as(member, (tx) =>
          moveRef(tx, { repositoryId, name: 'main', expected: root.id, next: c.id }),
        ),
      ),
    );
    const won = outcomes.filter((o) => o.status === 'fulfilled');
    const lost = outcomes.filter((o) => o.status === 'rejected');
    expect(won).toHaveLength(1);
    for (const o of lost) expect(o.reason).toMatchObject({ code: 'CONFLICT_STALE' });
    const winner = (won[0] as PromiseFulfilledResult<{ commitId: string }>).value.commitId;
    await h.as(member, async (tx) => {
      expect((await readRef(tx, repositoryId, 'main')).commitId).toBe(winner);
    });
  });

  it('a ref name outside REF_NAME_PATTERN is refused', async () => {
    const { repositoryId, root } = await repositoryWithMain();
    const bad = [
      '',
      'Main',
      'main ',
      'master',
      'feature/new-pricing',
      'release/1.0',
      'refs/heads/main',
      'draft/not-a-uuid',
      `draft/${randomUUID()}/extra`,
      `drafts/${randomUUID()}`,
      'contribution/42',
      `draft/${randomUUID().toUpperCase()}`,
    ];
    for (const name of bad) {
      expect(() => refKindOf(name), name).toThrow();
      await h.as(member, async (tx) => {
        const scope = await openRepository(tx, repositoryId);
        await expectPlaybookError(
          createRef(tx, scope, { name, commitId: root.id }),
          'VALIDATION_FAILED',
        );
        await expectPlaybookError(
          moveRef(tx, { repositoryId, name, expected: root.id, next: root.id }),
          'VALIDATION_FAILED',
        );
        await expectPlaybookError(
          moveRef(tx, { repositoryId, name, expected: null, next: root.id }),
          'VALIDATION_FAILED',
        );
        await expectPlaybookError(deleteRef(tx, { repositoryId, name }), 'VALIDATION_FAILED');
      });
    }
    const names = (await h.as(member, (tx) => listRefs(tx, repositoryId))).map((r) => r.name);
    expect(names).toEqual(['main']);

    // The three allowed shapes are accepted with the right kind.
    const draft = draftName();
    const contribution = `contribution/${randomUUID()}`;
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const d = await createRef(tx, scope, {
        name: draft,
        commitId: root.id,
        ownerUserId: member.userId,
        title: 'Pricing ideas',
      });
      expect(d).toMatchObject({
        kind: 'draft',
        ownerUserId: member.userId,
        title: 'Pricing ideas',
      });
      const c = await moveRef(tx, {
        repositoryId,
        name: contribution,
        expected: null,
        next: root.id,
      });
      expect(c.kind).toBe('contribution');
      expect((await readRef(tx, repositoryId, 'main')).kind).toBe('main');
      expect((await listRefs(tx, repositoryId, { kind: 'draft' })).map((r) => r.name)).toEqual([
        draft,
      ]);
    });
  });

  it('create, move and delete follow compare-and-swap', async () => {
    const { repositoryId, root } = await repositoryWithMain();
    const next = await childOf(repositoryId, root, 'Next');
    const draft = draftName();
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      // Creating an existing ref is a stale write.
      await expectPlaybookError(
        createRef(tx, scope, { name: 'main', commitId: root.id }),
        'CONFLICT_STALE',
      );
      await expectPlaybookError(
        moveRef(tx, { repositoryId, name: 'main', expected: null, next: root.id }),
        'CONFLICT_STALE',
      );
      // A commit the repository does not hold cannot be pointed at.
      await expectPlaybookError(
        moveRef(tx, { repositoryId, name: 'main', expected: root.id, next: 'f'.repeat(64) }),
        'VALIDATION_FAILED',
      );
      await createRef(tx, scope, { name: draft, commitId: root.id, ownerUserId: member.userId });
      await putDraftChange(tx, scope, {
        refName: draft,
        entryId: root.id.slice(0, 8),
        entry: { id: root.id.slice(0, 8), typeId: 'playbook.principle', typeVersion: 1, data: {} },
        provenance: provenanceFor(root.id.slice(0, 8)),
        updatedBy: member.userId,
      });
      await moveRef(tx, { repositoryId, name: draft, expected: root.id, next: next.id });
      await expectPlaybookError(
        deleteRef(tx, { repositoryId, name: draft, expected: root.id }),
        'CONFLICT_STALE',
      );
      await expectPlaybookError(deleteRef(tx, { repositoryId, name: 'main' }), 'VALIDATION_FAILED');
      await deleteRef(tx, { repositoryId, name: draft, expected: next.id });
      await expectPlaybookError(readRef(tx, repositoryId, draft), 'NOT_FOUND');
      await expectPlaybookError(deleteRef(tx, { repositoryId, name: draft }), 'NOT_FOUND');
      await expectPlaybookError(listDraftChanges(tx, repositoryId, draft), 'NOT_FOUND');
    });
    const left = await h.owner.query(
      `select 1 from draft_changes where repository_id = $1 and ref_name = $2`,
      [repositoryId, draft],
    );
    expect(left.rowCount).toBe(0);
  });
});
