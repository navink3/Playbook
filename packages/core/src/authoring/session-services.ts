/**
 * Guided capture: start an interview for a playbook, answer its questions and add documents.
 * Answers and documents are source material: they are stored privately in the organisation and
 * never become content until a person accepts an entry made from them.
 */
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { validationError, type Actor } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { defineService } from '../service/index.js';
import {
  assertActive,
  loadRepository,
  personOf,
  type RepositoryResource,
} from '../repositories/load.js';
import { registryFor } from '../repositories/registry.js';
import {
  assertInterviewer,
  loadSession,
  readAnswers,
  readMaterials,
  type SessionResource,
} from './load.js';
import { iso, toAnswer, type CaptureSession, type CaptureSessionSummary } from './model.js';
import { CAPTURE_QUESTIONS, captureQuestion, questionTypes } from './questions.js';

const UUID = { type: 'string', format: 'uuid' } as const;

/** Longest answer, in characters (CaptureAnswer). */
export const MAX_ANSWER_LENGTH = 50_000;

/** Most documents one interview can hold. */
export const MAX_MATERIALS = 20;

/** The session as its readers see it: questions, answers and documents. */
export async function sessionView(
  tx: Transaction,
  resource: SessionResource,
): Promise<CaptureSession> {
  const registry = await registryFor(tx);
  const types = registry.latestTypes();
  const answers = (await readAnswers(tx, resource.id)).map(toAnswer);
  const answered = new Set(answers.map((a) => a.questionKey));
  return {
    id: resource.id,
    repositoryId: resource.row.repositoryId,
    status: resource.row.status,
    createdBy: resource.row.createdBy,
    createdAt: iso(resource.row.createdAt),
    updatedAt: iso(resource.row.updatedAt),
    questions: CAPTURE_QUESTIONS.map((q) => ({
      key: q.key,
      question: q.question,
      help: q.help,
      typeIds: questionTypes(q, types, resource.repository.kind),
      answered: answered.has(q.key),
    })),
    answers,
    materials: await readMaterials(tx, resource.id),
  };
}

async function touch(tx: Transaction, sessionId: string): Promise<void> {
  await tx
    .update(schema.captureSessions)
    .set({ updatedAt: sql`now()` })
    .where(eq(schema.captureSessions.id, sessionId));
}

/** Capture works for playbooks: the interview's questions are about knowledge. */
function assertKnowledge(resource: RepositoryResource, actor: Actor): void {
  if (resource.row.kind !== 'knowledge' || resource.orgId !== actor.orgId)
    throw validationError([
      {
        field: '/repositoryId',
        code: 'invalid',
        message: 'Expertise can be captured only into a playbook of your own organisation.',
      },
    ]);
}

/** Starts a guided capture interview for a playbook of the actor's organisation (createCaptureSession). */
export const createCaptureSession = defineService<
  { repositoryId: string },
  RepositoryResource,
  CaptureSession
>({
  action: 'authoring.use',
  resourceKind: 'repository',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, resource }) => {
    assertKnowledge(resource, actor);
    assertActive(resource.row);
    const [row] = await tx
      .insert(schema.captureSessions)
      .values({ orgId: resource.orgId, repositoryId: resource.id, createdBy: personOf(actor) })
      .returning();
    const session = await loadSession(tx, actor, row!.id);
    return sessionView(tx, session!);
  },
  auditDetails: (out) => ({ sessionId: out.id }),
});

/**
 * The capture interviews of a playbook, newest first. Source material never leaves the
 * organisation, so readers outside it see none.
 */
export const listCaptureSessions = defineService<
  { repositoryId: string },
  RepositoryResource,
  CaptureSessionSummary[]
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, resource }) => {
    if (resource.orgId !== actor.orgId) return [];
    const s = schema.captureSessions;
    const sessions = await tx
      .select()
      .from(s)
      .where(and(eq(s.repositoryId, resource.id), eq(s.orgId, actor.orgId)))
      .orderBy(desc(s.updatedAt), desc(s.id));
    if (sessions.length === 0) return [];
    const ids = sessions.map((r) => r.id);
    const answers = await tx
      .select({ sessionId: schema.captureAnswers.sessionId, n: count() })
      .from(schema.captureAnswers)
      .where(inArray(schema.captureAnswers.sessionId, ids))
      .groupBy(schema.captureAnswers.sessionId);
    const materials = await tx
      .select({ sessionId: schema.captureMaterials.sessionId, n: count() })
      .from(schema.captureMaterials)
      .innerJoin(schema.files, eq(schema.files.id, schema.captureMaterials.fileId))
      .where(and(inArray(schema.captureMaterials.sessionId, ids), isNull(schema.files.deletedAt)))
      .groupBy(schema.captureMaterials.sessionId);
    const countOf = (rows: { sessionId: string; n: number }[], id: string) =>
      Number(rows.find((r) => r.sessionId === id)?.n ?? 0);
    return sessions.map((row) => ({
      id: row.id,
      repositoryId: row.repositoryId,
      status: row.status,
      createdBy: row.createdBy,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
      answerCount: countOf(answers, row.id),
      materialCount: countOf(materials, row.id),
    }));
  },
});

