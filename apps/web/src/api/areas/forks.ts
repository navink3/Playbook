/** Forks and updates from source (C9) to core/forks (WP-14). */
import type { ReleaseSummary } from '@hub/core';
import { applyUpdate, forkRepository, getForkSource, previewUpdate } from '@hub/core';
import { operations } from '../types';
import { wireRelease, wireRepository, wireVersion } from './convert';

const releaseOrNull = (release: ReleaseSummary | null) => (release ? wireRelease(release) : null);

export const forkOperations = operations({
  forkRepository: {
    handle: async ({ db, actor, path, body, options }) =>
      wireRepository(
        await forkRepository(db, actor, { ...body, repositoryId: path.repositoryId }, options),
      ),
  },

  getForkSource: {
    handle: async ({ db, actor, path, options }) => {
      const source = await getForkSource(db, actor, { repositoryId: path.repositoryId }, options);
      return {
        forkOf: source.forkOf,
        repository: source.repository ? wireRepository(source.repository) : null,
        forkedRelease: releaseOrNull(source.forkedRelease),
        currentReleaseId: source.currentReleaseId,
        currentRelease: releaseOrNull(source.currentRelease),
        latestRelease: releaseOrNull(source.latestRelease),
        newerReleases: source.newerReleases.map(wireRelease),
        updateAvailable: source.updateAvailable,
        pendingUpdateId: source.pendingUpdateId,
        accessRevoked: source.accessRevoked,
        accessRevokedAt: source.accessRevokedAt,
        licence: source.licence,
      };
    },
  },

  previewUpdate: {
    handle: async ({ db, actor, path, body, options }) => {
      const preview = await previewUpdate(
        db,
        actor,
        { ...body, repositoryId: path.repositoryId },
        options,
      );
      // C9 gives both releases in full; the preview names them by id and number.
      const source = await getForkSource(db, actor, { repositoryId: path.repositoryId }, options);
      const known = [source.currentRelease, source.latestRelease, ...source.newerReleases].filter(
        (r): r is ReleaseSummary => r !== null,
      );
      const full = (ref: { id: string; version: string }) => {
        const release = known.find((r) => r.id === ref.id);
        return release ? wireRelease(release) : ref;
      };
      return {
        ...preview,
        fromRelease: full(preview.fromRelease),
        toRelease: full(preview.toRelease),
      };
    },
  },

  applyUpdate: {
    handle: async ({ db, actor, path, body, options }) => {
      const applied = await applyUpdate(
        db,
        actor,
        { ...body, repositoryId: path.repositoryId },
        options,
      );
      return {
        ...wireVersion(applied.version, applied.summary),
        updateId: applied.updateId,
        accepted: applied.accepted,
        declined: applied.declined,
      };
    },
  },
});
