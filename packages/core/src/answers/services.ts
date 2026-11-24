/**
 * Cited answers (WP-28, C9 askQuestion): a person asks a question of one repository, or of their
 * organisation's Company Brain, and gets a short list of statements, each linking to the entries
 * it rests on at the version they were read at. A question box, not a conversation.
 *
 * 1. Retrieval (a core service, action answer.ask, as the asker): the repository is loaded and
 *    its version resolved through row-level security and the C3 visibility rules, so outsiders
 *    read the latest release only, and a Company Brain only inside its organisation. The entries
 *    of that version that match the question are the only material used.
 * 2. With a model (through the AI gateway, rule 6): the model reads those entries, as the asker,
 *    and writes statements citing them. A statement citing nothing it was given is dropped; if
 *    none remain the answer is "not enough information". AI output is shown, never written into
 *    content (rule 2).
 * 3. Without one (no AI key, or a token that may not use AI): the matching entries themselves,
 *    each as a statement in its own words (its title) with its link. No generated text.
 * 4. The answer is checked (assertCitedAnswer), kept in answer_queries in the asker's organisation
 *    and returned with its sources resolved for the asker.
 */
import { eq } from 'drizzle-orm';
import {
  HubError,
  scopeFor,
  validationError,
  type Actor,
  type Entry,
  type SourceRef,
} from '@hub/contracts';
import { schema, type Database, type Transaction } from '@hub/db';
import { readVersion } from '@hub/vcs';
import type { AccessResource } from '../access/index.js';
import { aiGateway } from '../ai-gateway/index.js';
import { resolveSources } from '../provenance/index.js';
import {
  loadRepository,
  registryFor,
  resolveVersion,
  type RepositoryResource,
} from '../repositories/index.js';
import { entryView } from '../repositories/entries.js';
import { isOutsider, personOf } from '../repositories/load.js';
import { defineService, type ServiceOptions } from '../service/index.js';
import { assertCitedAnswer, citedStatements, entrySourceKey, type ModelAnswer } from './check.js';
import {
  ANSWER_PURPOSE,
  ANSWER_SCOPE_KINDS,
  MAX_QUESTION_LENGTH,
  MAX_RETRIEVED_ENTRIES,
  MAX_STATEMENTS,
  NOT_ENOUGH_INFORMATION,
  type AnswerScope,
  type AnswerSourceLink,
  type AnswerView,
  type CitedAnswer,
  type EntrySource,
} from './model.js';
import { matchEntries } from './retrieve.js';

const UUID = { type: 'string', format: 'uuid' } as const;

export interface AskQuestionInput {
  scope: AnswerScope;
  question: string;
}

export interface GetAnswerInput {
  answerId: string;
}

/** An entry retrieved for a question. */
export interface RetrievedEntry {
  source: EntrySource;
  title: string;
  typeId: string;
  typeLabel: string;
}

interface Prepared {
  scope: AnswerScope;
  question: string;
  /**
   * What the sources come from, for the model's task: "a playbook" or "the Company Brain". Never
   * the repository's name, which its publisher writes and which would otherwise reach the model
   * as an instruction (security review S-06); the sources themselves carry their own text as data.
   */
  place: string;
  versionId: string;
  releaseVersion: string | null;
  matches: RetrievedEntry[];
}

/**
 * Where a repository entry opens as cited: the entry screen at that version (it reads ?at=).
 * Answers take their links from resolveSources, which gives a Company Brain entry its own screen
 * at the version cited (change request 030 C).
 */
export function entryAtVersionHref(source: EntrySource): string {
  return `/repositories/${encodeURIComponent(source.repositoryId)}/entries/${encodeURIComponent(
    source.entryId,
  )}?at=${encodeURIComponent(source.commitId)}`;
}

function scopeIssue(message: string): HubError {
  return validationError([{ field: '/scope/kind', code: 'invalid', message }]);
}

