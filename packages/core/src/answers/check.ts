/**
 * Checking an answer before anyone sees it (no-source-no-statement): every statement needs at least
 * one source, and every source must be one of the entries retrieved for the question, at the
 * version they were read at. A model's statements that cite nothing usable are dropped; an answer
 * that still holds an unsourced statement fails validation and is never stored or shown.
 */
import { SOURCE_KINDS, validationError, type ValidationIssue } from '@playbook/contracts';
import {
  MAX_STATEMENTS,
  type AnswerStatement,
  type CitedAnswer,
  type EntrySource,
} from './model.js';

/** A stable key for an entry at a version. */
export function entrySourceKey(source: EntrySource): string {
  return `${source.repositoryId}:${source.entryId}:${source.commitId}`;
}

function isEntrySource(value: unknown): value is EntrySource {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return (
    s.kind === 'entry' &&
    typeof s.repositoryId === 'string' &&
    typeof s.entryId === 'string' &&
    typeof s.commitId === 'string'
  );
}

/**
 * Every problem with an answer, each with its path: a statement with no text, a statement with
 * no source, a source that is not an entry at a version, a source that was not retrieved (when
 * `allowed` is given), and statements given while the answer says there is not enough
 * information.
 */
export function answerIssues(
  answer: CitedAnswer,
  allowed?: ReadonlySet<string>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!Array.isArray(answer.statements))
    return [{ field: '/statements', code: 'required', message: 'An answer lists its statements.' }];
  if (answer.insufficient && answer.statements.length > 0)
    issues.push({
      field: '/insufficient',
      code: 'invalid',
      message: 'An answer with not enough information has no statements.',
    });
  if (answer.statements.length > MAX_STATEMENTS)
    issues.push({
      field: '/statements',
      code: 'too-long',
      message: `An answer holds at most ${MAX_STATEMENTS} statements.`,
    });
  answer.statements.forEach((statement, i) => {
    const at = `/statements/${i}`;
    if (typeof statement.text !== 'string' || statement.text.trim() === '')
      issues.push({
        field: `${at}/text`,
        code: 'required',
        message: 'A statement says something.',
      });
    const sources: unknown[] = Array.isArray(statement.sources) ? statement.sources : [];
    if (sources.length === 0)
      issues.push({
        field: `${at}/sources`,
        code: 'required',
        message: 'Every statement in an answer needs a source.',
      });
    sources.forEach((source, j) => {
      if (!isEntrySource(source))
        issues.push({
          field: `${at}/sources/${j}`,
          code: (SOURCE_KINDS as readonly unknown[]).includes((source as { kind?: unknown })?.kind)
            ? 'invalid'
            : 'wrong-type',
          message: 'A source of an answer is an entry at a version.',
        });
      else if (allowed && !allowed.has(entrySourceKey(source)))
        issues.push({
          field: `${at}/sources/${j}`,
          code: 'invalid-reference',
          message: 'This source was not among the entries read for the question.',
        });
    });
  });
  return issues;
}

/** Refuses an answer with any problem answerIssues finds, listing every one (VALIDATION_FAILED). */
export function assertCitedAnswer(answer: CitedAnswer, allowed?: ReadonlySet<string>): void {
  const issues = answerIssues(answer, allowed);
  if (issues.length > 0) throw validationError(issues);
}

/** What the model gives: statements, each citing source blocks by id. */
export interface ModelAnswer {
  statements: { text: string; citations: string[] }[];
}

/**
 * The statements of a model's answer that can be given: each keeps the cited sources that were
 * retrieved for the question (in the order cited, once each), and a statement left with none is
 * dropped. Returns the statements and how many were dropped.
 */
export function citedStatements(
  output: ModelAnswer,
  given: readonly { id: string; source: unknown }[],
  allowed: ReadonlySet<string>,
): { statements: AnswerStatement[]; dropped: number } {
  const byId = new Map(given.map((g) => [g.id, g.source]));
  const statements: AnswerStatement[] = [];
  let dropped = 0;
  for (const item of output.statements) {
    const text = item.text.replace(/\s+/g, ' ').trim();
    const sources: EntrySource[] = [];
    const seen = new Set<string>();
    for (const id of item.citations) {
      const source = byId.get(id);
      if (!isEntrySource(source)) continue;
      const key = entrySourceKey(source);
      if (!allowed.has(key) || seen.has(key)) continue;
      seen.add(key);
      sources.push({
        kind: 'entry',
        repositoryId: source.repositoryId,
        entryId: source.entryId,
        commitId: source.commitId,
      });
    }
    if (text === '' || sources.length === 0) {
      dropped += 1;
      continue;
    }
    if (statements.length < MAX_STATEMENTS) statements.push({ text, sources });
  }
  return { statements, dropped };
}
