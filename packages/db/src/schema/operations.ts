/** Audit log, files, datasets, connections and AI calls. */
import {
  bigserial,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
} from 'drizzle-orm/pg-core';
import type { SourceRef, ValidationIssue } from '@hub/contracts';
import {
  actorKind,
  auditResult,
  connectionStatus,
  createdAt,
  id,
  ref,
  ts,
  updatedAt,
} from './_common.js';
import { organization, user } from './identity.js';
import { repositories } from './repositories.js';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

/** Append-only. WP-06 adds the trigger that refuses UPDATE and DELETE. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** Null for platform-level operator actions. */
    orgId: ref('org_id'),
    actorKind: actorKind('actor_kind').notNull(),
    actorId: text('actor_id').notNull(),
    onBehalfOf: text('on_behalf_of'),
    action: text('action').notNull(),
    resourceKind: text('resource_kind').notNull(),
    resourceId: text('resource_id'),
    result: auditResult('result').notNull(),
    details: jsonb('details').notNull().default({}),
    at: createdAt(),
  },
  (t) => [
    index('audit_log_org_at_idx').on(t.orgId, t.at),
    index('audit_log_resource_idx').on(t.resourceKind, t.resourceId),
  ],
);

export const files = pgTable(
  'files',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** Set when the file is attached to a repository entry; null for Company Brain material. */
    repositoryId: ref('repository_id').references(() => repositories.id, { onDelete: 'set null' }),
    /**
     * Set by the release service when a release that references this file is published. Only
     * then can readers outside the organisation download it. Never cleared.
     */
    publishedInRepositoryId: ref('published_in_repository_id').references(() => repositories.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    mediaType: text('media_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull().unique(),
    textStatus: text('text_status').notNull().default('pending'),
    uploadedBy: ref('uploaded_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [index('files_org_idx').on(t.orgId)],
);

export const fileTexts = pgTable('file_texts', {
  fileId: ref('file_id')
    .primaryKey()
    .references(() => files.id, { onDelete: 'cascade' }),
  orgId: ref('org_id').notNull(),
  text: text('text').notNull(),
  pages: jsonb('pages').$type<{ page: number; start: number; end: number }[]>(),
  createdAt: createdAt(),
});

export const datasets = pgTable(
  'datasets',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    currentVersion: integer('current_version'),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('datasets_org_idx').on(t.orgId)],
);

export interface DatasetColumn {
  key: string;
  label: string;
  kind: 'text' | 'number' | 'quantity' | 'date' | 'boolean';
  unit?: string;
}

export const datasetVersions = pgTable(
  'dataset_versions',
  {
    id: id(),
    datasetId: ref('dataset_id')
      .notNull()
      .references(() => datasets.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    version: integer('version').notNull(),
    fileId: ref('file_id').references(() => files.id),
    /** Set when the rows came from a connector tool rather than an upload. */
    source: jsonb('source').$type<SourceRef>(),
    columns: jsonb('columns').$type<DatasetColumn[]>().notNull(),
    rowCount: integer('row_count').notNull().default(0),
    status: text('status').notNull(),
    issues: jsonb('issues').$type<ValidationIssue[]>().notNull().default([]),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [index('dataset_versions_dataset_idx').on(t.datasetId, t.version)],
);

export const datasetRows = pgTable(
  'dataset_rows',
  {
    datasetVersionId: ref('dataset_version_id')
      .notNull()
      .references(() => datasetVersions.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    rowNumber: integer('row_number').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.datasetVersionId, t.rowNumber] })],
);

export const connections = pgTable(
  'connections',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    connectorId: text('connector_id').notNull(),
    connectorVersion: integer('connector_version').notNull(),
    name: text('name').notNull(),
    status: connectionStatus('status').notNull().default('pending'),
    grantedToolIds: text('granted_tool_ids').array().notNull().default([]),
    /** AES-256-GCM ciphertext of the credentials, with the key id used. Never returned by any API. */
    credentialCiphertext: bytea('credential_ciphertext'),
    credentialKeyId: text('credential_key_id'),
    lastTestedAt: ts('last_tested_at'),
    lastError: jsonb('last_error').$type<{ code: string; message: string }>(),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('connections_org_idx').on(t.orgId)],
);

export const oauthStates = pgTable('oauth_states', {
  state: text('state').primaryKey(),
  orgId: ref('org_id').notNull(),
  connectionId: ref('connection_id')
    .notNull()
    .references(() => connections.id, { onDelete: 'cascade' }),
  codeVerifierCiphertext: bytea('code_verifier_ciphertext'),
  redirectTo: text('redirect_to'),
  expiresAt: ts('expires_at').notNull(),
  createdAt: createdAt(),
});

export const aiCalls = pgTable(
  'ai_calls',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    actorKind: actorKind('actor_kind').notNull(),
    actorId: text('actor_id').notNull(),
    onBehalfOf: text('on_behalf_of'),
    purpose: text('purpose').notNull(),
    provider: text('provider').notNull(),
    model: text('model'),
    /** Every source placed in the prompt. Used by isolation tests. */
    sources: jsonb('sources').$type<SourceRef[]>().notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }).notNull().default('0'),
    status: text('status').notNull(),
    errorCode: text('error_code'),
    createdAt: createdAt(),
  },
  (t) => [index('ai_calls_org_created_idx').on(t.orgId, t.createdAt)],
);
