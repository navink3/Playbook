/**
 * Screen words and small rules for the Company Brain and data screens. Safe for client
 * components: no services, no contract data files.
 */
import {
  STATUS_LABELS,
  type Basis,
  type EntryTypeDefinition,
  type HubErrorShape,
  type SourceRef,
  type ValidationIssue,
} from '@hub/contracts';

/** The bases a Company Brain fact may rest on, in the order offered, with what each means (C4). */
export const BRAIN_BASIS_OPTIONS: readonly { value: Basis; label: string; description: string }[] =
  [
    {
      value: 'verified-fact',
      label: STATUS_LABELS.basis['verified-fact'],
      description: 'Confirmed from company data, or stated by someone in the company.',
    },
    {
      value: 'assumption',
      label: STATUS_LABELS.basis.assumption,
      description: 'Believed, not confirmed. It stays on the list of things to confirm.',
    },
    {
      value: 'industry-knowledge',
      label: STATUS_LABELS.basis['industry-knowledge'],
      description: 'True of many companies in your industry; not checked for yours.',
    },
  ];

/** The basis a new fact starts with: an assumption, until someone confirms it (C4 decision 1). */
export const NEW_FACT_BASIS: Basis = 'assumption';

/** Whether a value is one of the bases a brain fact may have. */
export function isBrainBasis(value: unknown): value is Basis {
  return BRAIN_BASIS_OPTIONS.some((o) => o.value === value);
}

/** The problems of a brain fact, split by where the screen shows them. */
export interface SplitIssues {
  /** Problems with the entry's fields, with paths relative to its data (as SchemaForm takes). */
  data: ValidationIssue[];
  /** What the fact rests on: the basis. */
  basis: ValidationIssue[];
  /** Its sources, including a document being uploaded. */
  sources: ValidationIssue[];
  /** Anything else, shown with the form's message. */
  other: ValidationIssue[];
}

/**
 * Sorts the problems checkBrainEntry and putDraftEntry report (/entry/data/..., /provenance/...)
 * into the places the editor shows them.
 */
export function splitIssues(error: HubErrorShape | null | undefined): SplitIssues {
  const out: SplitIssues = { data: [], basis: [], sources: [], other: [] };
  if (!error) return out;
  const issues =
    error.details?.issues ??
    (error.field !== undefined
      ? [{ field: error.field, code: 'invalid', message: error.message }]
      : []);
  for (const issue of issues as ValidationIssue[]) {
    const field = issue.field;
    if (field.startsWith('/entry/data/')) out.data.push({ ...issue, field: field.slice(11) });
    else if (field === '/provenance/basis') out.basis.push(issue);
    else if (field.startsWith('/provenance') || field === '/document') out.sources.push(issue);
    else out.other.push(issue);
  }
  return out;
}

// ------------------------------------------------------------ sources chosen on screen

/** A dataset, or one of its columns, offered as a source: "<datasetId>:<version>[:<column>]". */
export function datasetSourceValue(datasetId: string, version: number, column?: string): string {
  return column ? `${datasetId}:${version}:${column}` : `${datasetId}:${version}`;
}

/** The dataset source a chosen option stands for; undefined when nothing was chosen. */
export function datasetSourceFrom(value: string): SourceRef | undefined {
  const [datasetId, version, column] = value.split(':');
  const number = Number(version);
  if (!datasetId || !Number.isInteger(number) || number < 1) return undefined;
  return { kind: 'dataset', datasetId, version: number, ...(column ? { column } : {}) };
}

/** A connected app's tool offered as a source: "<connectionId>:<toolId>". */
export function connectorSourceValue(connectionId: string, toolId: string): string {
  return `${connectionId}:${toolId}`;
}

/** The connected-app source a chosen option stands for, retrieved now. */
export function connectorSourceFrom(value: string, retrievedAt: string): SourceRef | undefined {
  const at = value.indexOf(':');
  if (at <= 0 || at === value.length - 1) return undefined;
  return {
    kind: 'connector',
    connectionId: value.slice(0, at),
    toolId: value.slice(at + 1),
    retrievedAt,
  };
}

/** A document already uploaded, chosen by its id; undefined when none was chosen. */
export function documentSourceFrom(fileId: string): SourceRef | undefined {
  const id = fileId.trim();
  return /^[0-9a-f-]{36}$/i.test(id) ? { kind: 'file', fileId: id } : undefined;
}

/** An outside publication, when a title was typed; its address only when it is a web address. */
export function externalSourceFrom(title: string, url: string): SourceRef | undefined {
  const name = title.trim();
  if (!name) return undefined;
  const address = url.trim();
  return { kind: 'external', title: name, ...(address ? { url: address } : {}) };
}

// ------------------------------------------------------------ relationships

/** The words for a relationship kind, from the relationship type's own choice labels. */
export function relationLabel(type: EntryTypeDefinition | undefined, kind: string): string {
  const field = type?.fields.find((f) => f.key === 'relationKind');
  if (field?.kind === 'choice') return field.options.find((o) => o.value === kind)?.label ?? kind;
  return kind;
}

// ------------------------------------------------------------ dataset problems

/** One problem in an uploaded spreadsheet, by row and column. */
export interface RowProblem {
  /** The data row, counting from 1 under the header; undefined for a problem with the whole file. */
  row?: number;
  /** The row as numbered in the spreadsheet itself, when the message gives it. */
  sheetRow?: number;
  /** The column's label; undefined when the problem is not about one column. */
  column?: string;
  problem: string;
}

/**
 * The problems of a dataset version, by row and column. Paths are /rows/<n>/<column key>
 * (WP-09); messages begin "Row n (spreadsheet row m), <column>:", which the table shows in
 * its own columns.
 */
export function rowProblems(
  issues: readonly ValidationIssue[],
  columns: readonly { key: string; label: string }[],
): RowProblem[] {
  return issues.map((issue) => {
    const match = /^\/rows\/(\d+)(?:\/(.+))?$/.exec(issue.field);
    if (!match) return { problem: issue.message };
    const row = Number(match[1]);
    const key = match[2];
    const column = key ? (columns.find((c) => c.key === key)?.label ?? key) : undefined;
    let problem = issue.message;
    let sheetRow: number | undefined;
    const prefix = /^Row \d+(?: \(spreadsheet row (\d+)\))?,?\s*/.exec(problem);
    if (prefix) {
      if (prefix[1]) sheetRow = Number(prefix[1]);
      problem = problem.slice(prefix[0].length);
      if (column && problem.startsWith(`${column}: `)) problem = problem.slice(column.length + 2);
    }
    return {
      row,
      ...(sheetRow !== undefined ? { sheetRow } : {}),
      ...(column !== undefined ? { column } : {}),
      problem,
    };
  });
}

/** The column kinds a dataset may have, in screen words. */
export const COLUMN_KIND_LABELS = {
  text: 'Text',
  number: 'Number',
  quantity: 'Amount with a unit',
  date: 'Date',
  boolean: 'Yes or no',
} as const;

export type ColumnKind = keyof typeof COLUMN_KIND_LABELS;

/** Whether a value is a column kind. */
export function isColumnKind(value: unknown): value is ColumnKind {
  return typeof value === 'string' && value in COLUMN_KIND_LABELS;
}

/** A file size as people read it: "820 bytes", "14 KB", "2.5 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
