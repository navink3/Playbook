/**
 * A relative STORAGE_LOCAL_ROOT is taken from Playbook's own folder, so programs started in
 * different folders (the web app in apps/web, the worker in apps/worker) keep files in the same
 * place. Before the fix it was taken from the starting folder.
 */
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveStorageRoot } from '../src/index.js';

const playbookFolder = resolve(import.meta.dirname, '..', '..', '..');

describe('one storage folder whichever program starts', () => {
  it('takes a relative root from Playbook folder, from any folder inside it', () => {
    const expected = join(playbookFolder, 'storage');
    for (const from of [
      playbookFolder,
      join(playbookFolder, 'apps', 'web'),
      join(playbookFolder, 'apps', 'worker'),
      join(playbookFolder, 'packages', 'core', 'src'),
    ])
      expect(resolveStorageRoot('./storage', from)).toBe(expected);
    expect(resolveStorageRoot(undefined, join(playbookFolder, 'apps', 'web'))).toBe(expected);
  });

  it('keeps an absolute root as it is', () => {
    expect(resolveStorageRoot('/srv/hub-files', join(playbookFolder, 'apps', 'web'))).toBe(
      '/srv/hub-files',
    );
  });
});
