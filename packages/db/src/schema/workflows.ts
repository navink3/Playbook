/** Authoring, adaptation, answers, automations, runs, reports, notifications, portfolio and search. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  PAUSED_REASONS,
  type AutomationSpec,
  type PausedReason,
  type RunTrigger,
  type SourceRef,
  type StepRunRecord,
} from '@hub/contracts';
import {
  actorKind,
  approvalStatus,
  automationState,
  createdAt,
  id,
  notificationChannel,
  ref,
  runMode,
  runStatus,
  stepRunStatus,
  ts,
  updatedAt,
} from './_common.js';
import { groups, organization, user } from './identity.js';
import { releases, repositories } from './repositories.js';
import { aiCalls, files } from './operations.js';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

// ------------------------------------------------------------ authoring (WP-24)

export const captureSessions = pgTable(
  'capture_sessions',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('open'),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('capture_sessions_repo_idx').on(t.repositoryId)],
);

export const captureAnswers = pgTable(
  'capture_answers',
  {
    id: id(),
    sessionId: ref('session_id')
      .notNull()
      .references(() => captureSessions.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    questionKey: text('question_key').notNull(),
    question: text('question').notNull(),
    answer: text('answer').notNull(),
    answeredBy: ref('answered_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [index('capture_answers_session_idx').on(t.sessionId)],
);

export const captureMaterials = pgTable(
  'capture_materials',
  {
    sessionId: ref('session_id')
      .notNull()
      .references(() => captureSessions.id, { onDelete: 'cascade' }),
    fileId: ref('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.fileId] })],
);

export interface ProposalItem {
  id: string;
  typeId: string;
  typeVersion: number;
  data: Record<string, unknown>;
  sources: SourceRef[];
  /** False when the AI could not cite the source material: shown as a suggestion, excluded by default. */
  cited: boolean;
  decision: 'pending' | 'accepted' | 'edited' | 'rejected';
  editedData?: Record<string, unknown>;
}

