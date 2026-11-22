/**
 * Provenance checks (C4 PROVENANCE_RULES) for the records a content write carries: one
 * EntryProvenance per entry added or changed, sources that are pointers only, Company Brain
 * entries with a source and a basis other than "from the author", industry pack entries with the
 * industry-knowledge basis only, and AI proposals with a source and the person who accepted them.
 */
import {
  AI_INVOLVEMENT,
  BASES,
  ISSUE_CODES,
  SOURCE_KINDS,
  validationError,
  type IssueCode,
  type RepositoryKind,
  type ValidationIssue,
} from '@hub/contracts';

export interface CheckProvenanceOptions {
  /**
   * The entries the write adds or changes. When given, each needs exactly one record and no record
   * may name another entry (C4 every-change-has-provenance).
   */
  changedEntryIds?: readonly string[];
  /** JSON Pointer the records sit at, for issue paths. Defaults to /provenance. */
  path?: string;
}

type Field = 'string' | 'date' | 'integer' | 'location' | 'rows' | 'url';

/** The fields of each SourceRef variant: required or optional, and their kind. Nothing else is allowed. */
const SOURCE_FIELDS: Record<
  (typeof SOURCE_KINDS)[number],
  Record<string, { type: Field; required: boolean }>
> = {
  entry: {
    repositoryId: { type: 'string', required: true },
    entryId: { type: 'string', required: true },
    commitId: { type: 'string', required: true },
    fieldPath: { type: 'string', required: false },
  },
  file: {
    fileId: { type: 'string', required: true },
    location: { type: 'location', required: false },
  },
  dataset: {
    datasetId: { type: 'string', required: true },
    version: { type: 'integer', required: true },
    column: { type: 'string', required: false },
    rows: { type: 'rows', required: false },
  },
  connector: {
    connectionId: { type: 'string', required: true },
    toolId: { type: 'string', required: true },
    retrievedAt: { type: 'date', required: true },
  },
  person: {
    userId: { type: 'string', required: true },
    statedAt: { type: 'date', required: true },
  },
  'capture-answer': {
    sessionId: { type: 'string', required: true },
    answerId: { type: 'string', required: true },
    location: { type: 'location', required: false },
  },
  external: {
    title: { type: 'string', required: true },
    url: { type: 'url', required: false },
    publishedAt: { type: 'date', required: false },
    retrievedAt: { type: 'date', required: false },
  },
  run: {
    runId: { type: 'string', required: true },
    stepId: { type: 'string', required: false },
  },
};

const RECORD_FIELDS = new Set(['entryId', 'basis', 'sources', 'ai', 'aiCallId', 'acceptedBy']);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonNegativeInteger = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

class IssueList {
  readonly items: ValidationIssue[] = [];
  add(field: string, code: IssueCode, message?: string): void {
    this.items.push({ field, code, message: message ?? ISSUE_CODES[code] });
  }
}

function checkLocation(value: unknown, at: string, issues: IssueList): void {
  if (!isRecord(value)) return issues.add(at, 'wrong-type');
  for (const key of Object.keys(value))
    if (!['start', 'end', 'page'].includes(key)) issues.add(`${at}/${key}`, 'unknown-field');
  for (const key of ['start', 'end', 'page'] as const)
    if (value[key] !== undefined && !isNonNegativeInteger(value[key]))
      issues.add(`${at}/${key}`, 'wrong-type');
  if (
    isNonNegativeInteger(value.start) &&
    isNonNegativeInteger(value.end) &&
    value.end < value.start
  )
    issues.add(`${at}/end`, 'out-of-range', 'The end of a location cannot be before its start.');
}

function checkField(type: Field, value: unknown, at: string, issues: IssueList): void {
  switch (type) {
    case 'string':
      if (!isNonEmptyString(value)) issues.add(at, 'wrong-type');
      return;
    case 'date':
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value)))
        issues.add(at, 'invalid-format');
      return;
    case 'url':
      if (typeof value !== 'string' || !URL.canParse(value)) issues.add(at, 'invalid-format');
      return;
    case 'integer':
      if (!Number.isInteger(value) || (value as number) < 1) issues.add(at, 'wrong-type');
      return;
    case 'location':
      return checkLocation(value, at, issues);
    case 'rows':
      if (!isRecord(value) || !isNonNegativeInteger(value.from) || !isNonNegativeInteger(value.to))
        issues.add(at, 'wrong-type');
      else if (value.to < value.from)
        issues.add(at, 'out-of-range', 'The last row cannot be before the first.');
      return;
  }
}

