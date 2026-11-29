import fc from 'fast-check';
import type { Conflict, EntryObject, Resolution } from '@playbook/contracts';
import { describe, expect, it } from 'vitest';
import { agreedState, applyResolutions, hashEntry, mergeTrees } from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import {
  ADDED_IDS,
  FIELD_KEYS,
  IDS,
  applyEdit,
  card,
  entryData,
  entryEdit,
  fieldEdit,
  fieldValue,
  lookupOf,
  principle,
  registry,
  sideFrom,
  stateArb,
  treeOf,
  type EntryEdit,
  type FieldKey,
  type State,
} from './merge-fixtures.js';

const RUNS = 10_000;
const TIMEOUT = 300_000;

function merge(base: State, ours: State, theirs: State) {
  return mergeTrees({
    base: treeOf(base).tree,
    ours: treeOf(ours).tree,
    theirs: treeOf(theirs).tree,
    entries: lookupOf(base, ours, theirs),
  });
}

const same = (a: unknown, b: unknown) =>
  a === undefined || b === undefined ? a === b : JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------ non-overlapping changes

type Role = 'none' | 'ours' | 'theirs' | 'split';

interface Plan {
  base: State;
  ours: State;
  theirs: State;
  expected: State;
}

/** Edits to entries other than `skip`, each made on at most one side. */
function noise(base: State, skip: ReadonlySet<string>) {
  const ids = [...base.keys()].filter((id) => !skip.has(id));
  return fc
    .tuple(
      ...ids.map(() =>
        fc.tuple(fc.constantFrom<Role>('none', 'ours', 'theirs', 'split'), entryEdit),
      ),
    )
    .chain((rows) =>
      fc
        .tuple(
          ...rows.map(([role]) =>
            role === 'split'
              ? fc
                  .shuffledSubarray([...FIELD_KEYS])
                  .chain((mine) =>
                    fc.tuple(
                      fieldEdit(mine),
                      fieldEdit(FIELD_KEYS.filter((k) => !mine.includes(k))),
                    ),
                  )
              : fc.constant(null),
          ),
        )
        .map((splits) =>
          ids.map((id, i) => ({ id, role: rows[i]![0], edit: rows[i]![1], split: splits[i] })),
        ),
    );
}

function applyPlan(
  base: State,
  rows: {
    id: string;
    role: Role;
    edit: EntryEdit;
    split: [EntryEdit, EntryEdit] | null | undefined;
  }[],
  ours: State,
  theirs: State,
  expected: State,
) {
  for (const { id, role, edit, split } of rows) {
    const b = base.get(id)!;
    const set = (s: State, e: EntryObject | undefined) => (e ? s.set(id, e) : s.delete(id));
    if (role === 'ours') {
      set(ours, applyEdit(b, edit));
      set(expected, applyEdit(b, edit));
    } else if (role === 'theirs') {
      set(theirs, applyEdit(b, edit));
      set(expected, applyEdit(b, edit));
    } else if (role === 'split') {
      const [mine, yours] = split!;
      set(ours, applyEdit(b, mine));
      set(theirs, applyEdit(b, yours));
      set(expected, applyEdit(applyEdit(b, mine)!, yours));
    }
  }
}

const additions = (ids: string[]) =>
  fc
    .subarray(ids)
    .chain((chosen) => fc.tuple(...chosen.map((id) => entryData.map((data) => card(id, data)))));

const nonOverlapping: fc.Arbitrary<Plan> = stateArb.chain((base) =>
  fc
    .tuple(noise(base, new Set()), additions(ADDED_IDS[0]), additions(ADDED_IDS[1]))
    .map(([rows, oursAdded, theirsAdded]) => {
      const ours = new Map(base);
      const theirs = new Map(base);
      const expected = new Map(base);
      applyPlan(base, rows, ours, theirs, expected);
      for (const e of oursAdded) {
        ours.set(e.id, e);
        expected.set(e.id, e);
      }
      for (const e of theirsAdded) {
        theirs.set(e.id, e);
        expected.set(e.id, e);
      }
      return { base, ours, theirs, expected };
    }),
);

