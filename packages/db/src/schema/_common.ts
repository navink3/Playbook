import { sql } from 'drizzle-orm';
import { pgEnum, text, timestamp } from 'drizzle-orm/pg-core';
import {
  ACTOR_KINDS,
  AI_INVOLVEMENT,
  AUTOMATION_STATES,
  BASES,
  CHANGE_REQUEST_KINDS,
  CHANGE_REQUEST_STATUSES,
  COMMIT_KINDS,
  CONNECTION_STATUSES,
  GROUP_KINDS,
  GROUP_MEMBER_STATUSES,
  LICENCES,
  ORG_ROLES,
  REF_KINDS,
  REPOSITORY_KINDS,
  REVIEW_DECISIONS,
  RUN_MODES,
  RUN_STATUSES,
  STEP_RUN_STATUSES,
  VISIBILITIES,
} from '@hub/contracts';

/** Every id is a UUID string. Better Auth is configured to generate UUIDs too (WP-07). */
export const id = (name = 'id') =>
  text(name)
    .primaryKey()
    .default(sql`gen_random_uuid()::text`);
export const ref = (name: string) => text(name);
export const createdAt = () =>
  timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow();
export const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow();
export const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });

export const orgRole = pgEnum('org_role', ORG_ROLES);
export const actorKind = pgEnum('actor_kind', ACTOR_KINDS);
export const repositoryKind = pgEnum('repository_kind', REPOSITORY_KINDS);
export const visibility = pgEnum('visibility', VISIBILITIES);
export const licence = pgEnum('licence', LICENCES);
export const refKind = pgEnum('ref_kind', REF_KINDS);
export const commitKind = pgEnum('commit_kind', COMMIT_KINDS);
export const changeRequestKind = pgEnum('change_request_kind', CHANGE_REQUEST_KINDS);
export const changeRequestStatus = pgEnum('change_request_status', CHANGE_REQUEST_STATUSES);
export const reviewDecision = pgEnum('review_decision', REVIEW_DECISIONS);
export const basis = pgEnum('basis', BASES);
export const aiInvolvement = pgEnum('ai_involvement', AI_INVOLVEMENT);
export const groupKind = pgEnum('group_kind', GROUP_KINDS);
export const groupMemberStatus = pgEnum('group_member_status', GROUP_MEMBER_STATUSES);
export const connectionStatus = pgEnum('connection_status', CONNECTION_STATUSES);
export const automationState = pgEnum('automation_state', AUTOMATION_STATES);
export const runMode = pgEnum('run_mode', RUN_MODES);
export const runStatus = pgEnum('run_status', RUN_STATUSES);
export const stepRunStatus = pgEnum('step_run_status', STEP_RUN_STATUSES);
export const objectKind = pgEnum('object_kind', ['entry', 'tree']);
export const publisherStatus = pgEnum('publisher_status', [
  'none',
  'verified',
  'featured',
  'suspended',
]);
export const typeStatus = pgEnum('type_status', ['active', 'deprecated']);
export const auditResult = pgEnum('audit_result', ['allowed', 'denied', 'failed']);
export const shareGranteeKind = pgEnum('share_grantee_kind', ['organisation', 'group']);
export const approvalStatus = pgEnum('approval_status', [
  'pending',
  'approved',
  'rejected',
  'expired',
]);
export const forkUpdateStatus = pgEnum('fork_update_status', ['previewed', 'applied', 'abandoned']);
export const notificationChannel = pgEnum('notification_channel', ['in-app', 'email']);
