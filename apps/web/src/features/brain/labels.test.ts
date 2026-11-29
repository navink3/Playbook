import { describe, expect, it } from 'vitest';
import { findBannedTerms, type PlaybookErrorShape } from '@playbook/contracts';
import {
  BRAIN_BASIS_OPTIONS,
  COLUMN_KIND_LABELS,
  NEW_FACT_BASIS,
  connectorSourceFrom,
  datasetSourceFrom,
  datasetSourceValue,
  documentSourceFrom,
  externalSourceFrom,
  formatBytes,
  isBrainBasis,
  rowProblems,
  splitIssues,
} from './labels';
import {
  CATEGORY_LABELS,
  RISK_LABELS,
  catalogueOrder,
  credentialsFrom,
} from '../connections/labels';

describe('Company Brain screen rules', () => {
  it('offers every basis but "from the author", and starts a new fact as an assumption', () => {
    expect(BRAIN_BASIS_OPTIONS.map((o) => o.value).sort()).toEqual([
      'assumption',
      'industry-knowledge',
      'verified-fact',
    ]);
    expect(NEW_FACT_BASIS).toBe('assumption');
    expect(isBrainBasis('expert-knowledge')).toBe(false);
    expect(isBrainBasis('verified-fact')).toBe(true);
  });

  it('puts each problem of a fact beside the field or control it belongs to', () => {
    const error: PlaybookErrorShape = {
      code: 'VALIDATION_FAILED',
      message: 'Some information is missing or not valid.',
      details: {
        issues: [
          { field: '/entry/data/name', code: 'required', message: 'This is required.' },
          { field: '/provenance/basis', code: 'required', message: 'Say what this rests on.' },
          { field: '/provenance/sources', code: 'required', message: 'Add a source.' },
          { field: '/provenance/sources/1/datasetId', code: 'invalid-reference', message: 'Gone.' },
          { field: '/document', code: 'invalid', message: 'Not a document.' },
          { field: '/entry/typeId', code: 'invalid', message: 'Not recognised.' },
        ],
      },
    };
    const split = splitIssues(error);
    expect(split.data.map((i) => i.field)).toEqual(['/name']);
    expect(split.basis).toHaveLength(1);
    expect(split.sources.map((i) => i.field)).toEqual([
      '/provenance/sources',
      '/provenance/sources/1/datasetId',
      '/document',
    ]);
    expect(split.other.map((i) => i.field)).toEqual(['/entry/typeId']);
    // A single-field error without a list of issues.
    expect(
      splitIssues({ code: 'FILE_TOO_LARGE', message: 'Too large.', field: '/document' }).sources,
    ).toHaveLength(1);
    expect(splitIssues(null)).toEqual({ data: [], basis: [], sources: [], other: [] });
  });

  it('turns the sources chosen on screen into provenance sources', () => {
    const id = '0b6f3f4e-6f0e-4d39-9f56-1f2a3b4c5d6e';
    expect(datasetSourceFrom(datasetSourceValue(id, 3, 'revenue'))).toEqual({
      kind: 'dataset',
      datasetId: id,
      version: 3,
      column: 'revenue',
    });
    expect(datasetSourceFrom(datasetSourceValue(id, 1))).toEqual({
      kind: 'dataset',
      datasetId: id,
      version: 1,
    });
    expect(datasetSourceFrom('')).toBeUndefined();
    expect(connectorSourceFrom(`${id}:list-records`, '2026-11-22T10:00:00.000Z')).toEqual({
      kind: 'connector',
      connectionId: id,
      toolId: 'list-records',
      retrievedAt: '2026-11-22T10:00:00.000Z',
    });
    expect(connectorSourceFrom('', 'now')).toBeUndefined();
    expect(externalSourceFrom('  Grocer report ', ' https://example.com ')).toEqual({
      kind: 'external',
      title: 'Grocer report',
      url: 'https://example.com',
    });
    expect(externalSourceFrom(' ', 'https://example.com')).toBeUndefined();
    // A document already uploaded.
    const fileId = '0b6d2f8e-5c1a-4d3e-9f7a-2b8c4d6e8f10';
    expect(documentSourceFrom(fileId)).toEqual({ kind: 'file', fileId });
    expect(documentSourceFrom('')).toBeUndefined();
    expect(documentSourceFrom('../etc/passwd')).toBeUndefined();
  });

  it('shows the problems of a spreadsheet by row and column', () => {
    const columns = [
      { key: 'revenue_gbp', label: 'Revenue (GBP)' },
      { key: 'orders', label: 'Orders' },
    ];
    expect(
      rowProblems(
        [
          {
            field: '/rows/2/revenue_gbp',
            code: 'wrong-type',
            message: 'Row 2 (spreadsheet row 3), Revenue (GBP): This is not a number.',
          },
          { field: '/rows/3/orders', code: 'wrong-type', message: 'Orders: Not a number.' },
          { field: '/rows', code: 'invalid', message: 'And 12 more problems.' },
        ],
        columns,
      ),
    ).toEqual([
      { row: 2, sheetRow: 3, column: 'Revenue (GBP)', problem: 'This is not a number.' },
      { row: 3, column: 'Orders', problem: 'Orders: Not a number.' },
      { problem: 'And 12 more problems.' },
    ]);
  });

  it('formats file sizes', () => {
    expect(formatBytes(820)).toBe('820 bytes');
    expect(formatBytes(14 * 1024)).toBe('14 KB');
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB');
  });
});

describe('connected app screen rules', () => {
  it('lists available apps first, then by name', () => {
    const app = (id: string, name: string, status: 'available' | 'not-yet-available') => ({
      id,
      version: 1,
      name,
      category: 'other' as const,
      description: '',
      status,
      tools: [],
    });
    expect(
      catalogueOrder([
        app('xero', 'Xero', 'not-yet-available'),
        app('sage', 'Sage', 'not-yet-available'),
        app('hub-test', 'Test app', 'available'),
      ]).map((a) => a.id),
    ).toEqual(['hub-test', 'sage', 'xero']);
  });

  it('reads the access details a connect form sends', () => {
    const form = new FormData();
    form.set('name', 'Test app');
    form.set('credential:apiKey', 'a-long-key');
    expect(credentialsFrom(form)).toEqual({ apiKey: 'a-long-key' });
    expect(credentialsFrom(new FormData())).toBeUndefined();
  });

  it('uses no banned word in its screen words', () => {
    const words = [
      ...BRAIN_BASIS_OPTIONS.flatMap((o) => [o.label, o.description]),
      ...Object.values(COLUMN_KIND_LABELS),
      ...Object.values(CATEGORY_LABELS),
      ...Object.values(RISK_LABELS).flatMap((r) => [r.label, r.description]),
    ];
    for (const word of words) expect(findBannedTerms(word)).toEqual([]);
  });
});
