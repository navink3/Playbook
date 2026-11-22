import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCREENS } from '@hub/contracts';
import { SHIPPED_PACKAGES } from './shipped-packages';

const workPackages = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'docs',
  'work-packages',
);

describe('SHIPPED_PACKAGES', () => {
  it('includes every finished package that owns a screen, so its screens are in the navigation', () => {
    const owners = [...new Set(SCREENS.map((s) => s.owner))];
    const finished = owners.filter((owner) => existsSync(join(workPackages, `${owner}.done.md`)));
    expect(finished.length).toBeGreaterThan(0);
    expect(finished.filter((owner) => !SHIPPED_PACKAGES.includes(owner))).toEqual([]);
  });

  it('lists only packages that have finished', () => {
    const unfinished = SHIPPED_PACKAGES.filter(
      (owner) => !existsSync(join(workPackages, `${owner}.done.md`)),
    );
    expect(unfinished).toEqual([]);
  });
});
