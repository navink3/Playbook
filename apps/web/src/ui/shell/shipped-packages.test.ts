import { describe, expect, it } from 'vitest';
import { SCREENS } from '@hub/contracts';
import { SHIPPED_PACKAGES } from './shipped-packages';

const owners: readonly `WP-${string}`[] = [...new Set(SCREENS.map((s) => s.owner))];

describe('SHIPPED_PACKAGES', () => {
  it('includes every package that owns a screen, so every screen is in the navigation', () => {
    expect(owners.length).toBeGreaterThan(0);
    expect(owners.filter((owner) => !SHIPPED_PACKAGES.includes(owner))).toEqual([]);
  });

  it('lists only packages that own a screen, besides WP-00 (the scaffold)', () => {
    const others = SHIPPED_PACKAGES.filter((owner) => owner !== 'WP-00');
    expect(others.filter((owner) => !owners.includes(owner))).toEqual([]);
  });
});