export const extractionProposals = pgTable(
  'extraction_proposals',
  {
    id: id(),
    sessionId: ref('session_id')
      .notNull()
      .references(() => captureSessions.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    items: jsonb('items').$type<ProposalItem[]>().notNull(),
    aiCallId: ref('ai_call_id').references(() => aiCalls.id),
    status: text('status').notNull().default('open'),
    draftRef: text('draft_ref'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('extraction_proposals_session_idx').on(t.sessionId)],
);

// ------------------------------------------------------------ adaptation (WP-25)

export const adaptations = pgTable('adaptations', {
  id: id(),
  orgId: ref('org_id')
    .notNull()
    .references(() => organization.id, { onDelete: 'cascade' }),
  forkRepositoryId: ref('fork_repository_id')
    .notNull()
    .unique()
    .references(() => repositories.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('in-progress'),
  /** Cached result of the last requirements and gap check, rebuilt on demand. */
  summary: jsonb('summary').notNull().default({}),
  lastProposalChangeRequestId: ref('last_proposal_change_request_id'),
  createdBy: ref('created_by')
    .notNull()
    .references(() => user.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ------------------------------------------------------------ answers (WP-28)

export const answerQueries = pgTable(
  'answer_queries',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    scopeKind: text('scope_kind').notNull(),
    scopeRepositoryId: ref('scope_repository_id').notNull(),
    question: text('question').notNull(),
    answer: jsonb('answer')
      .$type<{ statements: { text: string; sources: SourceRef[] }[]; insufficient: boolean }>()
      .notNull(),
    aiCallId: ref('ai_call_id').references(() => aiCalls.id),
    askedBy: ref('asked_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [index('answer_queries_org_idx').on(t.orgId, t.createdAt)],
);

// ------------------------------------------------------------ automations (WP-29 to WP-33)

export const automations = pgTable(
  'automations',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** The repository holding the hub.automation entry: a fork or the Company Brain. */
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    entryId: text('entry_id').notNull(),
    name: text('name').notNull(),
    state: automationState('state').notNull().default('draft'),
    invalidatedReason: text('invalidated_reason'),
    /** Why it is paused (C5 PausedReason, change request 027); cleared when switched on again. */
    pausedReason: text('paused_reason').$type<PausedReason>(),
    /** The version that was tested, approved and is active. */
    testedCommitId: text('tested_commit_id'),
    lastTestRunId: ref('last_test_run_id'),
    approvedCommitId: text('approved_commit_id'),
    approvedSpecHash: text('approved_spec_hash'),
    approvedBy: ref('approved_by').references(() => user.id),
    approvedAt: ts('approved_at'),
    activatedBy: ref('activated_by').references(() => user.id),
    activatedAt: ts('activated_at'),
    createdByKind: actorKind('created_by_kind').notNull(),
    createdById: text('created_by_id').notNull(),
    generated: boolean('generated').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('automations_org_idx').on(t.orgId),
    index('automations_entry_idx').on(t.repositoryId, t.entryId),
    check(
      'automations_paused_reason_check',
      sql.raw(
        `paused_reason is null or paused_reason in (${PAUSED_REASONS.map((r) => `'${r}'`).join(', ')})`,
      ),
    ),
  ],
);

export const automationRuns = pgTable(
  'automation_runs',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    automationId: ref('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    mode: runMode('mode').notNull(),
    specCommitId: text('spec_commit_id').notNull(),
    specHash: text('spec_hash').notNull(),
    spec: jsonb('spec').$type<AutomationSpec>().notNull(),
    basedOn: jsonb('based_on').notNull().default([]),
    trigger: jsonb('trigger').$type<RunTrigger>().notNull(),
    startedByKind: actorKind('started_by_kind').notNull(),
    startedById: text('started_by_id').notNull(),
    onBehalfOf: text('on_behalf_of'),
    status: runStatus('status').notNull().default('queued'),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }).notNull().default('0'),
    error: jsonb('error'),
    queuedAt: createdAt(),
    startedAt: ts('started_at'),
    endedAt: ts('ended_at'),
  },
  (t) => [
    index('automation_runs_automation_idx').on(t.automationId, t.queuedAt),
    index('automation_runs_org_status_idx').on(t.orgId, t.status),
  ],
);

export const automationRunSteps = pgTable(
  'automation_run_steps',
  {
    id: id(),
    runId: ref('run_id')
      .notNull()
      .references(() => automationRuns.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    stepId: text('step_id').notNull(),
    itemIndex: integer('item_index'),
    attempt: integer('attempt').notNull().default(1),
    status: stepRunStatus('status').notNull(),
    record: jsonb('record').$type<StepRunRecord>().notNull(),
    aiCallId: ref('ai_call_id'),
    startedAt: ts('started_at'),
    endedAt: ts('ended_at'),
  },
  (t) => [index('automation_run_steps_run_idx').on(t.runId)],
);

export const automationApprovals = pgTable(
  'automation_approvals',
  {
    id: id(),
    runId: ref('run_id')
      .notNull()
      .references(() => automationRuns.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    stepId: text('step_id').notNull(),
    status: approvalStatus('status').notNull().default('pending'),
    approvers: jsonb('approvers').notNull(),
    shown: jsonb('shown').notNull().default({}),
    requestedAt: createdAt(),
    expiresAt: ts('expires_at'),
    decidedBy: ref('decided_by').references(() => user.id),
    decidedAt: ts('decided_at'),
    comment: text('comment'),
  },
  (t) => [index('automation_approvals_org_status_idx').on(t.orgId, t.status)],
);

/**
 * The goal a company set for one number an automation works out (change request 042): one per
 * automation, never part of its workflow, so setting one leaves the state, test run and approval
 * as they are.
 */
export const automationGoals = pgTable(
  'automation_goals',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    automationId: ref('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    /** The top-level step whose number is tracked. */
    stepId: text('step_id').notNull(),
    /** Whether a higher or a lower number is better. */
    direction: text('direction').$type<'higher' | 'lower'>().notNull(),
    target: doublePrecision('target').notNull(),
    unit: text('unit'),
    /** The latest value when the goal was set; null when the step had not worked it out yet. */
    startingValue: doublePrecision('starting_value'),
    dueOn: date('due_on', { mode: 'string' }),
    setByKind: actorKind('set_by_kind').notNull(),
    setById: text('set_by_id').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('automation_goals_automation_idx').on(t.automationId),
    check('automation_goals_direction_check', sql`direction in ('higher', 'lower')`),
  ],
);

export const reports = pgTable(
  'reports',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    runId: ref('run_id').references(() => automationRuns.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    sections: jsonb('sections').$type<{ heading: string; body: unknown }[]>().notNull(),
    sources: jsonb('sources').$type<SourceRef[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [index('reports_org_idx').on(t.orgId, t.createdAt)],
);

// ------------------------------------------------------------ notifications (WP-20)

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    /** The recipient's organisation. */
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: ref('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    title: text('title').notNull(),
    subjectKind: text('subject_kind').notNull(),
    subjectId: text('subject_id').notNull(),
    payload: jsonb('payload').notNull().default({}),
    emailedAt: ts('emailed_at'),
    readAt: ts('read_at'),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_user_idx').on(t.userId, t.createdAt)],
);

export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    userId: ref('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    event: text('event').notNull(),
    channel: notificationChannel('channel').notNull(),
    enabled: boolean('enabled').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.orgId, t.event, t.channel] })],
);

// ------------------------------------------------------------ portfolio (WP-34)

/** A metric a member organisation chose to share with its group owner. Values are copied, not read live. */
export const sharedMetrics = pgTable(
  'shared_metrics',
  {
    id: id(),
    groupId: ref('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    /** The sharing (member) organisation. */
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** The group owner organisation: the only other reader. */
    ownerOrgId: ref('owner_org_id').notNull(),
    brainEntryId: text('brain_entry_id').notNull(),
    label: text('label').notNull(),
    sharedBy: ref('shared_by')
      .notNull()
      .references(() => user.id),
    sharedAt: createdAt(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('shared_metrics_group_idx').on(t.groupId)],
);

export const sharedMetricValues = pgTable(
  'shared_metric_values',
  {
    sharedMetricId: ref('shared_metric_id')
      .notNull()
      .references(() => sharedMetrics.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    ownerOrgId: ref('owner_org_id').notNull(),
    asOf: text('as_of').notNull(),
    value: jsonb('value').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.sharedMetricId, t.asOf] })],
);

export const updateRecommendations = pgTable(
  'update_recommendations',
  {
    id: id(),
    groupId: ref('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    /** The group owner organisation. */
    orgId: ref('org_id').notNull(),
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    releaseId: ref('release_id')
      .notNull()
      .references(() => releases.id, { onDelete: 'cascade' }),
    message: text('message'),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [index('update_recommendations_group_idx').on(t.groupId)],
);

// ------------------------------------------------------------ search (WP-19)

/** One row per repository: its latest release, indexed. Readable where the repository is readable. */
export const searchDocuments = pgTable(
  'search_documents',
  {
    repositoryId: ref('repository_id')
      .primaryKey()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    releaseId: ref('release_id').notNull(),
    title: text('title').notNull(),
    summary: text('summary'),
    objective: text('objective'),
    industryCodes: text('industry_codes').array().notNull().default([]),
    functions: text('functions').array().notNull().default([]),
    useCases: text('use_cases').array().notNull().default([]),
    creatorOrgId: ref('creator_org_id').notNull(),
    document: tsvector('document').notNull(),
    forkCount: integer('fork_count').notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [index('search_documents_document_idx').using('gin', t.document)],
);
