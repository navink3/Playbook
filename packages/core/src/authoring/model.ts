/**
 * Shapes the authoring services return (CaptureSession and Proposal), and the conversions from the
 * database rows. Source material (answers and documents) never leaves its organisation; proposed
 * items hold their citations as source pointers only.
 */
import type { ResolvedSource, SourceRef } from '@playbook/contracts';
import type { schema } from '@playbook/db';
import type { FileRecord } from '../files/store.js';
import type { CaptureQuestion } from './questions.js';

export type SessionRow = typeof schema.captureSessions.$inferSelect;
export type AnswerRow = typeof schema.captureAnswers.$inferSelect;
export type ProposalRow = typeof schema.extractionProposals.$inferSelect;
export type ProposalItem = ProposalRow['items'][number];

/** open: answers and documents can still be added. */
export const CAPTURE_SESSION_STATUSES = ['open'] as const;

/**
 * open: being reviewed. drafted: accepted items have been put into a draft (more can follow).
 * superseded: the material was organised again; a newer proposal replaces this one.
 */
export const PROPOSAL_STATUSES = ['open', 'drafted', 'superseded'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const PROPOSAL_DECISIONS = ['pending', 'accepted', 'edited', 'rejected'] as const;
export type ProposalDecision = (typeof PROPOSAL_DECISIONS)[number];

/** Shown on every proposed item that cites nothing in the source material. */
export const UNCITED_LABEL = 'Suggestion, not from your material';

export interface CaptureAnswer {
  id: string;
  questionKey: string;
  question: string;
  answer: string;
  answeredBy: string;
  createdAt: string;
}

export interface CaptureSession {
  id: string;
  repositoryId: string;
  status: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** The interview, in order, each question with the entry types it can become here. */
  questions: CaptureQuestion[];
  /** Every answer given, oldest first. Answers are kept as given: a new answer adds to them. */
  answers: CaptureAnswer[];
  /** Documents added as source material. */
  materials: FileRecord[];
}

export interface CaptureSessionSummary {
  id: string;
  repositoryId: string;
  status: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  answerCount: number;
  materialCount: number;
}

/** A proposed entry, as returned to its reviewer. */
export interface ProposedItem extends ProposalItem {
  /** The entry's title, from its type's title field. */
  title: string;
  /** Each source resolved for the reader at read time, with its excerpt. */
  resolvedSources: ResolvedSource[];
}

export interface Proposal {
  id: string;
  sessionId: string;
  repositoryId: string;
  status: ProposalStatus;
  /** True for entries written by hand beside the answers (no AI involved). */
  manual: boolean;
  aiCallId: string | null;
  /** The draft accepted items were put into, once they were. */
  draftId: string | null;
  createdAt: string;
  updatedAt: string;
  items: ProposedItem[];
}

export interface ProposalSummary {
  id: string;
  status: ProposalStatus;
  manual: boolean;
  draftId: string | null;
  createdAt: string;
  itemCount: number;
  citedCount: number;
  acceptedCount: number;
}

export function toAnswer(row: AnswerRow): CaptureAnswer {
  return {
    id: row.id,
    questionKey: row.questionKey,
    question: row.question,
    answer: row.answer,
    answeredBy: row.answeredBy,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export const iso = (value: string) => new Date(value).toISOString();

export const isAccepted = (item: ProposalItem) =>
  item.decision === 'accepted' || item.decision === 'edited';

/** The data an accepted item goes into the draft with: as edited, or as proposed. */
export const acceptedData = (item: ProposalItem) =>
  item.decision === 'edited' && item.editedData ? item.editedData : item.data;

export function proposalSummary(row: ProposalRow): ProposalSummary {
  return {
    id: row.id,
    status: row.status as ProposalStatus,
    manual: row.aiCallId === null,
    draftId: row.draftRef,
    createdAt: iso(row.createdAt),
    itemCount: row.items.length,
    citedCount: row.items.filter((i) => i.cited).length,
    acceptedCount: row.items.filter(isAccepted).length,
  };
}

/** Sources of the session's own material: answers of the session and its documents. */
export function isSessionSource(
  source: SourceRef,
  sessionId: string,
  answerIds: ReadonlySet<string>,
  fileIds: ReadonlySet<string>,
): boolean {
  if (source.kind === 'capture-answer')
    return source.sessionId === sessionId && answerIds.has(source.answerId);
  if (source.kind === 'file') return fileIds.has(source.fileId);
  return false;
}
