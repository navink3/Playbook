/**
 * Which version a read is at (`at`): "main" (the default), a version id, a release number such as
 * 1.2, or draft:<draftId>. Outside the owning organisation only releases can be read
 * (VISIBILITY_RULES releases-only), so "main" means the latest release there, and a repository with
 * no release has no version to read.
 */
import {
  HASH_PATTERN,
  PlaybookError,
  PATTERNS,
  compareReleaseVersions,
  parseReleaseVersion,
  validationError,
  type Actor,
} from '@playbook/contracts';
import type { Transaction } from '@playbook/db';
import { readCommit, readRef } from '@playbook/vcs';
import { isOutsider, readReleaseRows } from './load.js';
import { draftRefName, type ReleaseRow, type RepositoryRow } from './model.js';

const HASH = new RegExp(HASH_PATTERN);
const UUID = new RegExp(PATTERNS.uuid);

export interface ResolvedVersion {
  commitId: string;
  /** The release at this version, when it is one. */
  release: ReleaseRow | null;
  /** The ref it was read through, for main and drafts. */
  refName?: string;
}

function badSelector(field: string): PlaybookError {
  return validationError([
    {
      field,
      code: 'invalid-format',
      message:
        'Choose a version: "main", a version id, a release number such as 1.2, or draft:<id>.',
    },
  ]);
}

/** Finds the release with this number (1.1 and 1.1.0 are the same). */
export function findRelease(releases: readonly ReleaseRow[], version: string): ReleaseRow | null {
  return releases.find((r) => compareReleaseVersions(r.version, version) === 0) ?? null;
}

/** Resolves a version selector for the actor. NOT_FOUND for anything the actor cannot read. */
export async function resolveVersion(
  tx: Transaction,
  actor: Actor,
  row: RepositoryRow,
  at: string | undefined,
  field = '/at',
): Promise<ResolvedVersion> {
  const outsider = isOutsider(actor, row);
  const releases = await readReleaseRows(tx, row.id);
  const releaseAt = (commitId: string) => releases.find((r) => r.commitId === commitId) ?? null;
  const selector = at ?? 'main';

  if (selector === 'main') {
    if (outsider) {
      const latest = releases[0];
      if (!latest) throw new PlaybookError('NOT_FOUND');
      return { commitId: latest.commitId, release: latest };
    }
    const ref = await readRef(tx, row.id, 'main');
    return { commitId: ref.commitId, release: releaseAt(ref.commitId), refName: 'main' };
  }
  if (selector.startsWith('draft:')) {
    const draftId = selector.slice('draft:'.length);
    if (!UUID.test(draftId)) throw badSelector(field);
    if (outsider) throw new PlaybookError('NOT_FOUND');
    const refName = draftRefName(draftId);
    const ref = await readRef(tx, row.id, refName);
    return { commitId: ref.commitId, release: releaseAt(ref.commitId), refName };
  }
  if (HASH.test(selector)) {
    const commit = await readCommit(tx, row.id, selector);
    return { commitId: commit.id, release: releaseAt(commit.id) };
  }
  if (parseReleaseVersion(selector)) {
    const release = findRelease(releases, selector);
    if (!release) throw new PlaybookError('NOT_FOUND');
    return { commitId: release.commitId, release };
  }
  throw badSelector(field);
}