const prepareAnswer = defineService<AskQuestionInput, RepositoryResource, Prepared>({
  action: 'answer.ask',
  input: {
    type: 'object',
    required: ['scope', 'question'],
    additionalProperties: false,
    properties: {
      scope: {
        type: 'object',
        required: ['kind', 'repositoryId'],
        additionalProperties: false,
        properties: { kind: { enum: [...ANSWER_SCOPE_KINDS] }, repositoryId: UUID },
      },
      question: { type: 'string', minLength: 1, maxLength: MAX_QUESTION_LENGTH, pattern: '\\S' },
    },
  },
  resourceKind: 'repository',
  load: (tx, input) => loadRepository(tx, input.scope.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const row = resource.row;
    if (input.scope.kind === 'brain') {
      // Row-level security shows a Company Brain only inside its organisation already.
      if (row.kind !== 'brain' || isOutsider(actor, row))
        throw scopeIssue('This is not your Company Brain. Ask it as a repository instead.');
    } else if (row.kind === 'brain')
      throw scopeIssue('This is the Company Brain. Ask it as the Company Brain instead.');

    // Outsiders read the latest release only; a repository with no release is NOT_FOUND.
    const resolved = await resolveVersion(tx, actor, row, undefined, '/scope/repositoryId');
    const version = await readVersion(tx, resource.id, resolved.commitId);
    const registry = await registryFor(tx);
    const entries = Object.values(version.entries).map((object) => {
      const entry = entryView(registry, object as Entry);
      return {
        id: entry.id,
        title: entry.title || 'Untitled entry',
        typeId: entry.typeId,
        typeLabel: registry.latestType(entry.typeId)?.label ?? entry.typeId,
        data: entry.data,
      };
    });
    const matches = matchEntries(input.question, entries, MAX_RETRIEVED_ENTRIES).map(
      ({ entry }): RetrievedEntry => ({
        source: {
          kind: 'entry',
          repositoryId: resource.id,
          entryId: entry.id,
          commitId: resolved.commitId,
        },
        title: entry.title,
        typeId: entry.typeId,
        typeLabel: entry.typeLabel,
      }),
    );
    return {
      scope: input.scope,
      question: input.question.trim(),
      place: row.kind === 'brain' ? "the company's Company Brain" : 'a business playbook',
      versionId: resolved.commitId,
      releaseVersion: resolved.release?.version ?? null,
      matches,
    };
  },
  auditDetails: (out) => ({
    scope: out.scope.kind,
    versionId: out.versionId,
    matches: out.matches.length,
  }),
});

// ------------------------------------------------------------ the model

const INSTRUCTIONS = `You answer a person's question from the entries of a business playbook or of a company's Company Brain.

Rules:
- Use only what the sources say. Never add facts, figures, names or advice from anywhere else.
- Answer as a short list of statements, most important first. Each statement is one or two plain sentences.
- Every statement cites, by id (for example source-2), each source it rests on.
- Leave out anything the sources do not support. If the sources do not answer the question, give no statements.
- Write plainly, in British English, for a busy executive.`;

/** The output format: statements, each with the source ids it rests on. */
export const ANSWER_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['statements'],
  properties: {
    statements: {
      type: 'array',
      maxItems: MAX_STATEMENTS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'citations'],
        properties: {
          text: { type: 'string', minLength: 1, maxLength: 1000 },
          // Empty is allowed so an unsupported statement is dropped here rather than failing all.
          citations: {
            type: 'array',
            maxItems: 10,
            items: { type: 'string', pattern: '^source-[0-9]+$' },
          },
        },
      },
    },
  },
};

function taskFor(prepared: Prepared): string {
  return [
    `The sources are the entries of ${prepared.place} that match the question.`,
    '',
    `Question: ${prepared.question}`,
  ].join('\n');
}

/** Without a model: the matching entries, each in its own words, with its link. */
function matchesAnswer(prepared: Prepared): CitedAnswer {
  return {
    statements: prepared.matches.map((m) => ({ text: m.title, sources: [m.source] })),
    insufficient: prepared.matches.length === 0,
  };
}

/** Whether these service options let the call use AI: a token needs the scope ai.use takes. */
function tokenMayUseAi(options: ServiceOptions): boolean {
  return !options.tokenScopes || options.tokenScopes.includes(scopeFor('ai.use'));
}

// ------------------------------------------------------------ keeping and showing answers

type AnswerRow = typeof schema.answerQueries.$inferSelect;

interface AnswerResource extends AccessResource {
  kind: 'answer';
  orgId: string;
  row: AnswerRow;
}

interface OrganisationResource extends AccessResource {
  kind: 'organisation';
  orgId: string;
}

/** An answer as the actor sees it now: each source resolved through their permissions. */
async function answerView(tx: Transaction, actor: Actor, row: AnswerRow): Promise<AnswerView> {
  const statements = await Promise.all(
    row.answer.statements.map(async (statement) => {
      const sources = statement.sources as EntrySource[];
      // Each entry opens at the version cited: a repository's on its entry screen, the Company
      // Brain's on the fact's own screen (resolveSources, C4 point 3).
      const resolvedSources: AnswerSourceLink[] = await resolveSources(
        tx,
        actor,
        sources as SourceRef[],
      );
      return { text: statement.text, sources, resolvedSources };
    }),
  );
  return {
    id: row.id,
    scope: { kind: row.scopeKind as AnswerScope['kind'], repositoryId: row.scopeRepositoryId },
    question: row.question,
    statements,
    insufficient: row.answer.insufficient,
    aiUsed: row.aiCallId !== null,
    ...(row.answer.insufficient ? { message: NOT_ENOUGH_INFORMATION } : {}),
    aiCallId: row.aiCallId,
    askedAt: row.createdAt,
  };
}

