/**
 * Dataset services. A spreadsheet upload becomes a dataset version with typed columns. Rows are
 * checked against the columns; a version with any problem is stored as `invalid` with every issue
 * and never becomes the dataset's current version. Re-uploading adds a version, and earlier
 * versions stay readable. Datasets are company data (brain-private): anyone outside the
 * organisation gets NOT_FOUND.
 */
import { and, asc, desc, eq, gt, or, sql } from 'drizzle-orm';
import {
  PlaybookError,
  validationError,
  type Actor,
  type SourceRef,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { HasUnits } from '@playbook/ontology';
import type { AccessResource } from '../access/index.js';
import { defineService, inputSchema } from '../service/index.js';
import { detectFile, type DetectedFile } from '../files/detect.js';
import { ownOrganisation, type OrganisationResource } from '../files/files.js';
import type { SpreadsheetFormat } from '../files/limits.js';
import { discardStoredFile, personOf, storeFile } from '../files/store.js';
import { UUID, uploadInput } from '../files/upload-input.js';
import { cellText } from './cells.js';
import {
  DATASET_COLUMNS_SCHEMA,
  columnIssues,
  sameHeader,
  suggestColumns,
  type DatasetColumn,
} from './columns.js';
import { readSpreadsheet, type Spreadsheet } from './parse.js';
import { validateRows, type DatasetValue } from './validate.js';

type DatasetRow = typeof schema.datasets.$inferSelect;
type VersionRow = typeof schema.datasetVersions.$inferSelect;

/** Whether a dataset version passed validation (DatasetVersion status). */
export const DATASET_VERSION_STATUSES = ['valid', 'invalid'] as const;
export type DatasetVersionStatus = (typeof DATASET_VERSION_STATUSES)[number];

export interface DatasetRecord {
  id: string;
  orgId: string;
  name: string;
  description: string | null;
  /** The latest valid version; null until one passes validation. */
  currentVersion: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetVersionRecord {
  id: string;
  datasetId: string;
  version: number;
  status: DatasetVersionStatus;
  columns: DatasetColumn[];
  /** Data rows in the uploaded file. Rows are stored only for valid versions. */
  rowCount: number;
  issues: ValidationIssue[];
  /** The uploaded spreadsheet. */
  fileId: string | null;
  /** Where the rows came from: the uploaded file. */
  source: SourceRef | null;
  /** The person who uploaded it (for an agent, the person it acted for). */
  createdBy: string;
  createdAt: string;
}

export interface DatasetRowRecord {
  rowNumber: number;
  data: Record<string, DatasetValue>;
}

/** A page of results. `nextCursor` is absent on the last page. */
export interface DatasetPage<T> {
  items: T[];
  nextCursor?: string;
}

interface DatasetResource extends AccessResource {
  kind: 'dataset';
  row: DatasetRow;
}

/** Rows inserted per statement. */
const ROW_BATCH = 1_000;
/** Rows of a spreadsheet a preview returns. */
const PREVIEW_ROWS = 20;

function toDataset(row: DatasetRow): DatasetRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    description: row.description,
    currentVersion: row.currentVersion,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toVersion(row: VersionRow): DatasetVersionRecord {
  return {
    id: row.id,
    datasetId: row.datasetId,
    version: row.version,
    status: row.status as DatasetVersionStatus,
    columns: row.columns,
    rowCount: row.rowCount,
    issues: row.issues,
    fileId: row.fileId,
    source: row.source,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

/** The units registry, read from the platform tables (units are data). */
export async function loadUnits(tx: Transaction): Promise<HasUnits> {
  const units = await tx.select().from(schema.units).orderBy(schema.units.code);
  const dimensions = await tx
    .select()
    .from(schema.unitDimensions)
    .orderBy(schema.unitDimensions.id);
  return {
    units: {
      dimensions: dimensions.map((d) => ({
        id: d.id,
        label: d.label,
        ...(d.description ? { description: d.description } : {}),
      })),
      units: units.map((u) => ({
        code: u.code,
        dimension: u.dimension,
        label: u.label,
        ...(u.symbol ? { symbol: u.symbol } : {}),
      })),
    },
  };
}

async function loadDataset(
  tx: Transaction,
  actor: Actor,
  datasetId: string,
): Promise<DatasetResource | null> {
  const [row] = await tx
    .select()
    .from(schema.datasets)
    .where(eq(schema.datasets.id, datasetId))
    .limit(1);
  if (!row || row.orgId !== actor.orgId) return null;
  return { kind: 'dataset', id: row.id, orgId: row.orgId, createdBy: row.createdBy, row };
}

/** Opaque page cursors: base64url JSON. A cursor that does not decode is VALIDATION_FAILED. */
function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
function decodeCursor<T>(cursor: string | undefined, check: (v: unknown) => v is T): T | undefined {
  if (cursor === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (check(value)) return value;
  } catch {
    // fall through
  }
  throw validationError([
    {
      field: '/cursor',
      code: 'invalid',
      message: 'This is not valid. Start again from the first page.',
    },
  ]);
}

// ------------------------------------------------------------------ reading a spreadsheet

/** A spreadsheet read and checked, ready to become a version. */
interface ReadUpload {
  detected: DetectedFile<SpreadsheetFormat>;
  sheet: Spreadsheet;
}

async function readUpload(fileName: string, bytes: Uint8Array): Promise<ReadUpload> {
  const detected = detectFile('spreadsheet', fileName, bytes);
  return { detected, sheet: await readSpreadsheet(detected.format, bytes) };
}

/** The columns for a new version: as given, else the previous version's if the header matches, else suggested. */
function chooseColumns(
  units: HasUnits,
  sheet: Spreadsheet,
  given: DatasetColumn[] | undefined,
  previous: DatasetColumn[] | undefined,
): DatasetColumn[] {
  const columns =
    given ??
    (previous && sameHeader(previous, sheet.header)
      ? previous
      : suggestColumns(units, sheet.header, sheet.rows));
  const issues = columnIssues(units, columns, sheet.header);
  if (issues.length > 0) throw validationError(issues);
  return columns.map((c) => ({
    key: c.key,
    label: c.label,
    kind: c.kind,
    ...(c.unit !== undefined ? { unit: c.unit } : {}),
  }));
}

/**
 * Adds a version to a dataset the caller has locked: stores the file, records the version and,
 * when every row is valid, its rows, and makes it current.
 */
async function addVersion(
  tx: Transaction,
  actor: Actor,
  dataset: DatasetRow,
  upload: ReadUpload,
  bytes: Uint8Array,
  givenColumns: DatasetColumn[] | undefined,
): Promise<DatasetVersionRecord> {
  const units = await loadUnits(tx);
  const [latest] = await tx
    .select({ version: schema.datasetVersions.version, columns: schema.datasetVersions.columns })
    .from(schema.datasetVersions)
    .where(eq(schema.datasetVersions.datasetId, dataset.id))
    .orderBy(desc(schema.datasetVersions.version))
    .limit(1);
  const [current] =
    dataset.currentVersion === null
      ? []
      : await tx
          .select({ columns: schema.datasetVersions.columns })
          .from(schema.datasetVersions)
          .where(
            and(
              eq(schema.datasetVersions.datasetId, dataset.id),
              eq(schema.datasetVersions.version, dataset.currentVersion),
            ),
          )
          .limit(1);
  const columns = chooseColumns(units, upload.sheet, givenColumns, (current ?? latest)?.columns);
  const result = validateRows(units, columns, upload.sheet.rows);
  const version = (latest?.version ?? 0) + 1;
  const status: DatasetVersionStatus = result.issueCount === 0 ? 'valid' : 'invalid';

  const { row: file, storageKey } = await storeFile(tx, actor, {
    orgId: dataset.orgId,
    detected: upload.detected,
    bytes,
    textStatus: 'none',
  });
  try {
    const [stored] = await tx
      .insert(schema.datasetVersions)
      .values({
        datasetId: dataset.id,
        orgId: dataset.orgId,
        version,
        fileId: file.id,
        source: { kind: 'file', fileId: file.id },
        columns,
        rowCount: upload.sheet.rows.length,
        status,
        issues: result.issues,
        createdBy: personOf(actor),
      })
      .returning();
    if (status === 'valid') {
      for (let i = 0; i < result.rows.length; i += ROW_BATCH) {
        await tx.insert(schema.datasetRows).values(
          result.rows.slice(i, i + ROW_BATCH).map((r) => ({
            datasetVersionId: stored!.id,
            orgId: dataset.orgId,
            rowNumber: r.rowNumber,
            data: r.data,
          })),
        );
      }
      await tx
        .update(schema.datasets)
        .set({ currentVersion: version, updatedAt: sql`now()` })
        .where(eq(schema.datasets.id, dataset.id));
    } else {
      await tx
        .update(schema.datasets)
        .set({ updatedAt: sql`now()` })
        .where(eq(schema.datasets.id, dataset.id));
    }
    return toVersion(stored!);
  } catch (error) {
    await discardStoredFile(storageKey);
    throw error;
  }
}

/** Locks the dataset row so two uploads cannot take the same version number. */
async function lockDataset(tx: Transaction, datasetId: string): Promise<DatasetRow> {
  const [row] = await tx
    .select()
    .from(schema.datasets)
    .where(eq(schema.datasets.id, datasetId))
    .for('update');
  return row!;
}

// ------------------------------------------------------------------ services

const COLUMNS = DATASET_COLUMNS_SCHEMA;

interface PreviewInput {
  orgId?: string;
  fileName: string;
  bytes: Uint8Array;
}

export interface DatasetPreview {
  fileName: string;
  mediaType: string;
  header: string[];
  /** The first rows, as text (dates as YYYY-MM-DD), for the uploader to check the mapping. */
  sampleRows: { rowNumber: number; cells: (string | number | boolean | null)[] }[];
  rowCount: number;
  /** The suggested columns, from the header and sample rows. The uploader can change them. */
  suggestedColumns: DatasetColumn[];
}

/** Reads a spreadsheet without storing it: header, sample rows and a suggested column mapping. */
export const previewDataset = defineService<PreviewInput, OrganisationResource, DatasetPreview>({
  action: 'dataset.upload',
  resourceKind: 'dataset',
  input: uploadInput<PreviewInput>({
    type: 'object',
    required: ['fileName'],
    additionalProperties: false,
    properties: { orgId: UUID, fileName: { type: 'string', minLength: 1, maxLength: 1000 } },
  }),
  load: async (_tx, input, actor) => ownOrganisation(actor, input.orgId),
  act: async ({ tx, input }) => {
    const { detected, sheet } = await readUpload(input.fileName, input.bytes);
    const units = await loadUnits(tx);
    return {
      fileName: detected.name,
      mediaType: detected.mediaType,
      header: sheet.header,
      sampleRows: sheet.rows.slice(0, PREVIEW_ROWS).map((r) => ({
        rowNumber: r.rowNumber,
        cells: r.cells.map((c) => (c instanceof Date ? cellText(c) : c)),
      })),
      rowCount: sheet.rows.length,
      suggestedColumns: suggestColumns(units, sheet.header, sheet.rows),
    };
  },
  auditDetails: (out) => ({ rowCount: out.rowCount, columnCount: out.header.length }),
});

interface CreateDatasetInput {
  orgId?: string;
  /** The dataset's name. Defaults to the file name without its extension. */
  name?: string;
  description?: string;
  fileName: string;
  bytes: Uint8Array;
  /** One per spreadsheet column, in order. Defaults to the suggested columns. */
  columns?: DatasetColumn[];
}

/** Uploads a spreadsheet as a new dataset, with version 1 checked against its columns. */
export const createDataset = defineService<
  CreateDatasetInput,
  OrganisationResource,
  { dataset: DatasetRecord; version: DatasetVersionRecord }
>({
  action: 'dataset.upload',
  resourceKind: 'dataset',
  input: uploadInput<CreateDatasetInput>({
    type: 'object',
    required: ['fileName'],
    additionalProperties: false,
    properties: {
      orgId: UUID,
      name: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' },
      description: { type: 'string', maxLength: 2000 },
      fileName: { type: 'string', minLength: 1, maxLength: 1000 },
      columns: COLUMNS,
    },
  }),
  load: async (_tx, input, actor) => ownOrganisation(actor, input.orgId),
  act: async ({ tx, actor, input, resource }) => {
    const upload = await readUpload(input.fileName, input.bytes);
    const name = (input.name ?? upload.detected.name.replace(/\.[^.]+$/, '')).trim().slice(0, 200);
    const [created] = await tx
      .insert(schema.datasets)
      .values({
        orgId: resource.orgId,
        name: name || upload.detected.name,
        description: input.description ?? null,
        createdBy: personOf(actor),
      })
      .returning();
    const locked = await lockDataset(tx, created!.id);
    const version = await addVersion(tx, actor, locked, upload, input.bytes, input.columns);
    const [dataset] = await tx
      .select()
      .from(schema.datasets)
      .where(eq(schema.datasets.id, created!.id));
    return { dataset: toDataset(dataset!), version };
  },
  auditDetails: (out) => ({
    datasetId: out.dataset.id,
    version: out.version.version,
    status: out.version.status,
    rowCount: out.version.rowCount,
    issueCount: out.version.issues.length,
  }),
});

interface UploadVersionInput {
  datasetId: string;
  fileName: string;
  bytes: Uint8Array;
  /** Defaults to the current version's columns when the header matches, else the suggestion. */
  columns?: DatasetColumn[];
}

/** Uploads a new version of a dataset. Earlier versions stay readable. */
export const uploadDatasetVersion = defineService<
  UploadVersionInput,
  DatasetResource,
  DatasetVersionRecord
>({
  action: 'dataset.upload',
  input: uploadInput<UploadVersionInput>({
    type: 'object',
    required: ['datasetId', 'fileName'],
    additionalProperties: false,
    properties: {
      datasetId: UUID,
      fileName: { type: 'string', minLength: 1, maxLength: 1000 },
      columns: COLUMNS,
    },
  }),
  load: (tx, input, actor) => loadDataset(tx, actor, input.datasetId),
  act: async ({ tx, actor, input, resource }) => {
    const upload = await readUpload(input.fileName, input.bytes);
    const locked = await lockDataset(tx, resource.id);
    return addVersion(tx, actor, locked, upload, input.bytes, input.columns);
  },
  auditDetails: (out) => ({
    datasetId: out.datasetId,
    version: out.version,
    status: out.status,
    rowCount: out.rowCount,
    issueCount: out.issues.length,
  }),
});

const datasetIdInput = inputSchema<{ datasetId: string }>({
  type: 'object',
  required: ['datasetId'],
  additionalProperties: false,
  properties: { datasetId: UUID },
});

/** A dataset's details. */
export const getDataset = defineService<{ datasetId: string }, DatasetResource, DatasetRecord>({
  action: 'dataset.view',
  input: datasetIdInput,
  load: (tx, input, actor) => loadDataset(tx, actor, input.datasetId),
  act: async ({ resource }) => toDataset(resource.row),
});

interface ListDatasetsInput {
  orgId?: string;
  cursor?: string;
  limit?: number;
}

const isNameCursor = (v: unknown): v is { name: string; id: string } =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as { name?: unknown }).name === 'string' &&
  typeof (v as { id?: unknown }).id === 'string';

/** The organisation's datasets, by name. */
export const listDatasets = defineService<
  ListDatasetsInput,
  OrganisationResource,
  DatasetPage<DatasetRecord>
>({
  action: 'dataset.view',
  resourceKind: 'dataset',
  input: inputSchema<ListDatasetsInput>({
    type: 'object',
    additionalProperties: false,
    properties: {
      orgId: UUID,
      cursor: { type: 'string', maxLength: 2000 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
  }),
  load: async (_tx, input, actor) => ownOrganisation(actor, input.orgId),
  act: async ({ tx, input, resource }) => {
    const limit = input.limit ?? 50;
    const after = decodeCursor(input.cursor, isNameCursor);
    const rows = await tx
      .select()
      .from(schema.datasets)
      .where(
        and(
          eq(schema.datasets.orgId, resource.orgId),
          after
            ? or(
                gt(schema.datasets.name, after.name),
                and(eq(schema.datasets.name, after.name), gt(schema.datasets.id, after.id)),
              )
            : undefined,
        ),
      )
      .orderBy(asc(schema.datasets.name), asc(schema.datasets.id))
      .limit(limit + 1);
    const items = rows.slice(0, limit).map(toDataset);
    const last = items[items.length - 1];
    return rows.length > limit && last
      ? { items, nextCursor: encodeCursor({ name: last.name, id: last.id }) }
      : { items };
  },
});

/** A version without its issues, for listing. */
export type DatasetVersionSummary = Omit<DatasetVersionRecord, 'issues'> & { issueCount: number };

/** Every version of a dataset, newest first. */
export const listDatasetVersions = defineService<
  { datasetId: string },
  DatasetResource,
  DatasetVersionSummary[]
>({
  action: 'dataset.view',
  input: datasetIdInput,
  load: (tx, input, actor) => loadDataset(tx, actor, input.datasetId),
  act: async ({ tx, resource }) => {
    const rows = await tx
      .select()
      .from(schema.datasetVersions)
      .where(eq(schema.datasetVersions.datasetId, resource.id))
      .orderBy(desc(schema.datasetVersions.version));
    return rows.map((row) => {
      const { issues, ...rest } = toVersion(row);
      return { ...rest, issueCount: issues.length };
    });
  },
});

interface VersionInput {
  datasetId: string;
  /** Defaults to the current version. */
  version?: number;
}

const versionProperties = {
  datasetId: UUID,
  version: { type: 'integer', minimum: 1 },
} as const;

async function readVersion(
  tx: Transaction,
  dataset: DatasetRow,
  version: number | undefined,
): Promise<VersionRow> {
  const wanted = version ?? dataset.currentVersion ?? undefined;
  const [row] =
    wanted === undefined
      ? []
      : await tx
          .select()
          .from(schema.datasetVersions)
          .where(
            and(
              eq(schema.datasetVersions.datasetId, dataset.id),
              eq(schema.datasetVersions.version, wanted),
            ),
          )
          .limit(1);
  // A version that does not exist reads like any other missing resource.
  if (!row) throw new PlaybookError('NOT_FOUND');
  return row;
}

/** One version of a dataset with its validation result. Defaults to the current version. */
export const getDatasetVersion = defineService<VersionInput, DatasetResource, DatasetVersionRecord>(
  {
    action: 'dataset.view',
    input: inputSchema<VersionInput>({
      type: 'object',
      required: ['datasetId'],
      additionalProperties: false,
      properties: versionProperties,
    }),
    load: (tx, input, actor) => loadDataset(tx, actor, input.datasetId),
    act: async ({ tx, input, resource }) =>
      toVersion(await readVersion(tx, resource.row, input.version)),
  },
);

interface RowsInput extends VersionInput {
  cursor?: string;
  limit?: number;
}

const isRowCursor = (v: unknown): v is { after: number } =>
  typeof v === 'object' && v !== null && Number.isInteger((v as { after?: unknown }).after);

/** A page of a version's rows, in row order. Invalid versions have no stored rows. */
export const listDatasetRows = defineService<
  RowsInput,
  DatasetResource,
  DatasetPage<DatasetRowRecord>
>({
  action: 'dataset.view',
  input: inputSchema<RowsInput>({
    type: 'object',
    required: ['datasetId'],
    additionalProperties: false,
    properties: {
      ...versionProperties,
      cursor: { type: 'string', maxLength: 200 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
  }),
  load: (tx, input, actor) => loadDataset(tx, actor, input.datasetId),
  act: async ({ tx, input, resource }) => {
    const version = await readVersion(tx, resource.row, input.version);
    const limit = input.limit ?? 50;
    const after = decodeCursor(input.cursor, isRowCursor)?.after ?? 0;
    const rows = await tx
      .select({ rowNumber: schema.datasetRows.rowNumber, data: schema.datasetRows.data })
      .from(schema.datasetRows)
      .where(
        and(
          eq(schema.datasetRows.datasetVersionId, version.id),
          gt(schema.datasetRows.rowNumber, after),
        ),
      )
      .orderBy(asc(schema.datasetRows.rowNumber))
      .limit(limit + 1);
    const items = rows
      .slice(0, limit)
      .map((r) => ({ rowNumber: r.rowNumber, data: r.data as Record<string, DatasetValue> }));
    const last = items[items.length - 1];
    return rows.length > limit && last
      ? { items, nextCursor: encodeCursor({ after: last.rowNumber }) }
      : { items };
  },
});
