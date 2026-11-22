/**
 * Change requests 012 and 010 in @hub/vcs: re-attested provenance records (a version that changes
 * only an entry's provenance) in createCommit and saveDraft, and commitMerge's declined and
 * provenanceOf options for an update from source. Real PostgreSQL, as hub_app.
 */
import { randomUUID } from 'node:crypto';
import type { Commit, EntryProvenance } from '@hub/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  commitMerge,
  createCommit,
  createRef,
  currentProvenance,
  moveRef,
  openRepository,
  putDraftChange,
  readTreeAt,
  readVersion,
  sameAttestation,
  saveDraft,
} from '../src/index.js';
import { createHarness, draftName, expectHubError, type Harness, type Member } from './fixtures.js';
import { commitEntries, isCompanyPrivate, principle, registry } from './merge-fixtures.js';

const id = () => randomUUID();
const assumption = (entryId: string): EntryProvenance => ({
  entryId,
  basis: 'assumption',
  sources: [],
  ai: 'none',
});
const verified = (entryId: string, url = 'https://example.test/report'): EntryProvenance => ({
  entryId,
  basis: 'verified-fact',
  sources: [{ kind: 'external', title: 'Annual report', url }],
  ai: 'none',
});

describe('re-attested provenance (change request 012)', () => {
  let h: Harness;
  let member: Member;

  beforeAll(async () => {
    h = await createHarness();
    member = await h.createMember();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('sameAttestation compares basis, sources and AI involvement only', () => {
    const a = verified('x');
    expect(sameAttestation(a, { ...verified('x'), aiCallId: 'call' })).toBe(true);
    expect(sameAttestation(a, assumption('x'))).toBe(false);
    expect(sameAttestation(a, verified('x', 'https://example.test/other'))).toBe(false);
    expect(sameAttestation(a, { ...verified('x'), ai: 'ai-proposed' })).toBe(false);
  });

  it('createCommit accepts a new record for an unchanged entry, and refuses the same record again', async () => {
    const p = id();
    const repositoryId = await h.createRepository(member);
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const first = await commitEntries(tx, scope, member.actor, [principle(p, 'Cash first')], [], {
        [p]: { basis: 'assumption', sources: [], ai: 'none' },
      });
      const tree = (await readVersion(tx, repositoryId, first.id)).commit.tree;

      const confirm = await createCommit(tx, scope, {
        tree,
        parents: [first.id],
        author: member.actor,
        message: 'Confirmed',
        kind: 'edit',
        provenance: [verified(p)],
      });
      expect(confirm.tree).toBe(first.tree);
      expect(confirm.provenance).toEqual([verified(p)]);
      const behind = await currentProvenance(
        tx,
        repositoryId,
        confirm.id,
        new Map([[p, (await readTreeAt(tx, repositoryId, confirm.id)).entries[p]!]]),
      );
      expect(behind.get(p)).toEqual(verified(p));

      // The same record again says nothing new; a record for an entry not in the version is wrong.
      for (const record of [verified(p), verified(id())]) {
        const error = await expectHubError(
          createCommit(tx, scope, {
            tree,
            parents: [confirm.id],
            author: member.actor,
            message: 'Again',
            kind: 'edit',
            provenance: [record],
          }),
          'VALIDATION_FAILED',
        );
        expect(error.details?.issues).toEqual([
          expect.objectContaining({ field: '/provenance/0/entryId', code: 'invalid-reference' }),
        ]);
      }
    });
  });

  it('saveDraft saves a provenance-only change, and skips one that says nothing new', async () => {
    const p = id();
    const entry = principle(p, 'Cash first');
    const repositoryId = await h.createRepository(member);
    const draft = draftName();
    await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const first = await commitEntries(tx, scope, member.actor, [entry], [], {
        [p]: { basis: 'assumption', sources: [], ai: 'none' },
      });
      await createRef(tx, scope, { name: draft, commitId: first.id, ownerUserId: member.userId });

      // The same record as behind the content: nothing to save.
      await putDraftChange(tx, scope, {
        refName: draft,
        entryId: p,
        entry,
        provenance: assumption(p),
        updatedBy: member.userId,
      });
      await expectHubError(
        saveDraft(tx, scope, { refName: draft, author: member.actor, message: 'Nothing new' }),
        'VALIDATION_FAILED',
      );

      // New provenance for the same content: saved as a version with the same tree.
      await putDraftChange(tx, scope, {
        refName: draft,
        entryId: p,
        entry,
        provenance: verified(p),
        updatedBy: member.userId,
      });
      const saved: Commit = await saveDraft(tx, scope, {
        refName: draft,
        author: member.actor,
        message: 'Confirmed',
        isCompanyPrivate,
      });
      expect(saved.tree).toBe(first.tree);
      expect(saved.parents).toEqual([first.id]);
      expect(saved.provenance).toEqual([verified(p)]);
    });
  });
});

