/**
 * Core shapes to C9 shapes, where the names differ: a release's version is `versionId` on the
 * wire, a repository's review rule is `requiredApprovals`, an entry carries its basis. Anything
 * else passes through and is tidied by `conform`.
 */
import type { Release } from '@hub/contracts';
import type {
  DraftDetails,
  EntryDetails,
  ListedEntry,
  ReleaseSummary,
  RepositoryDetails,
  VersionSummary,
} from '@hub/core';

/** C9 Release. */
export function wireRelease(release: ReleaseSummary | Release) {
  return {
    id: release.id,
    version: release.version,
    versionId: release.commitId,
    notes: release.notes,
    createdBy: release.createdBy,
    createdAt: release.createdAt,
  };
}

/** C9 Repository. */
export function wireRepository(repository: RepositoryDetails) {
  const {
    reviewPolicy,
    latestRelease,
    defaultBranch: _defaultBranch,
    containsPrivateClass: _containsPrivateClass,
    ...rest
  } = repository;
  return {
    ...rest,
    requiredApprovals: reviewPolicy.requiredApprovals,
    ...(latestRelease ? { latestRelease: wireRelease(latestRelease) } : {}),
  };
}

/** C9 Version. */
export function wireVersion(version: VersionSummary, summary?: string[]) {
  return { ...version, ...(summary ? { summary } : {}) };
}

/** C9 Entry from a listed entry: with withProvenance, its basis and its resolved sources. */
export function wireListedEntry(entry: ListedEntry) {
  const { provenance, ...rest } = entry;
  return { ...rest, ...(provenance ? { basis: provenance.basis } : {}) };
}

/** C9 Entry from getEntry: its basis and its sources resolved for the reader. */
export function wireEntry(entry: EntryDetails) {
  const { provenance, versionId, ...rest } = entry;
  return {
    ...rest,
    versionId,
    ...(provenance ? { basis: provenance.basis } : {}),
  };
}

/** C9 Draft. */
export function wireDraft(draft: DraftDetails & { entries?: unknown }) {
  const { refName: _refName, ...rest } = draft;
  return rest;
}
