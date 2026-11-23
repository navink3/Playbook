/**
 * Cited answers (WP-28, C9 askQuestion): the shapes, limits and words of an answer. An answer is
 * a list of statements, each resting on one or more entries at the version they were read at
 * (C4 SourceRef). A statement with no source is never given (C4 no-source-no-statement).
 */
import type { ResolvedSource, SourceRef } from '@hub/contracts';

/** What answer calls are logged as in the AI call log. */
export const ANSWER_PURPOSE = 'answers.ask';

/** What a person is told when nothing they may read answers their question. */
export const NOT_ENOUGH_INFORMATION = 'Not enough information to answer this question.';

/** Most entries retrieved for one question: the matches shown, and the sources the model reads. */
export const MAX_RETRIEVED_ENTRIES = 12;

/** Most statements one answer may hold. */
export const MAX_STATEMENTS = 20;

/** Longest question (C9 AnswerRequest). */
export const MAX_QUESTION_LENGTH = 2000;

/** What a question is asked of (C9 AnswerRequest scope). */
export const ANSWER_SCOPE_KINDS = ['repository', 'brain'] as const;
export type AnswerScopeKind = (typeof ANSWER_SCOPE_KINDS)[number];

export interface AnswerScope {
  /** repository: one repository the asker may read. brain: the asker's own Company Brain. */
  kind: AnswerScopeKind;
  repositoryId: string;
}

export type EntrySource = Extract<SourceRef, { kind: 'entry' }>;

/** One statement of an answer (C9 Answer statements): its text and the entries it rests on. */
export interface AnswerStatement {
  text: string;
  /** At least one, each an entry at the version it was read at. */
  sources: EntrySource[];
}

/** The stored and returned answer (C9 Answer, C8 answer_queries.answer). */
export interface CitedAnswer {
  statements: AnswerStatement[];
  /** True when nothing the asker may read answers the question: "not enough information". */
  insufficient: boolean;
}

/**
 * A source of a statement as this reader sees it: resolveSources' label, and a link that opens
 * the entry at the version cited (`/repositories/<id>/entries/<entryId>?at=<versionId>`; a
 * Company Brain entry `/company/entries/<entryId>?at=<versionId>`, change request 030 C). A source
 * the reader can no longer open has no link.
 */
export type AnswerSourceLink = ResolvedSource;

export interface AnswerStatementView extends AnswerStatement {
  /** The sources, in the same order, resolved for the reader. */
  resolvedSources: AnswerSourceLink[];
}

/** An answer as a service returns it. */
export interface AnswerView {
  /** The answer_queries row. */
  id: string;
  scope: AnswerScope;
  question: string;
  statements: AnswerStatementView[];
  insufficient: boolean;
  /**
   * Whether a model wrote the statements. Without one (no AI key), the statements are the
   * matching entries themselves: each entry's own title, no generated text.
   */
  aiUsed: boolean;
  /** NOT_ENOUGH_INFORMATION when insufficient. */
  message?: string;
  aiCallId: string | null;
  askedAt: string;
}
