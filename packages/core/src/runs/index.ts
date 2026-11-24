/**
 * Runs (C5 run record, C9 runs and approvals, WP-29): starting runs, the records the runner keeps
 * as it goes, approvals, schedules and event triggers, and the job queue behind them.
 *
 * Importing this module also has committed trigger events queued for the worker: it wraps the
 * notification delivery (core/notifications, imported first) with withAutomationTriggers.
 */
import { deliverEvents } from '../notifications/index.js';
import { setEventDelivery } from '../service/index.js';
import { withAutomationTriggers } from './triggers.js';

setEventDelivery(withAutomationTriggers(deliverEvents));

export {
  cancelAction,
  checkDailyLimit,
  continuationProblem,
  organisationPauseOf,
  organisationPaused,
  runAction,
  runnerIn,
  runsPerDayLimit,
  type AutomationResource,
  type OrganisationPause,
  type RunStop,
} from './checks.js';
export {
  MAX_APPROVAL_HOURS,
  checkApproval,
  finishRun,
  openRun,
  recordStep,
  requestApproval,
  startStep,
  type ApprovalState,
  type FinishRunInput,
  type OpenedRun,
  type RecordStepInput,
  type RequestApprovalInput,
  type StartStepInput,
  type StartedStep,
  type StepKey,
  type StepRecordFields,
} from './execution.js';
export {
  LOST_ACTOR_MESSAGE,
  runJobContext,
  stopRunForLostActor,
  stopRunAfterWorkerFailures,
  RUN_ABANDONED_MESSAGE,
  type RunJobContext,
} from './platform.js';
export {
  JOB_QUEUES,
  JOB_SCHEMA,
  jobQueue,
  removeSchedule,
  scheduleOf,
  sendJob,
  setSchedule,
  stopJobQueue,
  wakeRun,
  wakeRunAt,
  workJobs,
  type EventJob,
  type JobHandlers,
  type JobTry,
  type JobQueueOptions,
  type RunJob,
  type ScheduleJob,
  type TimerJob,
  type WorkOptions,
} from './queue.js';
export {
  FINISHED_RUN_STATUSES,
  SETTLED_STEP_STATUSES,
  allSteps,
  findStep,
  type ApprovalView,
  type RunForExecution,
  type RunView,
} from './rows.js';
export {
  cancelRun,
  decideApproval,
  getOrganisationAutomationsPause,
  getRun,
  listPendingApprovals,
  listRuns,
  pauseOrganisationAutomations,
  resumeOrganisationAutomations,
  syncAutomationSchedule,
  type DecideApprovalInput,
  type ListApprovalsInput,
  type ListRunsInput,
  type Page,
} from './services.js';
export { canonicalJson, isSpecShaped, readApprovedSpec, readSpecAt, specHash } from './spec.js';
export { startRun, type StartRunInput } from './start.js';
export { startScheduledRun, startTriggeredRuns, withAutomationTriggers } from './triggers.js';