interface RecordInput {
  scope: AnswerScope;
  question: string;
  answer: CitedAnswer;
  aiCallId: string | null;
}

const recordAnswer = defineService<RecordInput, OrganisationResource, AnswerView>({
  action: 'answer.ask',
  input: (raw) => raw as RecordInput,
  resourceKind: 'answer',
  load: async (_tx, _input, actor) => ({
    kind: 'organisation',
    id: actor.orgId,
    orgId: actor.orgId,
  }),
  act: async ({ tx, actor, input }) => {
    const [row] = await tx
      .insert(schema.answerQueries)
      .values({
        orgId: actor.orgId,
        scopeKind: input.scope.kind,
        scopeRepositoryId: input.scope.repositoryId,
        question: input.question,
        answer: {
          statements: input.answer.statements.map((s) => ({ text: s.text, sources: s.sources })),
          insufficient: input.answer.insufficient,
        },
        aiCallId: input.aiCallId,
        askedBy: personOf(actor),
      })
      .returning();
    return answerView(tx, actor, row!);
  },
  auditDetails: (out) => ({
    answerId: out.id,
    scope: out.scope.kind,
    repositoryId: out.scope.repositoryId,
    statements: out.statements.length,
    insufficient: out.insufficient,
    aiUsed: out.aiUsed,
  }),
});

/**
 * Asks a question of one repository or of the organisation's Company Brain (C9 askQuestion).
 * Only entries the asker may read are used: the main version inside the owning organisation, the
 * latest release outside it. With a model, every statement cites the entries it rests on and
 * statements citing nothing are dropped; without one, the matching entries are returned with
 * their links. Either way an answer with nothing left is "not enough information".
 */
export async function askQuestion(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ServiceOptions = {},
): Promise<AnswerView> {
  const scopes = options.tokenScopes ? { tokenScopes: options.tokenScopes } : {};
  const prepared = await prepareAnswer(db, actor, input, scopes);
  const allowed = new Set(prepared.matches.map((m) => entrySourceKey(m.source)));

  let answer: CitedAnswer;
  let aiCallId: string | null = null;
  if (prepared.matches.length === 0) answer = { statements: [], insufficient: true };
  else if (!tokenMayUseAi(options)) answer = matchesAnswer(prepared);
  else {
    try {
      const result = await aiGateway().generateStructured<ModelAnswer>(
        db,
        actor,
        {
          purpose: ANSWER_PURPOSE,
          modelTier: 'standard',
          system: INSTRUCTIONS,
          task: taskFor(prepared),
          sources: prepared.matches.map((m) => m.source),
          outputSchema: ANSWER_OUTPUT_SCHEMA,
        },
        scopes,
      );
      aiCallId = result.aiCallId;
      const { statements } = citedStatements(result.output, result.sources, allowed);
      answer = { statements, insufficient: statements.length === 0 };
    } catch (error) {
      // No model: the manual path is the matching entries themselves.
      if (!(error instanceof HubError && error.code === 'AI_NOT_CONNECTED')) throw error;
      answer = matchesAnswer(prepared);
    }
  }
  assertCitedAnswer(answer, allowed);
  return recordAnswer(
    db,
    actor,
    { scope: prepared.scope, question: prepared.question, answer, aiCallId },
    scopes,
  );
}

/**
 * An answer the person asked earlier, with its sources resolved for them now: a source they can
 * no longer open shows only its label. Answers are the asker's own: anyone else, inside the
 * organisation or not, gets NOT_FOUND.
 */
export const getAnswer = defineService<GetAnswerInput, AnswerResource, AnswerView>({
  action: 'answer.ask',
  input: {
    type: 'object',
    required: ['answerId'],
    additionalProperties: false,
    properties: { answerId: UUID },
  },
  resourceKind: 'answer',
  load: async (tx, input) => {
    const a = schema.answerQueries;
    const [row] = await tx.select().from(a).where(eq(a.id, input.answerId)).limit(1);
    if (!row) return null;
    return { kind: 'answer', id: row.id, orgId: row.orgId, createdBy: row.askedBy, row };
  },
  act: async ({ tx, actor, resource }) => {
    if (resource.row.askedBy !== personOf(actor)) throw new HubError('NOT_FOUND');
    return answerView(tx, actor, resource.row);
  },
  auditDetails: (out) => ({ answerId: out.id, scope: out.scope.kind }),
});