// ------------------------------------------------------------ overlapping changes

interface Overlap extends Plan {
  kind: Conflict['kind'];
  entryId: string;
  key?: FieldKey;
}

const differs = (a: EntryObject | undefined, b: EntryObject | undefined) =>
  (a ? hashEntry(a) : null) !== (b ? hashEntry(b) : null);

function withNoise(
  base: State,
  entryId: string,
  build: (ours: State, theirs: State, expected: State) => Omit<Overlap, keyof Plan>,
): fc.Arbitrary<Overlap> {
  return noise(base, new Set([entryId])).map((rows) => {
    const ours = new Map(base);
    const theirs = new Map(base);
    const expected = new Map(base);
    applyPlan(base, rows, ours, theirs, expected);
    return { base, ours, theirs, expected, ...build(ours, theirs, expected) };
  });
}

const nonEmptyState = stateArb.filter((s) => s.size > 0);

const fieldOverlap: fc.Arbitrary<Overlap> = nonEmptyState.chain((base) =>
  fc
    .tuple(fc.constantFrom(...base.keys()), fc.constantFrom(...FIELD_KEYS))
    .chain(([entryId, key]) => {
      const b = base.get(entryId)!;
      const bv = b.data[key];
      const others = FIELD_KEYS.filter((k) => k !== key);
      return fc
        .tuple(
          fc.option(fieldValue(key), { nil: undefined }),
          fc.option(fieldValue(key), { nil: undefined }),
          fc
            .shuffledSubarray(others)
            .chain((mine) =>
              fc.tuple(fieldEdit(mine), fieldEdit(others.filter((k) => !mine.includes(k)))),
            ),
        )
        .filter(([vo, vt]) => !same(vo, vt) && !same(vo, bv) && !same(vt, bv))
        .chain(([vo, vt, [mine, yours]]) =>
          withNoise(base, entryId, (ours, theirs) => {
            const withValue = (e: EntryObject, v: unknown) => {
              const data = { ...e.data };
              if (v === undefined) delete data[key];
              else data[key] = v;
              return card(e.id, data, e.typeVersion);
            };
            ours.set(entryId, withValue(applyEdit(b, mine)!, vo));
            theirs.set(entryId, withValue(applyEdit(b, yours)!, vt));
            return { kind: 'field', entryId, key };
          }),
        );
    }),
);

const changedEdit = (b: EntryObject) =>
  fc
    .oneof(
      fieldEdit(FIELD_KEYS),
      fc
        .tuple(fieldEdit(FIELD_KEYS), fc.constantFrom(1, 2, 3))
        .map(([e, typeVersion]) => ({ ...e, typeVersion })),
    )
    .map((edit) => applyEdit(b, edit)!)
    .filter((e) => differs(e, b));

const deleteModify: fc.Arbitrary<Overlap> = nonEmptyState.chain((base) =>
  fc.tuple(fc.constantFrom(...base.keys()), fc.boolean()).chain(([entryId, oursRemoves]) =>
    changedEdit(base.get(entryId)!).chain((modified) =>
      withNoise(base, entryId, (ours, theirs) => {
        (oursRemoves ? ours : theirs).delete(entryId);
        (oursRemoves ? theirs : ours).set(entryId, modified);
        return { kind: 'delete-modify', entryId };
      }),
    ),
  ),
);

