import { describe, expect, it } from 'vitest';
import { SCREEN_AREAS, SCREENS } from '@playbook/contracts';
import { ENABLED_AREAS } from './enabled-areas';

describe('ENABLED_AREAS', () => {
  it('enables every area, so every screen is in the navigation', () => {
    expect([...ENABLED_AREAS].sort()).toEqual([...SCREEN_AREAS].sort());
  });

  it('names only areas that have screens', () => {
    const used = new Set<string>(SCREENS.map((s) => s.area));
    expect(SCREEN_AREAS.filter((area) => !used.has(area))).toEqual([]);
  });
});
