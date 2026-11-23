/**
 * Plain words for the automation screens (WP-32), kept apart from the components so they can be
 * tested and checked for banned terms. Safe for client components. Step kinds are always shown
 * with STEP_KIND_LABELS, never their internal names.
 */
import {
  AUTOMATION_TRIGGER_EVENTS,
  STATUS_LABELS,
  STEP_KIND_LABELS,
  decisionFor,
  type Action,
  type AutomationState,
  type AutomationTriggerEvent,
  type InvalidationReason,
  type OrgRole,
  type PausedReason,
  type RunStatus,
  type RunTrigger,
  type StepKind,
  type StepRunStatus,
  type ValueKind,
} from '@hub/contracts';

/** The C7 actions the automation screens offer, by role. */
export const AUTOMATION_ACTIONS = {
  view: 'automation.view',
  edit: 'automation.edit',
  testRun: 'automation.test-run',
  approve: 'automation.approve',
  activate: 'automation.activate',
  pause: 'automation.pause',
  pauseAll: 'automation.pause-all',
  retire: 'automation.retire',
  run: 'automation.run-manual',
  decide: 'run.decide-approval',
} as const satisfies Record<string, Action>;

export type AutomationActionName = keyof typeof AUTOMATION_ACTIONS;

/**
 * Whether the role may take an automation action in its own organisation (C7 matrix). Approval's
 * "N" cell (never the author) counts as allowed here; the service refuses the author.
 */
export function automationAllows(role: OrgRole, action: AutomationActionName): boolean {
  const decision = decisionFor(AUTOMATION_ACTIONS[action], role);
  return decision === 'A' || decision === 'N';
}

/** The screen name of a step kind. */
export function stepKindLabel(kind: StepKind | string): string {
  return kind in STEP_KIND_LABELS ? STEP_KIND_LABELS[kind as StepKind] : 'Step';
}

/** One sentence on what a step of each kind does, for the editor's choice of kind. */
export const STEP_KIND_HINTS: Record<StepKind, string> = {
  'read-data': 'Reads a dataset, a Company Brain fact, a playbook setting or a connected app.',
  calculate: 'Works out a value with a formula over the inputs and earlier steps.',
  rule: 'Checks rules in order; the first that holds gives the result.',
  branch: 'Goes to a later step depending on conditions.',
  'ai-task': 'Asks AI for a typed result. Without AI connected the step fails.',
  approval: 'Waits until the people named approve, before the steps it covers.',
  report: 'Saves a report with its sources.',
  notify: 'Sends a message to people in the organisation.',
  email: 'Sends an email to members, or to outside addresses after an approval.',
  'connector-tool': 'Uses a tool of a connected app that automations may use.',
  'for-each': 'Repeats steps for each item in a list, up to a maximum.',
};

/** The kinds offered when adding a step, in the order of the C10 list. */
export const STEP_KIND_ORDER: readonly StepKind[] = [
  'read-data',
  'calculate',
  'rule',
  'branch',
  'ai-task',
  'approval',
  'report',
  'notify',
  'email',
  'connector-tool',
  'for-each',
];

export const VALUE_KIND_LABELS: Record<ValueKind, string> = {
  number: 'Number',
  quantity: 'Amount with a unit',
  text: 'Text',
  date: 'Date',
  boolean: 'Yes or no',
  table: 'Table',
  list: 'List',
  record: 'Record',
  document: 'Document',
};

export const ROLE_PLURALS: Record<OrgRole, string> = {
  owner: 'Owners',
  admin: 'Admins',
  approver: 'Approvers',
  editor: 'Editors',
  viewer: 'Viewers',
};

export const TRIGGER_KIND_LABELS = {
  manual: 'When someone starts it',
  schedule: 'On a schedule',
  event: 'When something happens in The Hub',
} as const;

export const EVENT_LABELS: Record<AutomationTriggerEvent, string> = {
  'dataset.updated': 'A dataset is updated',
  'update.adopted': 'An update from source is adopted',
  'brain.entry-changed': 'A Company Brain entry changes',
  'automation.run-succeeded': 'Another automation completes a run',
};

export const EVENT_OPTIONS = AUTOMATION_TRIGGER_EVENTS.map((event) => ({
  value: event,
  label: EVENT_LABELS[event],
}));

export const BINDING_LABELS = {
  constant: 'A fixed value',
  'run-input': 'Asked for when it runs',
  'brain-entry': 'A Company Brain fact',
  dataset: 'A dataset',
  'connector-tool': 'A connected app',
  parameter: 'A playbook setting',
  entry: 'A playbook entry',
  requirement: 'Something the playbook needs (linked when it is generated)',
} as const;

/** A state in screen words. */
export function stateLabel(state: AutomationState): string {
  return STATUS_LABELS.automation[state];
}