const typeVersion: fc.Arbitrary<Overlap> = nonEmptyState.chain((base) =>
  fc.constantFrom(...base.keys()).chain((entryId) => {
    const b = base.get(entryId)!;
    return fc
      .tuple(
        fieldEdit(FIELD_KEYS),
        fieldEdit(FIELD_KEYS),
        fc.constantFrom(1, 2, 3),
        fc.constantFrom(1, 2, 3),
      )
      .map(([eo, et, vo, vt]) => [
        applyEdit(b, { ...eo, typeVersion: vo })!,
        applyEdit(b, { ...et, typeVersion: vt })!,
      ])
      .filter(([o, t]) => o!.typeVersion !== t!.typeVersion && differs(o, b) && differs(t, b))
      .chain(([o, t]) =>
        withNoise(base, entryId, (ours, theirs) => {
          ours.set(entryId, o!);
          theirs.set(entryId, t!);
          return { kind: 'type-version', entryId };
        }),
      );
  }),
);

const addAdd: fc.Arbitrary<Overlap> = stateArb.chain((base) => {
  const free = [...IDS, ...ADDED_IDS[0]].filter((id) => !base.has(id));
  return fc
    .tuple(
      fc.constantFrom(...free),
      fc.tuple(entryData, fc.constantFrom(1, 2)),
      fc.tuple(entryData, fc.constantFrom(1, 2)),
    )
    .map(([entryId, [od, ov], [td, tv]]) => [card(entryId, od, ov), card(entryId, td, tv)] as const)
    .filter(([o, t]) => differs(o, t))
    .chain(([o, t]) =>
      withNoise(base, o.id, (ours, theirs) => {
        ours.set(o.id, o);
        theirs.set(t.id, t);
        return { kind: 'add-add', entryId: o.id };
      }),
    );
});

const overlapping = fc.oneof(fieldOverlap, deleteModify, typeVersion, addAdd);

