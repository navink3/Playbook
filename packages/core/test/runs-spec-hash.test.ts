/**
 * Change request 027 D: RunRecord.specHash is "sha256:" and the SHA-256, in lowercase hex, of the
 * spec's canonical JSON (C5 SPEC_HASH_RULE). The expected hashes are worked out here by hand from
 * the canonical text, so the test fails if specHash drifts from the rule WP-29 and WP-31 share.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AutomationSpec } from '@hub/contracts';
import { canonicalJson, specHash } from '../src/index.js';

const sha256 = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

describe('C5 spec hash (change request 027 D)', () => {
  it('hashes the canonical JSON: keys sorted at every level, undefined members left out, no spaces', () => {
    const spec = {
      trigger: { kind: 'manual' },
      specVersion: 1,
      name: 'Margin',
      description: undefined,
      inputs: [],
      steps: [{ label: 'Total', kind: 'calculate', id: 'total', config: { expression: '1 + 2' } }],
    } as unknown as AutomationSpec;
    const canonical =
      '{"inputs":[],"name":"Margin","specVersion":1,"steps":[{"config":{"expression":"1 + 2"},"id":"total","kind":"calculate","label":"Total"}],"trigger":{"kind":"manual"}}';
    expect(canonicalJson(spec)).toBe(canonical);
    expect(specHash(spec)).toBe(sha256(canonical));
    expect(specHash(spec)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('the order keys were written in never changes the hash; arrays keep their order', () => {
    const a = { specVersion: 1, name: 'A', trigger: { kind: 'manual' }, inputs: [], steps: [] };
    const b = { steps: [], inputs: [], trigger: { kind: 'manual' }, name: 'A', specVersion: 1 };
    expect(specHash(a as AutomationSpec)).toBe(specHash(b as AutomationSpec));
    expect(canonicalJson([3, undefined, 1])).toBe('[3,null,1]');
    expect(canonicalJson({ é: 1, z: 2, Z: 3 })).toBe('{"Z":3,"z":2,"é":1}');
  });
});