/** What a state means for the person looking at it, and what comes next. */
export const STATE_EXPLANATIONS: Record<AutomationState, string> = {
  draft: 'It cannot run yet. Run a test; once the test completes, it can be approved.',
  tested:
    'Its test run completed. Someone allowed to approve, who did not build it, can approve it now.',
  approved: 'It is approved. Switch it on to let it run.',
  active: 'It is switched on and runs as approved.',
  paused: 'It is paused and does not run until it is switched on again.',
  retired: 'It has been retired and never runs again.',
};

/** Why an automation went back to draft. */
export const INVALIDATION_LABELS: Record<InvalidationReason, string> = {
  edited: 'Its workflow was changed after it was tested or approved.',
  'source-updated': 'An update from source changed a playbook entry it is based on.',
  'connection-changed':
    'A connected app it uses was disconnected, or a tool it uses is no longer allowed.',
};

/** Why an automation is paused (change request 027). */
export const PAUSED_REASON_LABELS: Record<PausedReason, string> = {
  'by-person': 'Someone paused it.',
  'actor-not-allowed':
    'The person its scheduled and event runs act as has left the organisation or may no longer run it. Switch it on again to run as yourself.',
  'no-activator': 'Nobody is recorded as having switched it on. Switch it on again to run it.',
  'organisation-paused':
    "The organisation's automations are paused. It keeps its own state and runs again when they are resumed.",
};

/** A run's status in screen words. */
export function runStatusLabel(status: RunStatus): string {
  return STATUS_LABELS.run[status];
}

export const STEP_STATUS_LABELS: Record<StepRunStatus, string> = {
  pending: 'Waiting to try again',
  running: 'Running',
  'waiting-for-approval': 'Waiting for approval',
  succeeded: 'Completed',
  failed: 'Failed',
  skipped: 'Skipped',
  simulated: 'Simulated in a test run',
};

export const STEP_STATUS_TONES: Record<
  StepRunStatus,
  'neutral' | 'accent' | 'positive' | 'caution' | 'critical'
> = {
  pending: 'caution',
  running: 'accent',
  'waiting-for-approval': 'caution',
  succeeded: 'positive',
  failed: 'critical',
  skipped: 'neutral',
  simulated: 'neutral',
};

/** How a run was started. */
export function runTriggerText(trigger: RunTrigger, mode: 'live' | 'test'): string {
  if (mode === 'test' || trigger.kind === 'test') return 'Test run';
  switch (trigger.kind) {
    case 'manual':
      return 'Started by hand';
    case 'schedule':
      return 'On its schedule';
    case 'event':
      return trigger.event ? `When ${EVENT_LABELS[trigger.event].toLowerCase()}` : 'By an event';
  }
}

export const RUN_MODE_LABELS = { live: 'Live run', test: 'Test run' } as const;

/** How risky a step is, in words. */
export const RISK_TEXT = {
  read: 'Reads only',
  write: 'Writes inside The Hub',
  consequential: 'Has effects outside The Hub',
} as const;

/** A count with its noun, as in "1 step" and "3 steps". */
export function plural(count: number, noun: string, many = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : many}`;
}

/** A value from a run record as short plain text, for tables. */
export function valueText(value: unknown, depth = 0): string {
  if (value === null || value === undefined) return 'Nothing';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return value.toLocaleString('en-GB', { maximumFractionDigits: 6 });
  if (typeof value === 'string') return value === '' ? 'Empty text' : value;
  if (Array.isArray(value)) {
    if (value.length === 0) return 'An empty list';
    if (depth > 0) return plural(value.length, 'item');
    const shown = value.slice(0, 5).map((v) => valueText(v, depth + 1));
    return `${shown.join('; ')}${value.length > 5 ? `; and ${value.length - 5} more` : ''}`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.value === 'number' && typeof record.unit === 'string')
      return `${valueText(record.value)} ${record.unit}`;
    const entries = Object.entries(record).filter(([key]) => !key.startsWith('_'));
    if (entries.length === 0) return 'Nothing';
    if (depth > 0) return plural(entries.length, 'value');
    return entries.map(([key, v]) => `${key}: ${valueText(v, depth + 1)}`).join('; ');
  }
  return String(value);
}

/** A short form of a version id, for showing which version ran. */
export function shortVersion(versionId: string): string {
  return versionId.slice(0, 8);
}

/** A step of the life cycle a person takes on the automation's screen. */
export type LifecycleStep = 'approve' | 'activate' | 'pause' | 'retire';

/** What is confirmed once a step of the life cycle is done. */
export const LIFECYCLE_DONE: Record<LifecycleStep, string> = {
  approve: 'Approved. It can be switched on now.',
  activate: 'Switched on. It now runs as approved.',
  pause: 'Paused. It does not run until it is switched on.',
  retire: 'Retired. It never runs again.',
};