describe('mergeTrees', () => {
  it(
    'acceptance 1: merge(base, a, base) equals a, and merge(base, base, b) equals b, with no conflicts',
    () => {
      fc.assert(
        fc.property(
          stateArb.chain((base) => fc.tuple(fc.constant(base), sideFrom(base))),
          ([base, side]) => {
            const left = merge(base, side, base);
            expect(left.conflicts).toEqual([]);
            expect(left.tree).toEqual(treeOf(side).tree);
            const right = merge(base, base, side);
            expect(right.conflicts).toEqual([]);
            expect(right.tree).toEqual(treeOf(side).tree);
          },
        ),
        { numRuns: RUNS },
      );
    },
    TIMEOUT,
  );

  it(
    'acceptance 2: non-overlapping changes from both sides all survive in the merged tree',
    () => {
      fc.assert(
        fc.property(nonOverlapping, ({ base, ours, theirs, expected }) => {
          const result = merge(base, ours, theirs);
          expect(result.conflicts).toEqual([]);
          expect(result.tree).toEqual(treeOf(expected).tree);
        }),
        { numRuns: RUNS },
      );
    },
    TIMEOUT,
  );

  it(
    'acceptance 3: overlapping different changes always conflict, of the right kind, and the result holds neither value until resolved',
    () => {
      fc.assert(
        fc.property(overlapping, ({ base, ours, theirs, kind, entryId, key }) => {
          const result = merge(base, ours, theirs);
          expect(result.tree).toBeUndefined();
          expect(result.conflicts).toHaveLength(1);
          const conflict = result.conflicts[0]!;
          expect(conflict.kind).toBe(kind);
          expect(conflict.entryId).toBe(entryId);
          if (kind === 'field') {
            expect(conflict.id).toBe(`${entryId}/${key}`);
            expect(conflict.fieldPath).toBe(`/${key}`);
            expect(conflict.base).toEqual(base.get(entryId)!.data[key!]);
            expect(conflict.ours).toEqual(ours.get(entryId)!.data[key!]);
            expect(conflict.theirs).toEqual(theirs.get(entryId)!.data[key!]);
            expect(Object.hasOwn(result.merged[entryId]!.data, key!)).toBe(false);
            for (const change of result.applied)
              if (change.entryId === entryId)
                expect(change.fields.map((f) => f.path)).not.toContain(`/${key}`);
          } else {
            expect(conflict.id).toBe(entryId);
            expect(conflict.fieldPath).toBeUndefined();
            expect(result.merged[entryId]).toBeUndefined();
            expect(result.applied.map((c) => c.entryId)).not.toContain(entryId);
          }
        }),
        { numRuns: RUNS },
      );
    },
    TIMEOUT,
  );

  it('takes the same change made on both sides once', () => {
    const base: State = new Map([[IDS[0]!, card(IDS[0]!, { title: 'a', count: 1 })]]);
    const ours: State = new Map([[IDS[0]!, card(IDS[0]!, { title: 'b', count: 2 })]]);
    const theirs: State = new Map([[IDS[0]!, card(IDS[0]!, { title: 'b', count: 1 })]]);
    const result = merge(base, ours, theirs);
    expect(result.conflicts).toEqual([]);
    expect(result.merged[IDS[0]!]!.data).toEqual({ title: 'b', count: 2 });
    expect(result.applied).toEqual([]);
  });

  it('treats a list as one value: different edits to one list overlap', () => {
    const id = IDS[0]!;
    const base: State = new Map([[id, card(id, { tags: ['a', 'b', 'c'] })]]);
    const ours: State = new Map([[id, card(id, { tags: ['x', 'b', 'c'] })]]);
    const theirs: State = new Map([[id, card(id, { tags: ['a', 'b', 'y'] })]]);
    const result = merge(base, ours, theirs);
    expect(result.conflicts).toMatchObject([{ id: `${id}/tags`, kind: 'field' }]);
  });

  it('lists what it takes automatically relative to ours', () => {
    const [a, b, c] = IDS as [string, string, string];
    const base: State = new Map([
      [a, card(a, { title: 'A' })],
      [b, card(b, { title: 'B', notes: 'n' })],
    ]);
    const ours: State = new Map([
      [a, card(a, { title: 'A' })],
      [b, card(b, { title: 'B2', notes: 'n' })],
    ]);
    const theirs: State = new Map([
      [b, card(b, { title: 'B', notes: 'm' })],
      [c, card(c, { title: 'C' })],
    ]);
    const result = merge(base, ours, theirs);
    expect(result.conflicts).toEqual([]);
    expect(result.applied).toEqual([
      { entryId: a, typeId: 'test.card', title: 'A', change: 'removed', fields: [] },
      {
        entryId: b,
        typeId: 'test.card',
        title: 'B2',
        change: 'changed',
        fields: [{ path: '/notes', before: 'n', after: 'm' }],
      },
      { entryId: c, typeId: 'test.card', title: 'C', change: 'added', fields: [] },
    ]);
  });

  it('agreedState leaves every conflict absent', () => {
    const [a, b] = IDS as [string, string];
    const base: State = new Map([[a, card(a, { title: 'A', notes: 'n', count: 1 })]]);
    const ours: State = new Map([
      [a, card(a, { title: 'X', notes: 'n2', count: 1 })],
      [b, card(b, { title: 'same', count: 1 })],
    ]);
    const theirs: State = new Map([
      [a, card(a, { title: 'Y', notes: 'n', count: 2 })],
      [b, card(b, { title: 'same', count: 2 })],
    ]);
    const agreed = agreedState(merge(base, ours, theirs));
    const at = (id: string) => agreed.entries.get(agreed.tree.entries[id]!)!;
    expect(at(a).data).toEqual({ notes: 'n2', count: 2 });
    expect(at(b).data).toEqual({ title: 'same' });
  });
});

