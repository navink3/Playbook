/**
 * C5 Automation spec, lifecycle, run record and step executor interface.
 * The JSON Schema in automation/spec.schema.json is normative for the spec's shape; these types
 * mirror it. Ordering and safety rules are listed in AUTOMATION_RULES and enforced by WP-26.
 */
import type { FieldDefinition } from './ontology.js';
import type { OrgRole } from './permissions.js';
import type { Actor, SourceRef } from './provenance.js';
import type { RiskClass } from './connectors.js';

export const CONTRACT_VERSION_AUTOMATION = '1.1.0';

export const STEP_KINDS = [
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
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export const VALUE_KINDS = [
  'number',
  'quantity',
  'text',
  'date',
  'boolean',
  'table',
  'list',
  'record',
  'document',
] as const;
export type ValueKind = (typeof VALUE_KINDS)[number];

export type Expression = string;
/** A literal JSON value, or an expression to compute it. */
export type Value =
  { expr: Expression } | string | number | boolean | null | unknown[] | Record<string, unknown>;

export interface Recipients {
  roles?: OrgRole[];
  userIds?: string[];
}

export type Trigger =
  | { kind: 'manual' }
  | { kind: 'schedule'; cron: string; timezone: string }
  | {
      kind: 'event';
      event: AutomationTriggerEvent;
      filter?: {
        datasetId?: string;
        repositoryId?: string;
        entryId?: string;
        automationId?: string;
      };
    };

export const AUTOMATION_TRIGGER_EVENTS = [
  'dataset.updated',
  'update.adopted',
  'brain.entry-changed',
  'automation.run-succeeded',
] as const;
export type AutomationTriggerEvent = (typeof AUTOMATION_TRIGGER_EVENTS)[number];

export type Binding =
  | { kind: 'constant'; value: unknown }
  | { kind: 'run-input' }
  | { kind: 'brain-entry'; entryId: string; field?: string }
  | { kind: 'dataset'; datasetId: string; version?: 'latest' | number; columns?: string[] }
  | {
      kind: 'connector-tool';
      connectionId: string;
      toolId: string;
      input?: Record<string, unknown>;
    }
  | { kind: 'parameter'; entryId: string }
  | { kind: 'entry'; entryId: string }
  /** Template only. Resolved through the company's data link when an automation is generated. */
  | { kind: 'requirement'; entryId: string };

export interface AutomationInput {
  key: string;
  label: string;
  kind: ValueKind;
  unit?: string;
  required?: boolean;
  binding: Binding;
}

export interface OnError {
  retry?: { maxAttempts: number; backoffSeconds?: number };
  then?: 'fail' | 'continue' | { goto: string };
}

interface StepBase<K extends StepKind, C> {
  id: string;
  kind: K;
  label: string;
  explanation?: string;
  /** Jump forward to this step instead of the next in the list. */
  next?: string;
  timeoutSeconds?: number;
  onError?: OnError;
  config: C;
}

export type Step =
  | StepBase<'read-data', { source: Binding; as?: ValueKind; filter?: Expression }>
  | StepBase<'calculate', { expression: Expression; outputKind?: ValueKind; unit?: string }>
  | StepBase<
      'rule',
      {
        decisionRuleEntryId?: string;
        rules: { when: Expression; output: unknown; label?: string }[];
        default?: unknown;
      }
    >
  | StepBase<
      'branch',
      { cases: { when: Expression; goto: string; label?: string }[]; otherwise: string | 'end' }
    >
  | StepBase<
      'ai-task',
      {
        purpose: string;
        instructions: string;
        inputs: Record<string, Value>;
        output: { fields: FieldDefinition[] };
        requireCitations?: boolean;
        modelTier?: 'standard' | 'fast';
      }
    >
  | StepBase<
      'approval',
      {
        approvers: Recipients;
        message: string;
        show?: Record<string, Value>;
        timeoutHours?: number;
        covers?: string[];
      }
    >
  | StepBase<
      'report',
      { title: string; sections: { heading: string; body: Value }[]; shareWith?: Recipients }
    >
  | StepBase<'notify', { recipients: Recipients; message: Value }>
  | StepBase<
      'email',
      {
        to: Recipients & { addresses?: string[] | { expr: Expression } };
        subject: Value;
        body: Value;
      }
    >
  | StepBase<
      'connector-tool',
      { connectionId: string; toolId: string; input: Record<string, Value> }
    >
  | StepBase<'for-each', { items: Expression; maxItems: number; as: string; steps: Step[] }>;

export interface AutomationSpec {
  specVersion: 1;
  name: string;
  description?: string;
  trigger: Trigger;
  inputs: AutomationInput[];
  steps: Step[];
  limits?: {
    maxDurationSeconds?: number;
    maxAiCalls?: number;
    maxCostUsd?: number;
    maxConnectorCalls?: number;
  };
  onFailure?: { notify: Recipients };
  basedOn?: { repositoryId: string; entryId: string; commitId: string }[];
}

/** Defaults applied when a spec sets no limit. Operators may lower them per organisation. */
export const DEFAULT_LIMITS = {
  maxDurationSeconds: 3600,
  maxAiCalls: 10,
  maxCostUsd: 2,
  maxConnectorCalls: 100,
  maxRunsPerOrgPerDay: 500,
  minScheduleIntervalMinutes: 60,
  /** Automations started by other automations finishing: at most this many in a chain. */
  maxTriggerChainDepth: 3,
} as const;

/** Rules the validator (WP-26) enforces. Each has a named test. */
export const AUTOMATION_RULES = [
  'step-ids-unique: every step id is unique across the whole spec, including inside for-each.',
  'forward-only: next, branch goto and onError goto may only point to a later step at the same level, or "end".',
  'no-nested-for-each: a for-each may not contain another for-each.',
  'inputs-resolve: every expression refers only to declared inputs, earlier steps, or the for-each item.',
  'tools-exist: every connector-tool step and binding names a tool that exists on a connection the organisation has, with permission granted.',
  'consequential-covered: every consequential step is listed in the covers of an approval step that comes before it on every path.',
  'no-requirement-in-concrete: a concrete spec (company automation) contains no requirement bindings.',
  'schedule-interval: a schedule fires at most once per DEFAULT_LIMITS.minScheduleIntervalMinutes.',
  'no-self-trigger: an automation.run-succeeded trigger may not name the automation itself.',
  'formulas-parse: every expression parses in the formula sandbox.',
  'ai-output-typed: every ai-task output field validates against the metamodel.',
] as const;

/** How risky a step is. Consequential steps need an approval before them. */
export function riskOfStep(
  step: Step,
  toolRisk: (connectionId: string, toolId: string) => RiskClass,
): RiskClass {
  switch (step.kind) {
    case 'read-data':
    case 'calculate':
    case 'rule':
    case 'branch':
    case 'ai-task':
    case 'approval':
    case 'for-each':
      return 'read';
    case 'report':
    case 'notify':
      return 'write';
    case 'email':
      return step.config.to.addresses ? 'consequential' : 'write';
    case 'connector-tool':
      return toolRisk(step.config.connectionId, step.config.toolId);
  }
}

/** Lifecycle. Only `active` automations run live. Test runs are allowed from draft onwards. */
export const AUTOMATION_STATES = [
  'draft',
  'tested',
  'approved',
  'active',
  'paused',
  'retired',
] as const;
export type AutomationState = (typeof AUTOMATION_STATES)[number];

export const AUTOMATION_TRANSITIONS: Record<AutomationState, readonly AutomationState[]> = {
  draft: ['tested', 'retired'],
  tested: ['approved', 'draft', 'retired'],
  approved: ['active', 'draft', 'retired'],
  active: ['paused', 'draft', 'retired'],
  paused: ['active', 'draft', 'retired'],
  retired: [],
};

/**
 * Why an automation went back to draft. `edited`: its spec changed. `source-updated`: an adopted
 * update changed an entry it is basedOn. `connection-changed`: a connection or tool it uses was
 * removed or lost permission. Shown on screen as "Needs approval again".
 */
export type InvalidationReason = 'edited' | 'source-updated' | 'connection-changed';

/**
 * Why an automation is paused (change request 027), shown on screen with the paused state and
 * cleared when it is switched on again. `by-person`: someone paused it. `actor-not-allowed`: the
 * person its scheduled and event runs act as left the organisation or lost the right to run it.
 * `no-activator`: nobody is recorded as having switched it on. `organisation-paused`: the
 * organisation's pause switch is on (the automation keeps its own state underneath).
 */
export const PAUSED_REASONS = [
  'by-person',
  'actor-not-allowed',
  'no-activator',
  'organisation-paused',
] as const;
export type PausedReason = (typeof PAUSED_REASONS)[number];

export const RUN_MODES = ['live', 'test'] as const;
export type RunMode = (typeof RUN_MODES)[number];

export const RUN_STATUSES = [
  'queued',
  'running',
  'waiting-for-approval',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const STEP_RUN_STATUSES = [
  'pending',
  'running',
  'waiting-for-approval',
  'succeeded',
  'failed',
  'skipped',
  'simulated',
] as const;
export type StepRunStatus = (typeof STEP_RUN_STATUSES)[number];

export interface RunTrigger {
  kind: 'manual' | 'schedule' | 'event' | 'test';
  event?: AutomationTriggerEvent;
  /**
   * For runs started by another automation finishing: the run that triggered it, and how many
   * automations deep this run is (1 for the first). The runner does not start a run whose depth
   * would exceed DEFAULT_LIMITS.maxTriggerChainDepth, and records that it stopped the chain.
   */
  parentRunId?: string;
  chainDepth?: number;
  scheduledFor?: string;
  runInputs?: Record<string, unknown>;
}

export interface StepRunRecord {
  stepId: string;
  /** For steps inside a for-each: the item index. */
  itemIndex?: number;
  attempt: number;
  status: StepRunStatus;
  startedAt?: string;
  endedAt?: string;
  inputs?: Record<string, unknown>;
  output?: unknown;
  /** For rule and branch steps: which rule or case matched, in plain language. */
  decision?: { matched: string; explanation: string };
  /** For a step simulated in a test run: what it would have done (StepResult description). */
  simulated?: { description: string };
  approval?: { decidedBy: Actor; decision: 'approved' | 'rejected'; at: string; comment?: string };
  aiCallId?: string;
  sources?: SourceRef[];
  error?: { code: string; message: string };
}

/** Everything needed to answer "what happened, why, and who allowed it". */
export interface RunRecord {
  id: string;
  automationId: string;
  orgId: string;
  mode: RunMode;
  /** The automation version that ran: the commit that holds its spec, and the spec's hash. */
  specCommitId: string;
  /**
   * `sha256:` followed by the SHA-256, in lowercase hex, of the spec's canonical JSON: object keys
   * sorted at every level, undefined values left out, no white space (SPEC_HASH_RULE). The same
   * hash is stored as the automation's approved_spec_hash when it is approved.
   */
  specHash: string;
  /** The playbook entries it was based on, at the versions used. */
  basedOn: { repositoryId: string; entryId: string; commitId: string }[];
  trigger: RunTrigger;
  startedBy: Actor;
  approvedBy?: Actor;
  status: RunStatus;
  startedAt?: string;
  endedAt?: string;
  steps: StepRunRecord[];
  costUsd: number;
  error?: { code: string; message: string; stepId?: string };
}

/** How RunRecord.specHash is computed (change request 027 D). */
export const SPEC_HASH_RULE =
  'spec-hash: "sha256:" followed by the SHA-256, in lowercase hex, of the spec\'s canonical JSON: object keys sorted at every level (by UTF-16 code unit), object members whose value is undefined left out, arrays kept in order (an undefined item reads as null), strings and numbers as JSON.stringify writes them, no white space. specHash in @hub/core (core/runs/spec.ts) computes it.';

/**
 * Services the runner gives a step. Every call is made as the run's actor and is permission
 * checked. Reads give the sources the value came from (C4 pointers), so a run records every
 * source it used (1.1.0, change request 028).
 */
export interface StepServices {
  evaluate(expression: Expression, scope: Record<string, unknown>): Promise<unknown>;
  /** The binding's value, and the sources it came from. */
  readBinding(binding: Binding): Promise<{ value: unknown; sources: SourceRef[] }>;
  /** The tool's output, and the source of what came back (none for a simulated call). */
  callTool(
    connectionId: string,
    toolId: string,
    input: Record<string, unknown>,
  ): Promise<{ output: unknown; sources: SourceRef[] }>;
  generateStructured(request: {
    purpose: string;
    instructions: string;
    inputs: Record<string, unknown>;
    output: { fields: FieldDefinition[] };
    requireCitations: boolean;
    modelTier: 'standard' | 'fast';
  }): Promise<{ output: Record<string, unknown>; aiCallId: string; sources: SourceRef[] }>;
  saveReport(report: {
    title: string;
    sections: { heading: string; body: unknown }[];
    sources: SourceRef[];
  }): Promise<{ reportId: string }>;
  notify(recipients: Recipients, message: string): Promise<void>;
  /** Emails the members holding the roles, the people named and the outside addresses. */
  sendEmail(to: Recipients & { addresses: string[] }, subject: string, body: string): Promise<void>;
  /** The source of an entry the automation is based on, at the version used; null otherwise. */
  entrySource(entryId: string): SourceRef | null;
}

export interface StepContext {
  orgId: string;
  runId: string;
  automationId: string;
  stepId: string;
  attempt: number;
  mode: RunMode;
  actor: Actor;
  /** Resolved spec inputs, earlier step outputs and the current for-each item. */
  scope: {
    inputs: Record<string, unknown>;
    steps: Record<string, { output: unknown }>;
    item?: unknown;
  };
  services: StepServices;
  signal: AbortSignal;
}

export type StepResult =
  | {
      status: 'succeeded';
      output: unknown;
      decision?: StepRunRecord['decision'];
      sources?: SourceRef[];
      aiCallId?: string;
      next?: string | 'end';
    }
  /** In test mode, steps with side effects return this instead of acting. */
  | { status: 'simulated'; output: unknown; description: string }
  | { status: 'waiting-for-approval'; approvalId: string }
  | { status: 'failed'; error: { code: string; message: string }; retryable: boolean };

export interface StepExecutor<K extends StepKind = StepKind> {
  kind: K;
  execute(step: Extract<Step, { kind: K }>, ctx: StepContext): Promise<StepResult>;
}

/** An executor of any one step kind, so executors of different kinds can be listed together. */
export type AnyStepExecutor = { [K in StepKind]: StepExecutor<K> }[StepKind];
