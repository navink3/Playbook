import { sql } from 'drizzle-orm';
import type { Commit } from '@playbook/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createRef,
  listDraftChanges,
  moveRef,
  openRepository,
  putDraftChange,
  readRef,
  readVersion,
  removeDraftChange,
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

describe('drafts', () => {
  let h: Harness;
  let member: Member;

  beforeAll(async () => {
    h = await createHarness();
    member = await h.createMember();
  });
  afterAll(async () => {
    await h?.close();
  });

  const kept = entry({ title: 'Kept' });
  const dropped = entry({ title: 'Dropped' });

  /** A repository with main and one draft, both at a first version holding two entries. */
  async function setup(): Promise<{ repositoryId: string; draft: string; root: Commit }> {
    const repositoryId = await h.createRepository(member);
    const draft = draftName();
    const root = await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const root = await commitState(tx, scope, member.actor, [kept, dropped]);
      await createRef(tx, scope, { name: 'main', commitId: root.id });
      await createRef(tx, scope, { name: draft, commitId: root.id, ownerUserId: member.userId });
      return root;
    });
    return { repositoryId, draft, root };
  }

  it('puts, replaces, lists and removes unsaved changes', async () => {
    const { repositoryId, draft } = await setup();
    const added = entry({ title: 'New' });
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const base = { refName: draft, updatedBy: member.userId };
      await putDraftChange(tx, scope, {
        ...base,
        entryId: added.id,
        entry: added,
        provenance: provenanceFor(added.id),
      });
      const edited = { ...added, data: { title: 'New, edited' } };
      await putDraftChange(tx, scope, {
        ...base,
        entryId: added.id,
        entry: edited,
        provenance: provenanceFor(added.id),
      });
      await putDraftChange(tx, scope, { ...base, entryId: dropped.id, entry: null });
      const changes = await listDraftChanges(tx, repositoryId, draft);
      expect(changes).toHaveLength(2);
      expect(changes.find((c) => c.entryId === added.id)).toMatchObject({
        entry: edited,
        provenance: provenanceFor(added.id),
        updatedBy: member.userId,
      });
      expect(changes.find((c) => c.entryId === dropped.id)).toMatchObject({ entry: null });
      expect(await removeDraftChange(tx, repositoryId, draft, added.id)).toBe(true);
      expect(await removeDraftChange(tx, repositoryId, draft, added.id)).toBe(false);
      expect((await listDraftChanges(tx, repositoryId, draft)).map((c) => c.entryId)).toEqual([
        dropped.id,
      ]);
    });
  });

  it('refuses changes to anything but an existing draft, and mismatched changes', async () => {
    const { repositoryId, draft } = await setup();
    const e = entry();
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const change = { entryId: e.id, entry: e, updatedBy: member.userId };
      await expectPlaybookError(
        putDraftChange(tx, scope, { ...change, refName: 'main' }),
        'VALIDATION_FAILED',
      );
      await expectPlaybookError(
        putDraftChange(tx, scope, { ...change, refName: draftName() }),
        'NOT_FOUND',
      );
      await expectPlaybookError(
        putDraftChange(tx, scope, { ...change, refName: draft, entryId: 'another' }),
        'VALIDATION_FAILED',
      );
      await expectPlaybookError(
        putDraftChange(tx, scope, {
          ...change,
          refName: draft,
          provenance: provenanceFor('another'),
        }),
        'VALIDATION_FAILED',
      );
      await expectPlaybookError(
        putDraftChange(tx, scope, {
          ...change,
          refName: draft,
          entry: null,
          provenance: provenanceFor(e.id),
        }),
        'VALIDATION_FAILED',
      );
    });
  });

  it('saveDraft turns unsaved changes into a version on the draft', async () => {
    const { repositoryId, draft, root } = await setup();
    const added = entry({ title: 'Added' });
    const changedKept = { ...kept, data: { title: 'Kept, changed' } };
    const commit = await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const base = { refName: draft, updatedBy: member.userId };
      await putDraftChange(tx, scope, {
        ...base,
        entryId: added.id,
        entry: added,
        provenance: provenanceFor(added.id),
      });
      await putDraftChange(tx, scope, {
        ...base,
        entryId: kept.id,
        entry: changedKept,
        provenance: { ...provenanceFor(kept.id), basis: 'assumption' },
      });
      await putDraftChange(tx, scope, { ...base, entryId: dropped.id, entry: null });
      return saveDraft(tx, scope, {
        refName: draft,
        author: member.actor,
        message: 'Sharper pricing',
        isCompanyPrivate,
      });
    });
    expect(commit).toMatchObject({ parents: [root.id], kind: 'edit', message: 'Sharper pricing' });
    expect(commit.provenance.map((p) => p.entryId).sort()).toEqual([added.id, kept.id].sort());
    await h.as(member, async (tx) => {
      expect((await readRef(tx, repositoryId, draft)).commitId).toBe(commit.id);
      expect((await readRef(tx, repositoryId, 'main')).commitId).toBe(root.id);
      expect(await listDraftChanges(tx, repositoryId, draft)).toEqual([]);
      const version = await readVersion(tx, repositoryId, commit.id);
      expect(version.entries).toEqual({ [added.id]: added, [kept.id]: changedKept });
      // Nothing left to save.
      await expectPlaybookError(
        saveDraft(tx, await openRepository(tx, repositoryId), {
          refName: draft,
          author: member.actor,
          message: 'Again',
          isCompanyPrivate,
        }),
        'VALIDATION_FAILED',
      );
    });
  });

  it('saveDraft refuses an added or changed entry without provenance, keeping the changes', async () => {
    const { repositoryId, draft } = await setup();
    const added = entry({ title: 'No source' });
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      await putDraftChange(tx, scope, {
        refName: draft,
        updatedBy: member.userId,
        entryId: added.id,
        entry: added,
      });
    });
    const error = await expectPlaybookError(
      h.as(member, async (tx) =>
        saveDraft(tx, await openRepository(tx, repositoryId), {
          refName: draft,
          author: member.actor,
          message: 'Missing provenance',
          isCompanyPrivate,
        }),
      ),
      'VALIDATION_FAILED',
    );
    expect(error.field).toBe(`/changes/${added.id}/provenance`);
    const changes = await h.as(member, (tx) => listDraftChanges(tx, repositoryId, draft));
    expect(changes.map((c) => c.entryId)).toEqual([added.id]);
  });

  it('a save that loses a race gets CONFLICT_STALE and keeps its unsaved changes', async () => {
    const { repositoryId, draft, root } = await setup();
    const other = await h.as(member, async (tx) =>
      commitState(tx, await openRepository(tx, repositoryId), member.actor, [kept], [root.id]),
    );
    const added = entry({ title: 'Mine' });
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      await putDraftChange(tx, scope, {
        refName: draft,
        updatedBy: member.userId,
        entryId: added.id,
        entry: added,
        provenance: provenanceFor(added.id),
      });
    });

    // Another writer moves the draft and holds its transaction open while we save.
    let moved!: () => void;
    const otherMoved = new Promise<void>((resolve) => (moved = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const otherWriter = h.as(member, async (tx) => {
      await moveRef(tx, { repositoryId, name: draft, expected: root.id, next: other.id });
      moved();
      await gate;
    });
    await otherMoved;
    let reportPid!: (pid: number) => void;
    const pid = new Promise<number>((resolve) => (reportPid = resolve));
    const save = h
      .as(member, async (tx) => {
        const r = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        reportPid(r.rows[0]!.pid);
        return saveDraft(tx, await openRepository(tx, repositoryId), {
          refName: draft,
          author: member.actor,
          message: 'Mine',
          isCompanyPrivate,
        });
      })
      .then(
        () => 'saved',
        (e: unknown) => e,
      );
    try {
      const backend = await pid;
      for (let i = 0; i < 100; i++) {
        const r = await h.owner.query(`select 1 from pg_locks where pid = $1 and not granted`, [
          backend,
        ]);
        if (r.rowCount) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      release();
    }
    await otherWriter;
    expect(await save).toMatchObject({ name: 'PlaybookError', code: 'CONFLICT_STALE' });
    await h.as(member, async (tx) => {
      expect((await readRef(tx, repositoryId, draft)).commitId).toBe(other.id);
      const changes = await listDraftChanges(tx, repositoryId, draft);
      expect(changes.map((c) => c.entryId)).toEqual([added.id]);
    });
  });
});