describe('applyResolutions', () => {
  const [p, q] = IDS as [string, string];
  const base: State = new Map([
    [p, principle(p, 'Cash before profit')],
    [q, principle(q, 'Know your margin')],
  ]);
  const ours: State = new Map([
    [p, principle(p, 'Cash first')],
    [q, principle(q, 'Know your margin', { rationale: 'Ours' })],
  ]);
  const theirs: State = new Map([[p, principle(p, 'Cash comes first')]]);
  const result = merge(base, ours, theirs);

  it('finds a field overlap and a delete-modify overlap', () => {
    expect(result.conflicts.map((c) => [c.id, c.kind])).toEqual([
      [`${p}/name`, 'field'],
      [q, 'delete-modify'],
    ]);
  });

  it('refuses a missing, unknown, repeated or incomplete resolution, listing each', async () => {
    const error = await expectPlaybookError(
      applyResolutions(
        result,
        [
          { conflictId: 'nothing', choice: 'ours' },
          { conflictId: `${p}/name`, choice: 'edited' },
        ],
        registry,
      ),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues?.map((i) => [i.field, i.code])).toEqual([
      ['/resolutions/0/conflictId', 'invalid-reference'],
      ['/resolutions/1/value', 'required'],
      ['/conflicts/0', 'required'],
      ['/conflicts/1', 'required'],
    ]);
    await expectPlaybookError(
      applyResolutions(
        result,
        [
          { conflictId: q, choice: 'ours' },
          { conflictId: q, choice: 'theirs' },
          { conflictId: `${p}/name`, choice: 'later' as Resolution['choice'] },
        ],
        registry,
      ),
      'VALIDATION_FAILED',
    );
  });

  it('applies ours, theirs and edited choices', async () => {
    const kept = await applyResolutions(
      result,
      [
        { conflictId: `${p}/name`, choice: 'edited', value: 'Cash, always first' },
        { conflictId: q, choice: 'theirs' },
      ],
      registry,
    );
    expect(Object.keys(kept.entries)).toEqual([p]);
    expect(kept.entries[p]!.data.name).toBe('Cash, always first');
    expect(kept.tree.entries[p]).toBe(hashEntry(kept.entries[p]!));

    const ourSide = await applyResolutions(
      result,
      [
        { conflictId: `${p}/name`, choice: 'theirs' },
        { conflictId: q, choice: 'ours' },
      ],
      registry,
    );
    expect(ourSide.entries[p]!.data.name).toBe('Cash comes first');
    expect(ourSide.entries[q]!.data.rationale).toBe('Ours');
  });

  it('validates every resulting entry against its type', async () => {
    const error = await expectPlaybookError(
      applyResolutions(
        result,
        [
          { conflictId: `${p}/name`, choice: 'edited', value: 42 },
          { conflictId: q, choice: 'ours' },
        ],
        registry,
      ),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues).toMatchObject([
      { field: `/entries/${p}/data/name`, code: 'wrong-type' },
    ]);
    expect(error.details?.issues?.[0]?.message).toMatch(/^An untitled entry \(Principle\): Name/);
  });

  it('refuses a merged reference to an entry the other side removed', async () => {
    const step = (id: string) => ({
      id,
      typeId: 'hub.step',
      typeVersion: 1,
      data: { name: 'List overdue invoices', instructions: 'Run the aged report.' },
    });
    const process = (steps: string[]) => ({
      id: IDS[2]!,
      typeId: 'hub.process',
      typeVersion: 1,
      data: {
        name: 'Weekly cash review',
        objective: 'Keep cash visible.',
        steps: steps.map((entryId) => ({ entryId })),
      },
    });
    const s = IDS[3]!;
    const b: State = new Map<string, EntryObject>([
      [IDS[2]!, process([])],
      [s, step(s)],
    ]);
    const o: State = new Map([[IDS[2]!, process([])]]);
    const t: State = new Map<string, EntryObject>([
      [IDS[2]!, process([s])],
      [s, step(s)],
    ]);
    const clean = merge(b, o, t);
    expect(clean.conflicts).toEqual([]);
    const error = await expectPlaybookError(
      applyResolutions(clean, [], registry),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues).toMatchObject([
      { field: `/entries/${IDS[2]}/data/steps/0`, code: 'invalid-reference' },
    ]);
  });
});