function checkSource(source: unknown, at: string, issues: IssueList): void {
  if (!isRecord(source)) return issues.add(at, 'wrong-type');
  const kind = source.kind as (typeof SOURCE_KINDS)[number];
  if (!SOURCE_KINDS.includes(kind)) return issues.add(`${at}/kind`, 'not-an-option');
  const fields = SOURCE_FIELDS[kind];
  // sources-are-pointers: a source holds ids and positions only, never quoted text.
  for (const key of Object.keys(source))
    if (key !== 'kind' && !(key in fields))
      issues.add(
        `${at}/${key}`,
        'unknown-field',
        'A source records where something is, never what it says.',
      );
  for (const [key, spec] of Object.entries(fields)) {
    const value = source[key];
    if (value === undefined) {
      if (spec.required) issues.add(`${at}/${key}`, 'required');
      continue;
    }
    checkField(spec.type, value, `${at}/${key}`, issues);
  }
}

/** Every problem with a set of provenance records, as C10 validation issues. Empty when valid. */
export function provenanceIssues(
  repositoryKind: RepositoryKind,
  records: unknown,
  options: CheckProvenanceOptions = {},
): ValidationIssue[] {
  const base = options.path ?? '/provenance';
  const issues = new IssueList();
  if (!Array.isArray(records)) {
    issues.add(base, 'required', 'Every entry added or changed needs its provenance.');
    return issues.items;
  }
  const seen = new Set<string>();
  records.forEach((record: unknown, i) => {
    const at = `${base}/${i}`;
    if (!isRecord(record)) return issues.add(at, 'wrong-type');
    for (const key of Object.keys(record))
      if (!RECORD_FIELDS.has(key)) issues.add(`${at}/${key}`, 'unknown-field');

    if (!isNonEmptyString(record.entryId)) issues.add(`${at}/entryId`, 'required');
    else if (seen.has(record.entryId))
      issues.add(`${at}/entryId`, 'not-unique', 'This entry has provenance twice.');
    else seen.add(record.entryId);

    const basis = record.basis as (typeof BASES)[number];
    if (basis === undefined) issues.add(`${at}/basis`, 'required');
    else if (!BASES.includes(basis)) issues.add(`${at}/basis`, 'not-an-option');

    const ai = record.ai as (typeof AI_INVOLVEMENT)[number];
    if (ai === undefined) issues.add(`${at}/ai`, 'required');
    else if (!AI_INVOLVEMENT.includes(ai)) issues.add(`${at}/ai`, 'not-an-option');

    for (const key of ['aiCallId', 'acceptedBy'] as const)
      if (record[key] !== undefined && !isNonEmptyString(record[key]))
        issues.add(`${at}/${key}`, 'wrong-type');

    const sources = record.sources;
    if (sources === undefined) issues.add(`${at}/sources`, 'required');
    else if (!Array.isArray(sources)) issues.add(`${at}/sources`, 'wrong-type');
    else sources.forEach((s: unknown, j) => checkSource(s, `${at}/sources/${j}`, issues));
    const sourceCount = Array.isArray(sources) ? sources.length : 0;

    // brain-needs-source
    if (repositoryKind === 'brain') {
      if (basis === 'expert-knowledge')
        issues.add(
          `${at}/basis`,
          'not-an-option',
          'Company Brain entries need a basis other than "From the author".',
        );
      if (Array.isArray(sources) && sourceCount === 0)
        issues.add(`${at}/sources`, 'too-short', 'Company Brain entries need at least one source.');
    }
    // Industry knowledge is about many companies, never a confirmed fact about one, and an
    // industry pack holds nothing else (change request 013): its stored basis is the badge
    // companies see.
    if (repositoryKind === 'industry' && BASES.includes(basis) && basis !== 'industry-knowledge')
      issues.add(
        `${at}/basis`,
        'not-an-option',
        'Everything in an industry pack is industry knowledge.',
      );
    // ai-needs-source
    if (ai !== undefined && ai !== 'none') {
      if (Array.isArray(sources) && sourceCount === 0)
        issues.add(
          `${at}/sources`,
          'too-short',
          'Anything AI suggested needs at least one source.',
        );
      if (record.acceptedBy === undefined)
        issues.add(
          `${at}/acceptedBy`,
          'required',
          'Anything AI suggested needs the person who accepted it.',
        );
    }
  });

  if (options.changedEntryIds) {
    const changed = new Set(options.changedEntryIds);
    records.forEach((record: unknown, i) => {
      if (isRecord(record) && isNonEmptyString(record.entryId) && !changed.has(record.entryId))
        issues.add(
          `${base}/${i}/entryId`,
          'invalid-reference',
          'This entry is not added or changed here.',
        );
    });
    for (const entryId of changed)
      if (!seen.has(entryId))
        issues.add(base, 'required', `Entry ${entryId} is added or changed without provenance.`);
  }
  return issues.items;
}

/**
 * Enforces PROVENANCE_RULES on the records a write carries for a repository of the given kind.
 * Throws VALIDATION_FAILED listing every issue with its field path.
 */
export function checkProvenance(
  repositoryKind: RepositoryKind,
  records: unknown,
  options: CheckProvenanceOptions = {},
): void {
  const issues = provenanceIssues(repositoryKind, records, options);
  if (issues.length > 0) throw validationError(issues);
}
