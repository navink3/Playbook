/**
 * Datasets: spreadsheet upload, typed columns, row validation and versions, as hub_app against real
 * PostgreSQL. Storage is a temporary folder.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@playbook/contracts';
import { createDatabase } from '@playbook/db';
import { seedPlatformData } from '@playbook/ontology';
import {
  MAX_DATASET_ISSUES,
  configureFileStorage,
  createDataset,
  createLocalFileStorage,
  extractFileText,
  getDataset,
  getDatasetVersion,
  getFile,
  getFileText,
  listDatasetRows,
  listDatasetVersions,
  listDatasets,
  previewDataset,
  readFileContent,
  readFileExcerpt,
  uploadDatasetVersion,
  uploadFile,
  type DatasetColumn,
} from '../src/index.js';
import { createHarness, expectPlaybookError, type Harness } from './fixtures.js';
import { makeXlsx, temporaryStorageRoot } from './files-fixtures.js';

let h: Harness;
let orgA: string;
let orgB: string;
let editorA: Actor;
let ownerB: Actor;
let storageRoot: { root: string; remove(): Promise<void> };

beforeAll(async () => {
  h = await createHarness();
  const owner = createDatabase(h.tdb.ownerUrl, { max: 1 });
  await seedPlatformData(owner.db);
  await owner.close();
  orgA = await h.createOrganisation({ name: 'Alpha' });
  orgB = await h.createOrganisation({ name: 'Bravo' });
  editorA = await h.createMember(orgA, 'editor');
  ownerB = await h.createMember(orgB, 'owner');
  storageRoot = await temporaryStorageRoot();
  configureFileStorage(createLocalFileStorage(join(storageRoot.root, 'store')));
});

afterAll(async () => {
  configureFileStorage(null);
  await h?.close();
  await storageRoot?.remove();
});

const csv = (text: string) => new Uint8Array(Buffer.from(text, 'utf8'));

const SALES_COLUMNS: DatasetColumn[] = [
  { key: 'customer', label: 'Customer', kind: 'text' },
  { key: 'revenue', label: 'Revenue', kind: 'quantity', unit: 'GBP' },
  { key: 'orders', label: 'Orders', kind: 'number' },
  { key: 'since', label: 'Customer since', kind: 'date' },
  { key: 'active', label: 'Active', kind: 'boolean' },
];
const SALES_HEADER = 'Customer,Revenue,Orders,Customer since,Active\n';

describe('row validation', () => {
  it('A wrong column type or unknown unit is rejected with row and column', async () => {
    const { dataset, version } = await createDataset(h.db, editorA, {
      name: 'Customer sales',
      fileName: 'sales.csv',
      columns: SALES_COLUMNS,
      bytes: csv(
        SALES_HEADER +
          'Acme,"£12,000",14,2024-03-01,yes\n' +
          'Brightline,12 zorkmids,3,01/02/2025,no\n' +
          'Coldharbour,500,many,2025-06-30,yes\n' +
          'Dunmore,5 kg,2,31/02/2026,maybe\n',
      ),
    });
    expect(version.status).toBe('invalid');
    expect(version.rowCount).toBe(4);
    expect(version.issues.map(({ field, code }) => ({ field, code }))).toEqual([
      { field: '/rows/2/revenue', code: 'unknown-unit' },
      { field: '/rows/3/orders', code: 'wrong-type' },
      { field: '/rows/4/revenue', code: 'unit-mismatch' },
      { field: '/rows/4/since', code: 'wrong-type' },
      { field: '/rows/4/active', code: 'wrong-type' },
    ]);
    // Each message names the row (and where it is in the spreadsheet) and the column.
    expect(version.issues[0]!.message).toBe(
      'Row 2 (spreadsheet row 3), Revenue: This unit is not recognised. "zorkmids" is not in the list of units. This column is in Pound sterling.',
    );
    expect(version.issues[1]!.message).toBe(
      'Row 3 (spreadsheet row 4), Orders: This is the wrong kind of value. Expected a number, but found "many".',
    );
    expect(version.issues[2]!.message).toMatch(/^Row 4 .*, Revenue: This unit cannot be used here/);

    // A version with errors is stored, with its issues, but never becomes current.
    expect(dataset.currentVersion).toBeNull();
    const stored = await getDatasetVersion(h.db, editorA, { datasetId: dataset.id, version: 1 });
    expect(stored).toMatchObject({ status: 'invalid', issues: version.issues });
    expect(
      (await listDatasetRows(h.db, editorA, { datasetId: dataset.id, version: 1 })).items,
    ).toEqual([]);
    await expectPlaybookError(
      getDatasetVersion(h.db, editorA, { datasetId: dataset.id }),
      'NOT_FOUND',
    );

    // The same from an Excel file with typed cells: text in a number column, a date in a yes/no
    // column.
    const fromExcel = await createDataset(h.db, editorA, {
      fileName: 'sales.xlsx',
      columns: SALES_COLUMNS,
      bytes: makeXlsx([
        ['Customer', 'Revenue', 'Orders', 'Customer since', 'Active'],
        ['Acme', 12000, 14, { date: '2024-03-01' }, true],
        ['Brightline', '300 USD', 'n/a', { date: '2025-02-01' }, { date: '2025-02-01' }],
      ]),
    });
    expect(fromExcel.version.issues.map(({ field, code }) => ({ field, code }))).toEqual([
      { field: '/rows/2/revenue', code: 'unit-mismatch' },
      { field: '/rows/2/orders', code: 'wrong-type' },
      { field: '/rows/2/active', code: 'wrong-type' },
    ]);
    expect(fromExcel.version.issues[1]!.message).toMatch(/^Row 2 \(spreadsheet row 3\), Orders:/);

    // An unknown unit on a column itself is refused before anything is stored.
    const before = await h.owner.query(`select count(*)::int as n from datasets`);
    const badColumn = await expectPlaybookError(
      createDataset(h.db, editorA, {
        fileName: 'weights.csv',
        bytes: csv('Item,Weight\nCrate,12\n'),
        columns: [
          { key: 'item', label: 'Item', kind: 'text' },
          { key: 'weight', label: 'Weight', kind: 'quantity', unit: 'stone-age' },
        ],
      }),
      'VALIDATION_FAILED',
    );
    expect(badColumn.details?.issues).toEqual([
      expect.objectContaining({ field: '/columns/1/unit', code: 'unknown-unit' }),
    ]);
    await expectPlaybookError(
      createDataset(h.db, editorA, {
        fileName: 'weights.csv',
        bytes: csv('Item,Weight\nCrate,12\n'),
        columns: [{ key: 'item', label: 'Item', kind: 'text' }],
      }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      createDataset(h.db, editorA, {
        fileName: 'weights.csv',
        bytes: csv('Item,Weight\nCrate,12\n'),
        columns: [
          { key: 'item', label: 'Item', kind: 'text' },
          { key: 'weight', label: 'Weight', kind: 'currency' },
        ],
      }),
      'VALIDATION_FAILED',
    );
    const after = await h.owner.query(`select count(*)::int as n from datasets`);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('stores valid rows typed: quantities in the column unit, dates, yes/no and empty cells', async () => {
    const { dataset, version } = await createDataset(h.db, editorA, {
      fileName: 'Shipments.csv',
      columns: [
        { key: 'item', label: 'Item', kind: 'text' },
        { key: 'weight', label: 'Weight', kind: 'quantity', unit: 'kg' },
        { key: 'shipped', label: 'Shipped', kind: 'date' },
        { key: 'insured', label: 'Insured', kind: 'boolean' },
        { key: 'margin', label: 'Margin', kind: 'quantity', unit: 'ratio' },
      ],
      bytes: csv(
        'Item;Weight;Shipped;Insured;Margin\nCrate;500 g;31/03/2026;Y;12%\nPallet;1,250;2026-04-01;;0.2\n\n',
      ),
    });
    expect(version).toMatchObject({ status: 'valid', version: 1, rowCount: 2, issues: [] });
    expect(dataset).toMatchObject({ name: 'Shipments', currentVersion: 1 });
    const rows = await listDatasetRows(h.db, editorA, { datasetId: dataset.id });
    expect(rows.items).toEqual([
      {
        rowNumber: 1,
        data: {
          item: 'Crate',
          weight: { value: 0.5, unit: 'kg' },
          shipped: '2026-03-31',
          insured: true,
          margin: { value: 0.12, unit: 'ratio' },
        },
      },
      {
        rowNumber: 2,
        data: {
          item: 'Pallet',
          weight: { value: 1250, unit: 'kg' },
          shipped: '2026-04-01',
          insured: null,
          margin: { value: 0.2, unit: 'ratio' },
        },
      },
    ]);
  });

  it('lists at most MAX_DATASET_ISSUES problems, then how many more there were', async () => {
    const lines = Array.from({ length: MAX_DATASET_ISSUES + 5 }, (_, i) => `x${i}`).join('\n');
    const { version } = await createDataset(h.db, editorA, {
      fileName: 'counts.csv',
      columns: [{ key: 'count', label: 'Count', kind: 'number' }],
      bytes: csv(`Count\n${lines}\n`),
    });
    expect(version.issues).toHaveLength(MAX_DATASET_ISSUES + 1);
    expect(version.issues[MAX_DATASET_ISSUES]).toMatchObject({ field: '/rows', code: 'invalid' });
    expect(version.issues[MAX_DATASET_ISSUES]!.message).toMatch(/5 more problems/);
  });
});

describe('column suggestions', () => {
  it('suggests a mapping from the header and sample rows', async () => {
    const preview = await previewDataset(h.db, editorA, {
      fileName: 'pipeline.xlsx',
      bytes: makeXlsx([
        ['Deal', 'Value (GBP)', 'Weight', 'Closes', 'Won', 'Seats', 'Notes', null],
        ['Acme', 12000, '1.5 tonne', { date: '2026-05-01' }, 'yes', 12, 'Renewal'],
        ['Brightline', 8000, '900 kg', { date: '2026-06-15' }, 'no', 3, 42],
        [null, null, null, null, null, null, null, null],
        ['Coldharbour', 450, '20 kg', '2026-07-01', 'Yes', 7, 'New'],
      ]),
    });
    expect(preview.header).toEqual([
      'Deal',
      'Value (GBP)',
      'Weight',
      'Closes',
      'Won',
      'Seats',
      'Notes',
    ]);
    expect(preview.rowCount).toBe(3);
    expect(preview.sampleRows[0]).toEqual({
      rowNumber: 1,
      cells: ['Acme', 12000, '1.5 tonne', '2026-05-01', 'yes', 12, 'Renewal'],
    });
    expect(preview.suggestedColumns).toEqual([
      { key: 'deal', label: 'Deal', kind: 'text' },
      { key: 'value_gbp', label: 'Value (GBP)', kind: 'quantity', unit: 'GBP' },
      { key: 'weight', label: 'Weight', kind: 'quantity', unit: 'tonne' },
      { key: 'closes', label: 'Closes', kind: 'date' },
      { key: 'won', label: 'Won', kind: 'boolean' },
      { key: 'seats', label: 'Seats', kind: 'number' },
      { key: 'notes', label: 'Notes', kind: 'text' },
    ]);
    // Nothing is stored by a preview.
    const files = await h.owner.query(
      `select count(*)::int as n from files where name = 'pipeline.xlsx'`,
    );
    expect(files.rows[0].n).toBe(0);

    // Uploading without columns uses the suggestion.
    const { version } = await createDataset(h.db, editorA, {
      fileName: 'pipeline.csv',
      bytes: csv('Deal,Amount,Amount\nAcme,£1200,3\nBrightline,£800,4\n'),
    });
    expect(version.columns).toEqual([
      { key: 'deal', label: 'Deal', kind: 'text' },
      { key: 'amount', label: 'Amount', kind: 'quantity', unit: 'GBP' },
      { key: 'amount_2', label: 'Amount', kind: 'number' },
    ]);
    expect(version.status).toBe('valid');
  });
});

describe('versions', () => {
  it('Re-uploading creates a new dataset version; the old one stays readable', async () => {
    const first = await createDataset(h.db, editorA, {
      name: 'Monthly sales',
      description: 'Sales by customer, from the finance system.',
      fileName: 'sales-march.csv',
      columns: SALES_COLUMNS,
      bytes: csv(SALES_HEADER + 'Acme,12000,14,2024-03-01,yes\nBrightline,800,3,2025-02-01,no\n'),
    });
    expect(first.version).toMatchObject({ version: 1, status: 'valid' });
    const datasetId = first.dataset.id;

    // Version 2 from Excel, with the same header: the current columns are kept.
    const second = await uploadDatasetVersion(h.db, editorA, {
      datasetId,
      fileName: 'sales-april.xlsx',
      bytes: makeXlsx([
        ['Customer', 'Revenue', 'Orders', 'Customer since', 'Active'],
        ['Acme', 13500, 16, { date: '2024-03-01' }, true],
        ['Brightline', 950, 4, { date: '2025-02-01' }, false],
        ['Coldharbour', 400, 1, { date: '2026-04-02' }, true],
      ]),
    });
    expect(second).toMatchObject({
      version: 2,
      status: 'valid',
      rowCount: 3,
      columns: SALES_COLUMNS,
    });
    expect((await getDataset(h.db, editorA, { datasetId })).currentVersion).toBe(2);

    // Version 1 is unchanged and readable.
    const v1 = await getDatasetVersion(h.db, editorA, { datasetId, version: 1 });
    expect(v1).toEqual(first.version);
    const v1Rows = await listDatasetRows(h.db, editorA, { datasetId, version: 1 });
    expect(v1Rows.items.map((r) => r.data.revenue)).toEqual([
      { value: 12000, unit: 'GBP' },
      { value: 800, unit: 'GBP' },
    ]);
    const v2Rows = await listDatasetRows(h.db, editorA, { datasetId, limit: 2 });
    expect(v2Rows.items.map((r) => r.data.customer)).toEqual(['Acme', 'Brightline']);
    const page2 = await listDatasetRows(h.db, editorA, {
      datasetId,
      limit: 2,
      cursor: v2Rows.nextCursor,
    });
    expect(page2).toEqual({
      items: [
        {
          rowNumber: 3,
          data: {
            customer: 'Coldharbour',
            revenue: { value: 400, unit: 'GBP' },
            orders: 1,
            since: '2026-04-02',
            active: true,
          },
        },
      ],
    });

    // A failed version 3 is stored, and version 2 stays current.
    const third = await uploadDatasetVersion(h.db, editorA, {
      datasetId,
      fileName: 'sales-may.csv',
      bytes: csv(SALES_HEADER + 'Acme,lots,16,2024-03-01,yes\n'),
    });
    expect(third).toMatchObject({ version: 3, status: 'invalid' });
    expect(third.issues).toEqual([
      expect.objectContaining({ field: '/rows/1/revenue', code: 'wrong-type' }),
    ]);
    expect((await getDataset(h.db, editorA, { datasetId })).currentVersion).toBe(2);
    expect((await getDatasetVersion(h.db, editorA, { datasetId })).version).toBe(2);

    // Each version has its own file as its source, recording uploader and time.
    const versions = await listDatasetVersions(h.db, editorA, { datasetId });
    expect(versions.map((v) => [v.version, v.status, v.issueCount])).toEqual([
      [3, 'invalid', 1],
      [2, 'valid', 0],
      [1, 'valid', 0],
    ]);
    const fileIds = new Set(versions.map((v) => v.fileId));
    expect(fileIds.size).toBe(3);
    for (const v of versions) {
      expect(v.source).toEqual({ kind: 'file', fileId: v.fileId });
      expect(v.createdBy).toBe(editorA.id);
      const file = await getFile(h.db, editorA, { fileId: v.fileId! });
      expect(file).toMatchObject({ uploadedBy: editorA.id, textStatus: 'none' });
      expect(Date.parse(file.createdAt)).not.toBeNaN();
    }
    const original = await readFileContent(h.db, editorA, { fileId: first.version.fileId! });
    expect(Buffer.from(original.bytes).toString()).toContain('Brightline,800');

    // New columns can be set on re-upload.
    const fourth = await uploadDatasetVersion(h.db, editorA, {
      datasetId,
      fileName: 'sales-june.csv',
      bytes: csv('Customer,Revenue\nAcme,14000\n'),
    });
    expect(fourth.columns).toEqual([
      { key: 'customer', label: 'Customer', kind: 'text' },
      { key: 'revenue', label: 'Revenue', kind: 'number' },
    ]);
    expect(fourth.version).toBe(4);
    await expectPlaybookError(
      getDatasetVersion(h.db, editorA, { datasetId, version: 9 }),
      'NOT_FOUND',
    );
  });

  it('lets viewers read but not upload, and pages the organisation’s datasets', async () => {
    const viewer = await h.createMember(orgA, 'viewer');
    const all = await listDatasets(h.db, viewer, {});
    expect(all.items.length).toBeGreaterThan(2);
    expect(all.items.every((d) => d.orgId === orgA)).toBe(true);
    // Ordered by name, in the database's collation.
    expect(all.items.map((d) => d.name)).toContain('Monthly sales');
    const firstPage = await listDatasets(h.db, viewer, { limit: 2 });
    const secondPage = await listDatasets(h.db, viewer, { limit: 2, cursor: firstPage.nextCursor });
    expect([...firstPage.items, ...secondPage.items].map((d) => d.id)).toEqual(
      all.items.slice(0, 4).map((d) => d.id),
    );
    await expectPlaybookError(
      listDatasets(h.db, viewer, { cursor: 'not-a-cursor' }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      createDataset(h.db, viewer, { fileName: 'x.csv', bytes: csv('A\n1\n') }),
      'FORBIDDEN',
    );
  });
});

describe('isolation', () => {
  it("One organisation cannot read another's files or datasets (NOT_FOUND)", async () => {
    const file = await uploadFile(h.db, editorA, {
      fileName: 'Board minutes.txt',
      bytes: csv('Confidential: we plan to acquire Bravo.'),
    });
    const { dataset } = await createDataset(h.db, editorA, {
      name: 'Payroll',
      fileName: 'payroll.csv',
      bytes: csv('Name,Salary (GBP)\nAlex,52000\n'),
    });
    const datasetId = dataset.id;
    const fileId = file.id;

    const reads: (() => Promise<unknown>)[] = [
      () => getFile(h.db, ownerB, { fileId }),
      () => readFileContent(h.db, ownerB, { fileId }),
      () => getFileText(h.db, ownerB, { fileId }),
      () => readFileExcerpt(h.db, ownerB, { fileId, location: { start: 0, end: 20 } }),
      () => extractFileText(h.db, ownerB, { fileId }),
      () => getDataset(h.db, ownerB, { datasetId }),
      () => getDatasetVersion(h.db, ownerB, { datasetId, version: 1 }),
      () => listDatasetVersions(h.db, ownerB, { datasetId }),
      () => listDatasetRows(h.db, ownerB, { datasetId, version: 1 }),
      () =>
        uploadDatasetVersion(h.db, ownerB, {
          datasetId,
          fileName: 'payroll.csv',
          bytes: csv('Name,Salary (GBP)\nAlex,1\n'),
        }),
      () => listDatasets(h.db, ownerB, { orgId: orgA }),
      () => uploadFile(h.db, ownerB, { orgId: orgA, fileName: 'x.txt', bytes: csv('x') }),
      () => createDataset(h.db, ownerB, { orgId: orgA, fileName: 'x.csv', bytes: csv('A\n1\n') }),
    ];
    for (const read of reads) {
      const error = await expectPlaybookError(read(), 'NOT_FOUND');
      expect(JSON.stringify(error.toJSON())).not.toMatch(/acquire|Payroll|52000|Board minutes/);
    }
    // Missing ids look the same as other organisations' ids.
    await expectPlaybookError(
      getFile(h.db, ownerB, { fileId: '00000000-0000-4000-8000-000000000000' }),
      'NOT_FOUND',
    );
    // B's own listing holds none of A's datasets.
    expect((await listDatasets(h.db, ownerB, {})).items).toEqual([]);

    // The same holds for an agent of B, and the refusals are audited as denials.
    const agentB = await h.createAgent(orgB, ownerB.id, 'editor');
    await expectPlaybookError(
      getDataset(
        h.db,
        { kind: 'agent', id: agentB, orgId: orgB, onBehalfOf: ownerB.id },
        { datasetId },
      ),
      'NOT_FOUND',
    );
    const denied = (await h.auditRows({ actorId: ownerB.id })).filter((r) => r.result === 'denied');
    expect(denied.length).toBeGreaterThanOrEqual(reads.length);

    // A still reads its own.
    expect((await getFile(h.db, editorA, { fileId })).name).toBe('Board minutes.txt');
    expect((await getDataset(h.db, editorA, { datasetId })).name).toBe('Payroll');
  });
});
