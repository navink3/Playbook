/**
 * What the fork service returns: C3 shapes for forks and updates from source, built from C8 rows.
 * Nothing here touches the database.
 */
import type {
  EntryProvenance,
  ForkSource,
  Licence,
  Resolution,
  UpdateDecision,
  UpdatePreview,
} from '@hub/contracts';
import type { schema } from '@hub/db';
import type { ReleaseSummary, RepositoryDetails, VersionSummary } from '../repositories/index.js';

export type ForkRepositoryRow = typeof schema.repositories.$inferSelect;
export type ForkReleaseRow = typeof schema.releases.$inferSelect;
export type ForkUpdateRow = typeof schema.forkUpdates.$inferSelect;
export type ForkAdoptionRow = typeof schema.forkAdoptions.$inferSelect;
export type LicenceAcceptanceRow = typeof schema.licenceAcceptances.$inferSelect;

/** The licence the forking organisation accepted, and who accepted it (C3 FORK_RULES licence). */
export interface LicenceAcceptance {
  licence: Licence;
  releaseId: string;
  acceptedBy: string;
  acceptedAt: string;
}

/** Where a fork came from, which release it is on, and whether an update is available. */
export interface ForkSourceDetails {
  forkRepositoryId: string;
  /** The release the fork was taken from (C3 ForkSource). */
  forkOf: ForkSource;
  /** The source repository. Null once the organisation can no longer see it. */
  repository: RepositoryDetails | null;
  /** The release the fork was taken from. Null once access is revoked. */
  forkedRelease: ReleaseSummary | null;
  /** The release the fork last took (C3 base-is-last-adopted-release). */
  currentReleaseId: string;
  /** That release in full. Null once access is revoked. */
  currentRelease: ReleaseSummary | null;
  /** The source's newest release. Null once access is revoked. */
  latestRelease: ReleaseSummary | null;
  /** Releases newer than the one last taken, oldest first. Empty once access is revoked. */
  newerReleases: ReleaseSummary[];
  /** True when the source has a newer release and the organisation can still see it. */
  updateAvailable: boolean;
  /** The update offered for the newest release: pass it to previewUpdate and applyUpdate. */
  pendingUpdateId: string | null;
  /** True once the organisation lost read access to the source (C3 FORK_RULES revocation). */
  accessRevoked: boolean;
  /** When the loss of access was first noticed. */
  accessRevokedAt: string | null;
  licence: LicenceAcceptance | null;
}

/** An incoming change (C3). */
export type IncomingChange = UpdatePreview['incoming'][number];

/**
 * An incoming change as previewed, with the automations that accepting it would send back to
 * draft (C9 UpdatePreview affectsAutomations, change request 031 C).
 */
export type PreviewedChange = IncomingChange & { affectsAutomations: string[] };

/** C3 UpdatePreview, with the id to apply it by and plain-language sentences for the screen. */
export interface ForkUpdatePreview extends UpdatePreview {
  incoming: PreviewedChange[];
  /** The fork_updates row this preview is recorded as. */
  updateId: string;
  /** The fork's main version the preview was made against; pass it to applyUpdate. */
  forkVersionId: string;
  /** Plain-language sentences, one per incoming change (describeChanges). */
  summary: string[];
}

/** An update offered to, previewed by, or applied to a fork, with the company's decisions. */
export interface ForkUpdate {
  id: string;
  forkRepositoryId: string;
  fromReleaseId: string;
  toReleaseId: string;
  /** previewed: offered and not yet applied. abandoned: replaced by another update. */
  status: 'previewed' | 'applied' | 'abandoned';
  decisions: UpdateDecision[];
  resolutions: Resolution[];
  /** The version the update was applied as. */
  resultVersionId: string | null;
  createdBy: string;
  createdAt: string;
  appliedAt: string | null;
}

/** What applying an update did. */
export interface AppliedUpdate {
  updateId: string;
  /** The new main version of the fork, with both parents: the fork's version and the release. */
  version: VersionSummary;
  fromRelease: { id: string; version: string };
  toRelease: { id: string; version: string };
  /** Incoming changes taken, and those declined (the fork keeps its own version). */
  accepted: string[];
  declined: string[];
  /** Entries added or changed in the fork by the update. */
  changedEntryIds: string[];
  /** Entries the update removed from the fork. */
  removedEntryIds: string[];
  /** Plain-language sentences: what changed in the fork. */
  summary: string[];
  provenance: EntryProvenance[];
}

/** Adoption as the source's owner sees it: that a company forked, and which release it is on. */
export interface Adoption {
  forkOrgId: string;
  forkedReleaseId: string;
  currentReleaseId: string;
  updatedAt: string;
}

export function iso(value: string): string {
  return new Date(value).toISOString();
}

export function toReleaseSummary(row: ForkReleaseRow): ReleaseSummary {
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    version: row.version,
    commitId: row.commitId,
    notes: row.notes,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
  };
}

export function toForkUpdate(row: ForkUpdateRow): ForkUpdate {
  return {
    id: row.id,
    forkRepositoryId: row.forkRepositoryId,
    fromReleaseId: row.fromReleaseId,
    toReleaseId: row.toReleaseId,
    status: row.status,
    decisions: row.decisions,
    resolutions: row.resolutions,
    resultVersionId: row.resultCommitId,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
    appliedAt: row.appliedAt ? iso(row.appliedAt) : null,
  };
}
