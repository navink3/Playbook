/**
 * Review after Wave 3, finding 10: a relative STORAGE_LOCAL_ROOT is taken from the Hub's own
 * folder, so programs started in different folders (the web app in apps/web, the worker in
 * apps/worker) keep files in the same place. Before the fix it was taken from the starting folder.
 */
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveStorageRoot } from '../src/index.js';

const hubFolder = resolve(import.meta.dirname, '..', '..', '..');

describe('review finding 10: one storage folder whichever program starts', () => {
  it('takes a relative root from the Hub folder, from any folder inside it', () => {
    const expected = join(hubFolder, 'storage');
    for (const from of [
      hubFolder,
      join(hubFolder, 'apps', 'web'),
      join(hubFolder, 'apps', 'worker'),
      join(hubFolder, 'packages', 'core', 'src'),
    ])
      expect(resolveStorageRoot('./storage', from)).toBe(expected);
    expect(resolveStorageRoot(undefined, join(hubFolder, 'apps', 'web'))).toBe(expected);
  });

  it('keeps an absolute root as it is', () => {
    expect(resolveStorageRoot('/srv/hub-files', join(hubFolder, 'apps', 'web'))).toBe(
      '/srv/hub-files',
    );
  });
});