describe('commitMerge declined and provenanceOf (change request 010)', () => {
  let h: Harness;
  let author: Member;

  beforeAll(async () => {
    h = await createHarness();
    author = await h.createMember();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('a declined change keeps ours and raises no conflict; a taken change carries the given record', async () => {
    const [p, q, r] = [id(), id(), id()];
    const repositoryId = await h.createRepository(author);
    const draft = draftName();
    await h.as(author, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const base = await commitEntries(tx, scope, author.actor, [
        principle(p, 'Cash first'),
        principle(q, 'Know your margin'),
      ]);
      await createRef(tx, scope, { name: 'main', commitId: base.id });
      await createRef(tx, scope, { name: draft, commitId: base.id, ownerUserId: author.userId });
      // Ours changes p; theirs changes p (an overlap) and q, and adds r.
      const ours = await commitEntries(
        tx,
        scope,
        author.actor,
        [principle(p, 'Cash comes first'), principle(q, 'Know your margin')],
        [base.id],
      );
      await moveRef(tx, { repositoryId, name: 'main', expected: base.id, next: ours.id });
      const theirs = await commitEntries(
        tx,
        scope,
        author.actor,
        [
          principle(p, 'Cash before profit'),
          principle(q, 'Know your gross margin'),
          principle(r, 'Price for value'),
        ],
        [base.id],
      );

      // Declining p and q: no overlap left, and only r is taken, with the given record.
      const given = verified(r);
      const { commit } = await commitMerge(tx, scope, {
        ref: 'main',
        ours: ours.id,
        theirs: theirs.id,
        base: base.id,
        declined: [p, q],
        provenanceOf: (entryId) => (entryId === r ? given : undefined),
        registry,
        author: author.actor,
        message: 'Update from source',
        kind: 'update-from-source',
      });
      const merged = await readVersion(tx, repositoryId, commit.id);
      expect(merged.entries[p]?.data.name).toBe('Cash comes first');
      expect(merged.entries[q]?.data.name).toBe('Know your margin');
      expect(merged.entries[r]?.data.name).toBe('Price for value');
      expect(commit.parents).toEqual([ours.id, theirs.id]);
      expect(commit.provenance).toEqual([given]);
    });
  });

  it('without declined, the same overlap is a conflict (defaults unchanged)', async () => {
    const p = id();
    const repositoryId = await h.createRepository(author);
    await h.as(author, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const base = await commitEntries(tx, scope, author.actor, [principle(p, 'Cash first')]);
      await createRef(tx, scope, { name: 'main', commitId: base.id });
      const ours = await commitEntries(
        tx,
        scope,
        author.actor,
        [principle(p, 'Cash comes first')],
        [base.id],
      );
      await moveRef(tx, { repositoryId, name: 'main', expected: base.id, next: ours.id });
      const theirs = await commitEntries(
        tx,
        scope,
        author.actor,
        [principle(p, 'Cash before profit')],
        [base.id],
      );
      await expectHubError(
        commitMerge(tx, scope, {
          ref: 'main',
          ours: ours.id,
          theirs: theirs.id,
          registry,
          author: author.actor,
          message: 'Merge',
        }),
        'MERGE_CONFLICTS',
      );
    });
  });
});
