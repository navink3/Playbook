/**
 * The data screens, as server components: the organisation's datasets, and one dataset with its
 * versions, its rows and, for a version that was not accepted, every problem by row and column.
 * Route files under app/data only render these.
 */
import Link from 'next/link';
import { Database, FileText } from 'lucide-react';
import type {
  DatasetColumn,
  DatasetRecord,
  DatasetRowRecord,
  DatasetValue,
  FileRecord,
} from '@playbook/core';
import { PlaybookError, type QuantityValue, type UnitsRegistry } from '@playbook/contracts';
import {
  appDatabase,
  getDataset,
  getDatasetVersion,
  listDatasetRows,
  listDatasetVersions,
  type DatasetVersionSummary,
} from '@playbook/core';
import {
  Badge,
  ButtonLink,
  DataTable,
  EmptyState,
  PageHeader,
  Panel,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  formatDate,
  formatDateTime,
  formatNumber,
  formatQuantity,
} from '../../ui';
import { requireOrganisation } from '../identity/server';
import { Confirmation, param } from '../repository/screens';
import { catalogue, nameOf, orNotFound, peopleNames, requireUuid } from '../repository/server';
import { roleAllows } from '../repository/labels';
import { NewDatasetForm, UploadVersionForm } from './data-forms';
import { formatBytes, rowProblems } from './labels';
import { allDatasets, documentList } from './server';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const DATA_HOME = '/data';
const ROWS_PER_PAGE = 50;

export function datasetHref(datasetId: string, rest = ''): string {
  return `${DATA_HOME}/${encodeURIComponent(datasetId)}${rest}`;
}

/** Where a document downloads: the same address core/provenance gives a file source. */
function documentHref(fileId: string): string {
  return `/api/v1/files/${encodeURIComponent(fileId)}/content`;
}

function VersionStatus({ status }: { status: DatasetVersionSummary['status'] }) {
  return status === 'valid' ? (
    <Badge tone="positive">Accepted</Badge>
  ) : (
    <Badge tone="critical">Has problems</Badge>
  );
}

function isQuantity(value: unknown): value is QuantityValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { value?: unknown }).value === 'number' &&
    typeof (value as { unit?: unknown }).unit === 'string'
  );
}

