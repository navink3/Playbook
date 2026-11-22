/**
 * Loading capture sessions, their material and their proposals as the actor, through row-level
 * security. Source material is company material: a session outside the actor's own organisation
 * is never loaded, so every service reports it as NOT_FOUND.
 */
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { HubError, type Actor } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import type { AccessResource } from '../access/index.js';
import { toFileRecord, type FileRecord } from '../files/store.js';
import { personOf, readRepositoryRow } from '../repositories/load.js';
import type { RepositoryRow } from '../repositories/model.js';
import type { AnswerRow, ProposalRow, SessionRow } from './model.js';

export interface SessionResource extends AccessResource {
  kind: 'capture-session';
  orgId: string;
  row: SessionRow;
  repository: RepositoryRow;
}

/** A session of the actor's own organisation, with its repository; null when unseen. */
export async function loadSession(
  tx: Transaction,
  actor: Actor,
  sessionId: string,
  options: { forUpdate?: boolean } = {},
): Promise<SessionResource | null> {
  const query = tx
    .select()
    .from(schema.captureSessions)
    .where(
      and(
        eq(schema.captureSessions.id, sessionId),
        eq(schema.captureSessions.orgId, actor.orgId),
      ),
    )
    .limit(1);
  const [row] = options.forUpdate ? await query.for('update') : await query;
  if (!row) return null;
  const repository = await readRepositoryRow(tx, row.repositoryId);
  if (!repository || repository.orgId !== actor.orgId) return null;
  return {
    kind: 'capture-session',
    id: row.id,
    orgId: row.orgId,
    createdBy: row.createdBy,
    ownedBy: row.createdBy,
    row,
    repository,
  };
}

/**
 * Only the person who started an interview changes it, or an agent acting for them. Colleagues
 * in the organisation may read it (it is cited from entries) but not answer, organise or accept.
 */
export function assertInterviewer(actor: Actor, session: SessionResource): void {
  if (personOf(actor) !== session.row.createdBy)
    throw new HubError('FORBIDDEN', {
      message: 'Only the person who started this interview can change it.',
    });
}

/** Accepting is a person's decision: AI output is never accepted by an AI agent. */
export function assertPerson(actor: Actor): void {
  if (actor.kind !== 'user')
    throw new HubError('AGENT_NOT_ALLOWED', {
      message: 'An AI agent cannot accept proposed entries. A person must.',
    });
}

export async function readAnswers(tx: Transaction, sessionId: string): Promise<AnswerRow[]> {
  return tx
    .select()
    .from(schema.captureAnswers)
    .where(eq(schema.captureAnswers.sessionId, sessionId))
    .orderBy(asc(schema.captureAnswers.createdAt), asc(schema.captureAnswers.id));
}

/** The session's documents that still exist, oldest first. */
export async function readMaterials(tx: Transaction, sessionId: string): Promise<FileRecord[]> {
  const rows = await tx
    .select({ file: schema.files })
    .from(schema.captureMaterials)
    .innerJoin(schema.files, eq(schema.files.id, schema.captureMaterials.fileId))
    .where(and(eq(schema.captureMaterials.sessionId, sessionId), isNull(schema.files.deletedAt)))
    .orderBy(asc(schema.captureMaterials.createdAt), asc(schema.files.id));
  return rows.map((r) => toFileRecord(r.file));
}

/** The extracted text of documents, by file id. */
export async function readTexts(
  tx: Transaction,
  fileIds: readonly string[],
): Promise<Map<string, string>> {
  if (fileIds.length === 0) return new Map();
  const rows = await tx
    .select({ fileId: schema.fileTexts.fileId, text: schema.fileTexts.text })
    .from(schema.fileTexts)
    .where(inArray(schema.fileTexts.fileId, [...fileIds]));
  return new Map(rows.map((r) => [r.fileId, r.text]));
}

export async function readProposals(tx: Transaction, sessionId: string): Promise<ProposalRow[]> {
  return tx
    .select()
    .from(schema.extractionProposals)
    .where(eq(schema.extractionProposals.sessionId, sessionId))
    .orderBy(desc(schema.extractionProposals.createdAt), desc(schema.extractionProposals.id));
}

export async function readProposal(
  tx: Transaction,
  sessionId: string,
  proposalId: string,
  options: { forUpdate?: boolean } = {},
): Promise<ProposalRow | null> {
  const query = tx
    .select()
    .from(schema.extractionProposals)
    .where(
      and(
        eq(schema.extractionProposals.id, proposalId),
        eq(schema.extractionProposals.sessionId, sessionId),
      ),
    )
    .limit(1);
  const [row] = options.forUpdate ? await query.for('update') : await query;
  return row ?? null;
}
