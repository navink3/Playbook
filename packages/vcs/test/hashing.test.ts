import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { HASH_DOMAINS } from '@hub/contracts';
import { describe, expect, it } from 'vitest';
import {
  CanonicalJsonError,
  canonicalize,
  hashCommit,
  hashEntry,
  hashObject,
  hashTree,
  identityPreimage,
  isHash,
} from '../src/index.js';

/** Rebuilds every object with its keys in a random order. */
function shuffleKeys(value: unknown, random: () => number): unknown {
  if (Array.isArray(value)) return value.map((v) => shuffleKeys(v, random));
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    for (let i = keys.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [keys[i], keys[j]] = [keys[j]!, keys[i]!];
    }
    const out: Record<string, unknown> = {};
    for (const k of keys)
      Object.defineProperty(out, k, {
        value: shuffleKeys((value as Record<string, unknown>)[k], random),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    return out;
  }
  return value;
}

const json = fc.jsonValue({ maxDepth: 4 });

describe('hashing', () => {
  it('acceptance 1: identical content has the same identity whatever the key order; different domains never collide', () => {
    fc.assert(
      fc.property(json, fc.integer(), (value, seed) => {
        let s = seed;
        const random = () => {
          s = (s * 1103515245 + 12345) & 0x7fffffff;
          return s / 0x80000000;
        };
        const shuffled = shuffleKeys(value, random);
        expect(canonicalize(shuffled)).toBe(canonicalize(value));
        const domains = ['entry', 'tree', 'commit'] as const;
        const ids = domains.map((d) => hashObject(d, value));
        expect(domains.map((d) => hashObject(d, shuffled))).toEqual(ids);
        expect(new Set(ids).size).toBe(3);
        for (const id of ids) expect(isHash(id)).toBe(true);
      }),
      { numRuns: 500 },
    );

    // Named cases.
    const a = {
      id: 'e1',
      typeId: 'playbook.step',
      typeVersion: 1,
      data: { b: [1, { y: 2, x: 1 }], a: 'x' },
    };
    const b = {
      data: { a: 'x', b: [1, { x: 1, y: 2 }] },
      typeVersion: 1,
      typeId: 'playbook.step',
      id: 'e1',
    };
    expect(hashEntry(a)).toBe(hashEntry(b));
    expect(hashEntry(a)).not.toBe(hashEntry({ ...a, typeVersion: 2 }));
    expect(hashEntry(a)).not.toBe(hashObject('tree', a));
    expect(hashTree({ entries: { x: 'y' } })).not.toBe(
      hashObject('entry', { entries: { x: 'y' } }),
    );
    // Optional properties that are absent or undefined have one identity.
    expect(hashObject('commit', { a: 1, b: undefined })).toBe(hashObject('commit', { a: 1 }));
  });

  it('hashes the domain tag, a newline and the canonical JSON with SHA-256', () => {
    const value = { b: 1, a: [true, null] };
    expect(identityPreimage('entry', value)).toBe(`${HASH_DOMAINS.entry}\n{"a":[true,null],"b":1}`);
    const expected = createHash('sha256')
      .update(`${HASH_DOMAINS.tree}\n{"a":[true,null],"b":1}`)
      .digest('hex');
    expect(hashObject('tree', value)).toBe(expected);
    const body = {
      tree: 'a'.repeat(64),
      parents: [],
      author: { kind: 'user' as const, id: 'u', orgId: 'o' },
      message: 'First',
      createdAt: '2026-11-20T00:00:00.000Z',
      kind: 'initial' as const,
      provenance: [],
    };
    expect(hashCommit(body)).toBe(hashObject('commit', body));
    expect(isHash(hashCommit(body))).toBe(true);
    expect(isHash('A'.repeat(64))).toBe(false);
  });

  it('serialises numbers as RFC 8785 requires (appendix B)', () => {
    const cases: [string, string][] = [
      ['0000000000000000', '0'],
      ['8000000000000000', '0'],
      ['0000000000000001', '5e-324'],
      ['8000000000000001', '-5e-324'],
      ['7fefffffffffffff', '1.7976931348623157e+308'],
      ['ffefffffffffffff', '-1.7976931348623157e+308'],
      ['4340000000000000', '9007199254740992'],
      ['c340000000000000', '-9007199254740992'],
      ['4430000000000000', '295147905179352830000'],
      ['44b52d02c7e14af5', '9.999999999999997e+22'],
      ['44b52d02c7e14af6', '1e+23'],
      ['44b52d02c7e14af7', '1.0000000000000001e+23'],
      ['444b1ae4d6e2ef4e', '999999999999999700000'],
      ['444b1ae4d6e2ef4f', '999999999999999900000'],
      ['444b1ae4d6e2ef50', '1e+21'],
      ['3eb0c6f7a0b5ed8c', '9.999999999999997e-7'],
      ['3eb0c6f7a0b5ed8d', '0.000001'],
      ['41b3de4355555553', '333333333.3333332'],
      ['41b3de4355555554', '333333333.33333325'],
      ['41b3de4355555555', '333333333.3333333'],
      ['41b3de4355555556', '333333333.3333334'],
      ['41b3de4355555557', '333333333.33333343'],
      ['becbf647612f3696', '-0.0000033333333333333333'],
      ['43143ff3c1cb0959', '1424953923781206.2'],
    ];
    const view = new DataView(new ArrayBuffer(8));
    for (const [bits, text] of cases) {
      view.setBigUint64(0, BigInt(`0x${bits}`));
      expect(canonicalize(view.getFloat64(0)), bits).toBe(text);
    }
  });

  it('matches the RFC 8785 worked examples for strings, literals and key order', () => {
    // The RFC texts, with each backslash doubled for a TypeScript string.
    const input =
      '{"numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],' +
      ' "string": "\\u20ac$\\u000F\\u000aA\'\\u0042\\u0022\\u005c\\\\\\"\\/",' +
      ' "literals": [null, true, false]}';
    expect(canonicalize(JSON.parse(input))).toBe(
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],' +
        '"string":"\u20ac$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}',
    );
    const sorting =
      '{"\\u20ac": "Euro Sign", "\\r": "Carriage Return",' +
      ' "\\ufb33": "Hebrew Letter Dalet With Dagesh", "1": "One",' +
      ' "\\ud83d\\ude00": "Emoji: Grinning Face", "\\u0080": "Control",' +
      ' "\\u00f6": "Latin Small Letter O With Diaeresis"}';
    // Object.keys would put "1" first, so compare positions in the text itself.
    const names = ['\\r', '1', '\u0080', '\u00f6', '\u20ac', '\ud83d\ude00', '\ufb33'];
    const text = canonicalize(JSON.parse(sorting));
    const positions = names.map((n) => text.indexOf(`"${n}":`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('refuses values that are not I-JSON', () => {
    for (const bad of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '\ud800',
      { '\udc00': 1 },
      [undefined],
      () => 1,
      10n,
      new Date(0),
      Symbol('x'),
    ])
      expect(() => canonicalize(bad), String(typeof bad)).toThrow(CanonicalJsonError);
    expect(() => canonicalize({ a: { b: [1, Number.NaN] } })).toThrow('/a/b/1');
  });
});