/** A stored cell as people read it. */
function cellText(units: UnitsRegistry, column: DatasetColumn, value: DatasetValue): string {
  if (value === null || value === undefined) return '';
  if (isQuantity(value)) return formatQuantity(units, value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return formatNumber(value);
  if (column.kind === 'date') return formatDate(value);
  return value;
}

// ------------------------------------------------------------ the organisation's data

export async function DataScreen() {
  const { actor, organisation } = await requireOrganisation(DATA_HOME);
  const [datasets, documents, { units }, names] = await Promise.all([
    allDatasets(actor),
    documentList(actor),
    catalogue(actor),
    peopleNames(actor),
  ]);
  const canUpload = roleAllows(organisation.role, 'datasetUpload');
  return (
    <>
      <PageHeader
        title="Data"
        description={`Spreadsheets of ${organisation.name}'s own figures, and the documents its facts rest on. Every row is checked against its columns and units, and every version is kept. Company data stays inside your organisation.`}
      />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0 space-y-8">
          <Section title="Datasets">
            <Panel className="p-0">
              <DataTable<DatasetRecord>
                caption={`Datasets in ${organisation.name}`}
                captionHidden
                rows={datasets}
                rowKey={(d) => d.id}
                empty={
                  <EmptyState
                    icon={<Database />}
                    title="No datasets yet"
                    explanation="Upload a spreadsheet of your own figures, such as monthly sales or stock levels, so facts and playbooks can rest on them."
                  />
                }
                columns={[
                  {
                    key: 'name',
                    header: 'Name',
                    cell: (d) => (
                      <div>
                        <Link href={datasetHref(d.id)} className="font-medium text-accent">
                          <span data-user-content>{d.name}</span>
                        </Link>
                        {d.description ? (
                          <div className="text-sm text-ink-muted" data-user-content>
                            {d.description}
                          </div>
                        ) : null}
                      </div>
                    ),
                  },
                  {
                    key: 'version',
                    header: 'In use',
                    width: 'w-36',
                    cell: (d) =>
                      d.currentVersion === null ? (
                        <Badge tone="caution">No accepted version</Badge>
                      ) : (
                        `Version ${d.currentVersion}`
                      ),
                  },
                  {
                    key: 'updated',
                    header: 'Last changed',
                    width: 'w-40',
                    cell: (d) => formatDate(d.updatedAt),
                  },
                ]}
              />
            </Panel>
          </Section>
          <Section
            title="Documents"
            description="Documents uploaded as the source of a fact, newest first. Each downloads as it was uploaded."
          >
            <Panel className="p-0">
              <DataTable<FileRecord>
                caption={`Documents in ${organisation.name}`}
                captionHidden
                rows={documents}
                rowKey={(f) => f.id}
                empty={
                  <EmptyState
                    icon={<FileText />}
                    title="No documents yet"
                    explanation="Documents you upload as the source of a fact in the Company Brain appear here."
                  />
                }
                columns={[
                  {
                    key: 'name',
                    header: 'Name',
                    cell: (f) => (
                      <a href={documentHref(f.id)} className="font-medium text-accent">
                        <span data-user-content>{f.name}</span>
                      </a>
                    ),
                  },
                  {
                    key: 'size',
                    header: 'Size',
                    width: 'w-28',
                    cell: (f) => formatBytes(f.sizeBytes),
                  },
                  {
                    key: 'uploaded',
                    header: 'Uploaded',
                    width: 'w-56',
                    cell: (f) =>
                      `${formatDate(f.createdAt)} by ${nameOf(
                        names,
                        { kind: 'user', id: f.uploadedBy, orgId: actor.orgId },
                        false,
                      )}`,
                  },
                ]}
              />
            </Panel>
          </Section>
        </div>
        {canUpload ? (
          <Section
            title="Add a dataset"
            description="Check the file first: you say what each column holds before anything is stored."
          >
            <Panel>
              <NewDatasetForm units={units} />
            </Panel>
          </Section>
        ) : null}
      </div>
    </>
  );
}

// ------------------------------------------------------------ one dataset

function ProblemTable({
  issues,
  columns,
}: {
  issues: Parameters<typeof rowProblems>[0];
  columns: readonly DatasetColumn[];
}) {
  const problems = rowProblems(issues, columns);
  return (
    <Table>
      <caption className="sr-only">Problems by row and column</caption>
      <TableHead>
        <TableRow>
          <TableHeaderCell className="w-20">Row</TableHeaderCell>
          <TableHeaderCell className="w-36">Spreadsheet row</TableHeaderCell>
          <TableHeaderCell className="w-48">Column</TableHeaderCell>
          <TableHeaderCell>Problem</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {problems.map((p, i) => (
          <TableRow key={i} data-problem-row={p.row ?? ''}>
            <TableCell className="tabular-nums">{p.row ?? ''}</TableCell>
            <TableCell className="tabular-nums">{p.sheetRow ?? ''}</TableCell>
            <TableCell data-user-content>{p.column ?? ''}</TableCell>
            <TableCell>{p.problem}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function RowsTable({
  rows,
  columns,
  units,
}: {
  rows: readonly DatasetRowRecord[];
  columns: readonly DatasetColumn[];
  units: UnitsRegistry;
}) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <caption className="sr-only">Rows</caption>
        <TableHead>
          <TableRow>
            <TableHeaderCell className="w-16">Row</TableHeaderCell>
            {columns.map((c) => (
              <TableHeaderCell key={c.key}>
                <span data-user-content>{c.label}</span>
              </TableHeaderCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.rowNumber}>
              <TableCell className="tabular-nums">{row.rowNumber}</TableCell>
              {columns.map((c) => (
                <TableCell key={c.key} data-user-content>
                  {cellText(units, c, row.data[c.key] ?? null)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export async function DatasetScreen({
  datasetId,
  searchParams,
}: {
  datasetId: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const { actor, organisation } = await requireOrganisation(datasetHref(datasetId));
  const db = appDatabase();
  const id = requireUuid(datasetId);
  const [dataset, versions, names, { units }] = await Promise.all([
    orNotFound(getDataset(db, actor, { datasetId: id })),
    orNotFound(listDatasetVersions(db, actor, { datasetId: id })),
    peopleNames(actor),
    catalogue(actor),
  ]);
  const asked = Number.parseInt(param(params, 'version'), 10);
  // The version asked for, else the newest: after an upload with problems, that is the one to fix.
  const shownNumber = versions.some((v) => v.version === asked) ? asked : versions[0]?.version;
  const shown =
    shownNumber === undefined
      ? null
      : await orNotFound(getDatasetVersion(db, actor, { datasetId: id, version: shownNumber }));
  const cursor = param(params, 'rows') || undefined;
  let rows: { items: DatasetRowRecord[]; nextCursor?: string } = { items: [] };
  if (shown?.status === 'valid')
    try {
      rows = await listDatasetRows(db, actor, {
        datasetId: id,
        version: shown.version,
        limit: ROWS_PER_PAGE,
        ...(cursor ? { cursor } : {}),
      });
    } catch (error) {
      if (!(error instanceof PlaybookError) || error.code !== 'VALIDATION_FAILED') throw error;
      rows = await listDatasetRows(db, actor, {
        datasetId: id,
        version: shown.version,
        limit: ROWS_PER_PAGE,
      });
    }
  const canUpload = roleAllows(organisation.role, 'datasetUpload');
  const uploaded = param(params, 'uploaded');
  const person = (userId: string) =>
    nameOf(names, { kind: 'user', id: userId, orgId: actor.orgId }, false);

  return (
    <>
      <PageHeader
        title={<span data-user-content>{dataset.name}</span>}
        breadcrumbs={[{ label: 'Data', href: DATA_HOME }]}
        badges={
          dataset.currentVersion === null ? (
            <Badge tone="caution">No accepted version</Badge>
          ) : (
            <Badge tone="positive">Version {dataset.currentVersion} in use</Badge>
          )
        }
        {...(dataset.description
          ? { description: <span data-user-content>{dataset.description}</span> }
          : {})}
      />
      {uploaded && shown?.status === 'valid' ? (
        <Confirmation>
          Version {shown.version} was accepted: every row matches its columns. It is now the version
          in use.
        </Confirmation>
      ) : null}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          {shown ? (
            shown.status === 'invalid' ? (
              <Section
                title={`Version ${shown.version} was not accepted`}
                description={`${shown.issues.length} ${shown.issues.length === 1 ? 'problem' : 'problems'} in ${shown.rowCount} ${shown.rowCount === 1 ? 'row' : 'rows'}. Nothing from this file is used. Correct the spreadsheet and upload it again.`}
              >
                <Panel className="p-0">
                  <ProblemTable issues={shown.issues} columns={shown.columns} />
                </Panel>
              </Section>
            ) : (
              <Section
                title={`Version ${shown.version}`}
                description={`${shown.rowCount} ${shown.rowCount === 1 ? 'row' : 'rows'}, uploaded by ${person(shown.createdBy)} on ${formatDateTime(shown.createdAt)}.`}
              >
                <Panel className="p-0">
                  <RowsTable rows={rows.items} columns={shown.columns} units={units} />
                </Panel>
                {rows.nextCursor ? (
                  <ButtonLink
                    href={datasetHref(
                      dataset.id,
                      `?version=${shown.version}&rows=${encodeURIComponent(rows.nextCursor)}`,
                    )}
                  >
                    Next {ROWS_PER_PAGE} rows
                  </ButtonLink>
                ) : null}
              </Section>
            )
          ) : (
            <EmptyState title="No versions yet" />
          )}
          {shown ? (
            <Section title="Columns">
              <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                {shown.columns.map((c) => (
                  <li key={c.key}>
                    <span className="font-medium text-ink" data-user-content>
                      {c.label}
                    </span>{' '}
                    <span className="text-ink-muted">
                      {c.kind === 'quantity' && c.unit
                        ? `amount in ${units.units.find((u) => u.code === c.unit)?.label ?? c.unit}`
                        : {
                            text: 'text',
                            number: 'number',
                            quantity: 'amount',
                            date: 'date',
                            boolean: 'yes or no',
                          }[c.kind]}
                    </span>
                  </li>
                ))}
              </ul>
              {shown.fileId ? (
                <p className="text-sm">
                  <a
                    href={`/api/v1/files/${encodeURIComponent(shown.fileId)}/content`}
                    className="text-accent underline underline-offset-2"
                  >
                    Download the spreadsheet of version {shown.version}
                  </a>
                </p>
              ) : null}
            </Section>
          ) : null}
        </div>
        <aside className="space-y-8" aria-label="About this dataset">
          {canUpload ? (
            <Section
              title={
                shown?.status === 'invalid' ? 'Upload a corrected file' : 'Upload a new version'
              }
              description="It is checked against the same columns. Earlier versions are kept."
            >
              <UploadVersionForm
                datasetId={dataset.id}
                label={shown?.status === 'invalid' ? 'Upload the corrected file' : 'Upload'}
              />
            </Section>
          ) : null}
          <Section title="Versions">
            <ul className="space-y-2 text-sm">
              {versions.map((v) => (
                <li key={v.version} className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {v.version === shown?.version ? (
                      <span className="font-medium text-ink">Version {v.version}</span>
                    ) : (
                      <Link
                        href={datasetHref(dataset.id, `?version=${v.version}`)}
                        className="font-medium text-accent"
                      >
                        Version {v.version}
                      </Link>
                    )}
                    <VersionStatus status={v.status} />
                  </div>
                  <p className="text-ink-muted">
                    {v.status === 'invalid'
                      ? `${v.issueCount} ${v.issueCount === 1 ? 'problem' : 'problems'}`
                      : `${v.rowCount} ${v.rowCount === 1 ? 'row' : 'rows'}`}
                    {' · '}
                    {person(v.createdBy)}, {formatDate(v.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          </Section>
        </aside>
      </div>
    </>
  );
}