const SESSION_INPUT = {
  type: 'object',
  required: ['sessionId'],
  additionalProperties: false,
  properties: { sessionId: UUID },
} as const;

/** An interview's questions, answers and documents (getCaptureSession). NOT_FOUND outside its organisation. */
export const getCaptureSession = defineService<
  { sessionId: string },
  SessionResource,
  CaptureSession
>({
  action: 'repo.view',
  input: SESSION_INPUT,
  load: (tx, input, actor) => loadSession(tx, actor, input.sessionId),
  act: async ({ tx, resource }) => sessionView(tx, resource),
});

export interface AnswerCaptureQuestionInput {
  sessionId: string;
  questionKey: string;
  answer: string;
}

/**
 * Records an answer to one of the interview's questions (answerCaptureQuestion). Answers are kept
 * exactly as given, because entries may cite them: answering a question again adds to it.
 */
export const answerCaptureQuestion = defineService<
  AnswerCaptureQuestionInput,
  SessionResource,
  CaptureSession
>({
  action: 'authoring.use',
  input: {
    type: 'object',
    required: ['sessionId', 'questionKey', 'answer'],
    additionalProperties: false,
    properties: {
      sessionId: UUID,
      questionKey: { type: 'string', minLength: 1, maxLength: 100 },
      answer: { type: 'string', maxLength: MAX_ANSWER_LENGTH },
    },
  },
  load: (tx, input, actor) => loadSession(tx, actor, input.sessionId, { forUpdate: true }),
  act: async ({ tx, actor, input, resource }) => {
    assertInterviewer(actor, resource);
    assertActive(resource.repository);
    const question = captureQuestion(input.questionKey);
    const issues = [];
    if (!question)
      issues.push({
        field: '/questionKey',
        code: 'not-an-option' as const,
        message: 'This is not one of the interview questions.',
      });
    if (!input.answer.trim())
      issues.push({ field: '/answer', code: 'required' as const, message: 'Write your answer.' });
    if (issues.length > 0) throw validationError(issues);
    await tx.insert(schema.captureAnswers).values({
      sessionId: resource.id,
      orgId: resource.orgId,
      questionKey: question!.key,
      question: question!.question,
      answer: input.answer,
      answeredBy: personOf(actor),
    });
    await touch(tx, resource.id);
    return sessionView(tx, resource);
  },
  auditDetails: (out, { input }) => ({
    sessionId: out.id,
    questionKey: input.questionKey,
    answers: out.answers.length,
  }),
});

/**
 * Adds an uploaded document of the organisation to the interview's material (the API contract
 * addCaptureMaterial). Upload it first with uploadFile; its text must have been read.
 */
export const addCaptureMaterial = defineService<
  { sessionId: string; fileId: string },
  SessionResource,
  CaptureSession
>({
  action: 'authoring.use',
  input: {
    type: 'object',
    required: ['sessionId', 'fileId'],
    additionalProperties: false,
    properties: { sessionId: UUID, fileId: UUID },
  },
  load: (tx, input, actor) => loadSession(tx, actor, input.sessionId, { forUpdate: true }),
  act: async ({ tx, actor, input, resource }) => {
    assertInterviewer(actor, resource);
    assertActive(resource.repository);
    const [file] = await tx
      .select({ id: schema.files.id, textStatus: schema.files.textStatus })
      .from(schema.files)
      .where(
        and(
          eq(schema.files.id, input.fileId),
          eq(schema.files.orgId, actor.orgId),
          isNull(schema.files.deletedAt),
        ),
      )
      .limit(1);
    if (!file)
      throw validationError([
        {
          field: '/fileId',
          code: 'invalid-reference',
          message: 'This points at something that does not exist or cannot be used here.',
        },
      ]);
    if (file.textStatus !== 'ready')
      throw validationError([
        {
          field: '/fileId',
          code: 'invalid',
          message:
            'The text of this document could not be read, so it cannot be used as material. Try a PDF, Word or text file with selectable text.',
        },
      ]);
    const materials = await readMaterials(tx, resource.id);
    if (!materials.some((m) => m.id === file.id)) {
      if (materials.length >= MAX_MATERIALS)
        throw validationError([
          {
            field: '/fileId',
            code: 'out-of-range',
            message: `An interview can hold at most ${MAX_MATERIALS} documents.`,
          },
        ]);
      await tx
        .insert(schema.captureMaterials)
        .values({ sessionId: resource.id, fileId: file.id, orgId: resource.orgId })
        .onConflictDoNothing();
      await touch(tx, resource.id);
    }
    return sessionView(tx, resource);
  },
  auditDetails: (out, { input }) => ({ sessionId: out.id, fileId: input.fileId }),
});
