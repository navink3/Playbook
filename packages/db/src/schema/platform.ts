/**
 * Platform data: entry types, units, industries and connector definitions. Readable by everyone,
 * written only by operators. Loaded from @playbook/contracts data at setup; operators add more as data.
 */
import { index, integer, jsonb, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import type { ConnectorDefinition, EntryTypeDefinition } from '@playbook/contracts';
import { createdAt, ref, typeStatus } from './_common.js';
import { user } from './identity.js';

export const entryTypes = pgTable(
  'entry_types',
  {
    id: text('id').notNull(),
    version: integer('version').notNull(),
    definition: jsonb('definition').$type<EntryTypeDefinition>().notNull(),
    status: typeStatus('status').notNull().default('active'),
    /** Null for base types loaded at setup. */
    publishedBy: ref('published_by').references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.id, t.version] })],
);

export const units = pgTable(
  'units',
  {
    code: text('code').primaryKey(),
    dimension: text('dimension').notNull(),
    label: text('label').notNull(),
    symbol: text('symbol'),
    createdAt: createdAt(),
  },
  (t) => [index('units_dimension_idx').on(t.dimension)],
);

export const unitDimensions = pgTable('unit_dimensions', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  description: text('description'),
  createdAt: createdAt(),
});

export const industries = pgTable('industries', {
  code: text('code').primaryKey(),
  parentCode: text('parent_code'),
  label: text('label').notNull(),
  description: text('description'),
  status: typeStatus('status').notNull().default('active'),
  createdAt: createdAt(),
});

export const connectorDefinitions = pgTable(
  'connector_definitions',
  {
    id: text('id').notNull(),
    version: integer('version').notNull(),
    definition: jsonb('definition').$type<ConnectorDefinition>().notNull(),
    status: text('status').notNull(),
    publishedBy: ref('published_by').references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.id, t.version] })],
);
