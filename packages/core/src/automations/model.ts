/**
 * Automations as the life-cycle services return them (C9 Automation, with what the screens need
 * besides), and one version of an automation's workflow from its history.
 */
import type {
  Actor,
  AutomationSpec,
  AutomationState,
  InvalidationReason,
  PausedReason,
  RunStatus,
} from '@hub/contracts';
import type { RunView } from '../runs/index.js';

/** A short view of a run, for an automation's latest test run. */
export interface RunSummary {
  id: string;
  mode: 'live' | 'test';
  status: RunStatus;
  specHash: string;
  queuedAt: string;
  endedAt?: string;
}

/** An automation (C9 Automation) as its organisation sees it. */
export interface AutomationView {
  id: string;
  name: string;
  state: AutomationState;
  /** Why it went back to draft, when it had been tested or approved ("Needs approval again"). */
  invalidatedReason?: InvalidationReason;
  /**
   * Why it is paused (change request 027): someone paused it, the person its runs act as may no
   * longer run it, or nobody switched it on. While the organisation's pause switch is on, an
   * automation that is switched on shows `organisation-paused`.
   */
  pausedReason?: PausedReason;
  /** The organisation's pause switch is on: no live run starts, whatever the automation's state. */
  organisationPaused: boolean;
  /** The repository holding its hub.automation entry: a fork or the Company Brain. */
  repositoryId: string;
  entryId: string;
  description?: string;
  /** The recipe it was built from, when there is one. */
  recipeEntryId?: string;
  /** The workflow as it stands in the repository's main version; absent if the entry was removed. */
  spec?: AutomationSpec;
  /** The version that holds the workflow as it stands (the repository's main version). */
  versionId: string;
  /** The hash of the workflow as it stands (C5 RunRecord.specHash). */
  specHash?: string;
  /** The version its latest test run ran, and that run. */
  testedVersionId?: string;
  lastTestRun?: RunSummary;
  /** The version that was approved: the one live runs execute. */
  approvedVersionId?: string;
  approvedSpecHash?: string;
  approvedBy?: string;
  approvedAt?: string;
  /** The person who switched it on; scheduled and event runs act as them. */
  activatedBy?: string;
  activatedAt?: string;
  /**
   * The workflow as it stands differs from the approved one. Live runs still execute only the
   * approved version; switching it on again needs a new test run and approval.
   */
  changedSinceApproval: boolean;
  /** Proposed by automation generation (WP-33) rather than built by hand. */
  generated: boolean;
  createdBy: Actor;
  /** Its most recent run, live or test. */
  lastRun?: RunView;
  createdAt: string;
  updatedAt: string;
}

/** One version of an automation's workflow, from the history of its entry. */
export interface AutomationVersion {
  versionId: string;
  author: Actor;
  message: string;
  createdAt: string;
  change: 'added' | 'changed' | 'removed';
  /** The workflow at this version; absent where the entry was removed. */
  spec?: AutomationSpec;
  specHash?: string;
  name?: string;
  /** This version's workflow is the approved one. */
  approved: boolean;
}
