import fc from 'fast-check';
import type { EntryObject } from '@playbook/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  compareTrees,
  compareVersions,
  hashEntry,
  openRepository,
  tokenizeWords,
  wordDiff,
} from '../src/index.js';
import { createHarness, expectPlaybookError, type Harness, type Member } from './fixtures.js';
import {
  card,
  commitEntries,
  IDS,
  lookupOf,
  principle,
  registry,
  treeOf,
} from './merge-fixtures.js';

describe('compareTrees', () => {
  const [a, b, c, d] = IDS as [string, string, string, string];

  it('lists added, removed and changed entries per top-level field, sorted by entry id', () => {
    const before = new Map<string, EntryObject>([
      [a, card(a, { title: 'A', tags: ['x', 'y'], count: 1 })],
      [b, card(b, { title: 'B' })],
      [c, card(c, { title: 'C', body: '# One' })],
    ]);
    const after = new Map<string, EntryObject>([
      [a, card(a, { title: 'A', tags: ['x', 'z'], notes: 'new' })],
      [c, card(c, { title: 'C', body: '# One' }, 2)],
      [d, card(d, { title: 'D' })],
    ]);
    const changes = compareTrees(treeOf(before).tree, treeOf(after).tree, lookupOf(before, after));
    expect(changes).toEqual([
      {
        entryId: a,
        typeId: 'test.card',
        title: 'A',
        change: 'changed',
        fields: [
          { path: '/count', before: 1 },
          { path: '/notes', after: 'new' },
          { path: '/tags', before: ['x', 'y'], after: ['x', 'z'] },
        ],
      },
      { entryId: b, typeId: 'test.card', title: 'B', change: 'removed', fields: [] },
      {
        entryId: c,
        typeId: 'test.card',
        title: 'C',
        change: 'changed',
        fields: [],
        typeVersionChanged: { from: 1, to: 2 },
      },
      { entryId: d, typeId: 'test.card', title: 'D', change: 'added', fields: [] },
    ]);
  });

  it('treats an empty or missing tree as an empty version, and ignores key order in values', () => {
    const one = card(a, { title: 'A', notes: 'n' });
    expect(
      compareTrees(null, treeOf(new Map([[a, one]])).tree, lookupOf(new Map([[a, one]]))),
    ).toMatchObject([{ entryId: a, change: 'added' }]);
    const x = card(b, { body: { kind: 'doc', parts: [1, 2] } } as Record<string, unknown>);
    const y = card(b, { body: { parts: [1, 2], kind: 'doc' } } as Record<string, unknown>);
    expect(hashEntry(x)).toBe(hashEntry(y));
    expect(
      compareTrees(
        { entries: { [b]: hashEntry(x) } },
        { entries: { [b]: hashEntry(y) } },
        lookupOf(new Map([[b, x]])),
      ),
    ).toEqual([]);
  });

  it('refuses a tree whose entries were not supplied', () => {
    expect(() =>
      compareTrees(null, { entries: { [a]: hashEntry(card(a, {})) } }, new Map()),
    ).toThrow(expect.objectContaining({ code: 'INTERNAL' }));
  });
});

describe('wordDiff', () => {
  const join = (parts: { kind: string; text: string }[], keep: string) =>
    parts
      .filter((p) => p.kind === 'same' || p.kind === keep)
      .map((p) => p.text)
      .join('');

  it('marks the changed words only', () => {
    expect(wordDiff('The cat sat on the mat.', 'The dog sat on the mat!')).toEqual([
      { kind: 'same', text: 'The ' },
      { kind: 'removed', text: 'cat' },
      { kind: 'added', text: 'dog' },
      { kind: 'same', text: ' sat on the mat' },
      { kind: 'removed', text: '.' },
      { kind: 'added', text: '!' },
    ]);
    expect(wordDiff('', '')).toEqual([]);
    expect(wordDiff('same', 'same')).toEqual([{ kind: 'same', text: 'same' }]);
    expect(wordDiff('', 'new text')).toEqual([{ kind: 'added', text: 'new text' }]);
    expect(wordDiff("Don't re-price weekly", "Don't price weekly")).toEqual([
      { kind: 'same', text: "Don't " },
      { kind: 'removed', text: 're-price' },
      { kind: 'added', text: 'price' },
      { kind: 'same', text: ' weekly' },
    ]);
  });

  it('always rebuilds both texts exactly, for any text', () => {
    const text = fc.oneof(
      fc.string({ unit: 'grapheme', maxLength: 60 }),
      fc
        .array(fc.constantFrom('cash', 'margin', ' ', '\n\n', '# ', '- ', ',', '.', 'risk'), {
          maxLength: 40,
        })
        .map((t) => t.join('')),
    );
    fc.assert(
      fc.property(text, text, (before, after) => {
        expect(tokenizeWords(before).join('')).toBe(before);
        const parts = wordDiff(before, after);
        expect(join(parts, 'removed')).toBe(before);
        expect(join(parts, 'added')).toBe(after);
        for (let i = 1; i < parts.length; i++)
          expect(parts[i]!.kind === parts[i - 1]!.kind).toBe(false);
      }),
      { numRuns: 2_000 },
    );
  });

  it('stays exact on long, completely different texts', () => {
    const before = Array.from({ length: 4000 }, (_, i) => `alpha${i}`).join(' ');
    const after = Array.from({ length: 4000 }, (_, i) => `beta${i}`).join(' ');
    const parts = wordDiff(before, after);
    expect(join(parts, 'removed')).toBe(before);
    expect(join(parts, 'added')).toBe(after);
  });
});

describe('compareVersions', () => {
  let h: Harness;
  let member: Member;

  beforeAll(async () => {
    h = await createHarness();
    member = await h.createMember();
  });
  afterAll(async () => {
    await h?.close();
  });

  it('compares two versions with a plain-language summary', async () => {
    const repositoryId = await h.createRepository(member);
    const [p, q] = [IDS[0]!, IDS[1]!];
    const result = await h.as(member, async (tx) => {
      const scope = await openRepository(tx, repositoryId);
      const v1 = await commitEntries(tx, scope, member.actor, [
        principle(p, 'Cash before profit'),
        principle(q, 'Know your margin'),
      ]);
      const v2 = await commitEntries(
        tx,
        scope,
        member.actor,
        [principle(p, 'Cash before profit', { rationale: 'Cash pays wages.' })],
        [v1.id],
      );
      return {
        v1,
        v2,
        comparison: await compareVersions(tx, repositoryId, v1.id, v2.id, { registry }),
      };
    });
    expect(result.comparison).toEqual({
      from: result.v1.id,
      to: result.v2.id,
      changes: [
        {
          entryId: p,
          typeId: 'hub.principle',
          title: 'Cash before profit',
          change: 'changed',
          fields: [{ path: '/rationale', after: 'Cash pays wages.' }],
        },
        {
          entryId: q,
          typeId: 'hub.principle',
          title: 'Know your margin',
          change: 'removed',
          fields: [],
        },
      ],
      summary: [
        'Changed "Cash before profit" (Principle): Why it holds.',
        'Removed "Know your margin" (Principle).',
      ],
    });
    // A version the repository does not hold is not found.
    await h.as(member, (tx) =>
      expectPlaybookError(
        compareVersions(tx, repositoryId, result.v1.id, '0'.repeat(64), { registry }),
        'NOT_FOUND',
      ),
    );
  });
});
