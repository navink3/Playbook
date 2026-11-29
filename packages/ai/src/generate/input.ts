/**
 * The input of generateStructured, checked before anything else happens. Every problem is listed
 * with its field path. Sources are checked variant by variant (SourceRef): pointers only, no other
 * fields.
 */
import {
  SOURCE_KINDS,
  validationError,
  type SourceRef,
  type ValidationIssue,
} from '@playbook/contracts';
import { inputSchema } from '@playbook/core';
import { MODEL_TIERS, type ModelTier } from '../models.js';
import { compileOutputSchema } from '../output/validate.js';
import type { OutputSchema } from '../provider/types.js';

export interface GenerateStructuredInput {
  /** What the call is for, e.g. "authoring.suggest-steps". Lower case, dot separated. */
  purpose: string;
  /** The feature's instructions. Product text, never content from a source. */
  system: string;
  /** What to produce this time; may carry what the person asked for. */
  task?: string;
  /** Everything the model may read. Each is read as the actor; one unreadable source fails all. */
  sources: SourceRef[];
  /** JSON Schema of the answer; its root must be an object. */
  outputSchema: OutputSchema;
  modelTier: ModelTier;
}

export const MAX_SOURCES = 200;

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const id = text(200);
const location = {
  type: 'object',
  additionalProperties: false,
  properties: {
    start: { type: 'integer', minimum: 0 },
    end: { type: 'integer', minimum: 0 },
    page: { type: 'integer', minimum: 1 },
  },
};
const variant = (
  kind: SourceRef['kind'],
  properties: Record<string, unknown>,
  required: string[],
) => ({
  type: 'object',
  additionalProperties: false,
  required: ['kind', ...required],
  properties: { kind: { const: kind }, ...properties },
});

const SOURCE_VARIANTS: Record<SourceRef['kind'], Record<string, unknown>> = {
  entry: variant('entry', { repositoryId: id, entryId: id, commitId: id, fieldPath: text(500) }, [
    'repositoryId',
    'entryId',
    'commitId',
  ]),
  file: variant('file', { fileId: id, location }, ['fileId']),
  dataset: variant(
    'dataset',
    {
      datasetId: id,
      version: { type: 'integer', minimum: 1 },
      column: text(200),
      rows: {
        type: 'object',
        additionalProperties: false,
        required: ['from', 'to'],
        properties: { from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 } },
      },
    },
    ['datasetId', 'version'],
  ),
  connector: variant(
    'connector',
    { connectionId: id, toolId: id, retrievedAt: { type: 'string', format: 'date-time' } },
    ['connectionId', 'toolId', 'retrievedAt'],
  ),
  person: variant('person', { userId: id, statedAt: { type: 'string', format: 'date-time' } }, [
    'userId',
    'statedAt',
  ]),
  'capture-answer': variant('capture-answer', { sessionId: id, answerId: id, location }, [
    'sessionId',
    'answerId',
  ]),
  external: variant(
    'external',
    {
      title: text(500),
      url: text(2000),
      publishedAt: text(100),
      retrievedAt: text(100),
    },
    ['title'],
  ),
  run: variant('run', { runId: id, stepId: id }, ['runId']),
};

const sourceParsers = Object.fromEntries(
  Object.entries(SOURCE_VARIANTS).map(([kind, schema]) => [kind, inputSchema<SourceRef>(schema)]),
) as Record<SourceRef['kind'], (raw: unknown) => SourceRef>;

const parseShape = inputSchema<GenerateStructuredInput>({
  type: 'object',
  additionalProperties: false,
  required: ['purpose', 'system', 'sources', 'outputSchema', 'modelTier'],
  properties: {
    purpose: { type: 'string', pattern: '^[a-z][a-z0-9-]*(\\.[a-z][a-z0-9-]*)*$', maxLength: 100 },
    system: text(20_000),
    task: { type: 'string', maxLength: 20_000 },
    sources: { type: 'array', maxItems: MAX_SOURCES, items: { type: 'object' } },
    outputSchema: { type: 'object' },
    modelTier: { enum: [...MODEL_TIERS] },
  },
});

function issuesOf(error: unknown): ValidationIssue[] {
  const issues = (error as { details?: { issues?: ValidationIssue[] } }).details?.issues;
  if (!issues) throw error;
  return issues;
}

/** Parses the input of generateStructured; throws VALIDATION_FAILED listing every problem. */
export function parseGenerateStructuredInput(raw: unknown): GenerateStructuredInput {
  const issues: ValidationIssue[] = [];
  let input: GenerateStructuredInput | undefined;
  try {
    input = parseShape(raw);
  } catch (error) {
    issues.push(...issuesOf(error));
  }
  const candidate = (input ?? raw) as Partial<GenerateStructuredInput> | null;
  const sources = Array.isArray(candidate?.sources) ? candidate.sources : [];
  sources.forEach((source, index) => {
    const kind = (source as { kind?: unknown } | null)?.kind;
    const field = `/sources/${index}`;
    if (typeof kind !== 'string' || !(SOURCE_KINDS as readonly string[]).includes(kind)) {
      issues.push({
        field: `${field}/kind`,
        code: 'not-an-option',
        message: 'This is not one of the options.',
      });
      return;
    }
    try {
      sourceParsers[kind as SourceRef['kind']](source);
    } catch (error) {
      for (const issue of issuesOf(error)) issues.push({ ...issue, field: field + issue.field });
    }
  });
  const outputSchema = candidate?.outputSchema;
  if (typeof outputSchema === 'object' && outputSchema !== null && !Array.isArray(outputSchema)) {
    try {
      compileOutputSchema(outputSchema);
    } catch (error) {
      issues.push(...issuesOf(error));
    }
  }
  if (issues.length > 0 || !input) throw validationError(issues);
  return input;
}
