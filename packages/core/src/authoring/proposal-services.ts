/**
 * Reviewing proposed entries: read them with their excerpts, accept, edit or reject each one, write
 * entries by hand beside the answers when there is no AI, and put the accepted ones into a draft.
 * Nothing reaches the repository unless the interviewer accepted it, and even then only as a draft
 * they publish themselves.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import {
  PlaybookError,
  validationError,
  type Actor,
  type SourceRef,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Database, type Transaction } from '@playbook/db';
import { validateEntry } from '@playbook/ontology';
import { defineService, type ServiceOptions } from '../service/index.js';
import {
  createDraft,
  getDraft,
  putDraftEntry,
  type DraftWithEntries,
  type ProvenanceInput,
} from '../repositories/index.js';
import { assertActive, personOf } from '../repositories/load.js';
import { draftRefName } from '../repositories/model.js';
import { registryFor } from '../repositories/registry.js';
import {
  assertInterviewer,
  assertPerson,
  loadSession,
  readAnswers,
  readProposal,
  readProposals,
  type SessionResource,
} from './load.js';
import {
  acceptedData,
  isAccepted,
  proposalSummary,
  type Proposal,
  type ProposalItem,
  type ProposalRow,
  type ProposalSummary,
} from './model.js';
import { proposalView } from './proposal-view.js';
import { CAPTURE_QUESTIONS, questionTypes } from './questions.js';

const UUID = { type: 'string', format: 'uuid' } as const;

/** The title drafts made from captured expertise start with. */
export const CAPTURE_DRAFT_TITLE = 'Captured expertise';

const PROPOSAL_INPUT = {
  type: 'object',
  required: ['sessionId', 'proposalId'],
  additionalProperties: false,
  properties: { sessionId: UUID, proposalId: UUID },
} as const;

interface ProposalInput {
  sessionId: string;
  proposalId: string;
}

interface ProposalResource extends SessionResource {
  proposal: ProposalRow;
}

async function loadProposal(
  tx: Transaction,
  actor: Actor,
  input: ProposalInput,
  options: { forUpdate?: boolean } = {},
): Promise<ProposalResource | null> {
  const session = await loadSession(tx, actor, input.sessionId, options);
  if (!session) return null;
  const proposal = await readProposal(tx, session.id, input.proposalId, options);
  return proposal ? { ...session, proposal } : null;
}

function assertCurrent(proposal: ProposalRow): void {
  if (proposal.status === 'superseded')
    throw new PlaybookError('CONFLICT_STALE', {
      message:
        'These proposals were replaced when the material was organised again. Open the latest ones.',
    });
}

/** Entry data checked against its type version; issues sit under /data. */
async function dataIssues(
  tx: Transaction,
  typeId: string,
  typeVersion: number,
  data: unknown,
): Promise<ValidationIssue[]> {
  const registry = await registryFor(tx);
  const issues = await validateEntry(registry, { id: typeId, version: typeVersion }, data, {
    resolveEntry: () => null,
  });
  return issues.map((i) => ({ ...i, field: `/data${i.field}` }));
}

// ------------------------------------------------------------ reads

/** The proposals of an interview, newest first, hand-written entries included. */
export const listProposals = defineService<
  { sessionId: string },
  SessionResource,
  ProposalSummary[]
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['sessionId'],
    additionalProperties: false,
    properties: { sessionId: UUID },
  },
  load: (tx, input, actor) => loadSession(tx, actor, input.sessionId),
  act: async ({ tx, resource }) => (await readProposals(tx, resource.id)).map(proposalSummary),
});

/**
 * Proposed entries with each source resolved for the reader, excerpts read now (getProposal).
 * NOT_FOUND outside the organisation.
 */
export const getProposal = defineService<ProposalInput, ProposalResource, Proposal>({
  action: 'repo.view',
  input: PROPOSAL_INPUT,
  load: (tx, input, actor) => loadProposal(tx, actor, input),
  act: async ({ tx, actor, resource }) => proposalView(tx, actor, resource, resource.proposal),
});

// ------------------------------------------------------------ decisions

export interface DecideProposalItemInput extends ProposalInput {
  itemId: string;
  decision: 'accepted' | 'edited' | 'rejected';
  /** Required when edited: the entry as the person wants it. */
  data?: Record<string, unknown>;
}

/**
 * Accepts, edits or rejects one proposed entry (decideProposalItem). Accepting or editing checks
 * the entry against its type, so only valid entries can be accepted. Only the interviewer decides,
 * and an AI agent never accepts.
 */
export const decideProposalItem = defineService<
  DecideProposalItemInput,
  ProposalResource,
  Proposal
>({
  action: 'authoring.use',
  input: {
    type: 'object',
    required: ['sessionId', 'proposalId', 'itemId', 'decision'],
    additionalProperties: false,
    properties: {
      sessionId: UUID,
      proposalId: UUID,
      itemId: UUID,
      decision: { enum: ['accepted', 'edited', 'rejected'] },
      data: { type: 'object' },
    },
  },
  load: (tx, input, actor) => loadProposal(tx, actor, input, { forUpdate: true }),
  act: async ({ tx, actor, input, resource }) => {
    assertInterviewer(actor, resource);
    if (input.decision !== 'rejected') assertPerson(actor);
    assertCurrent(resource.proposal);
    const items = resource.proposal.items;
    const index = items.findIndex((i) => i.id === input.itemId);
    if (index < 0) throw new PlaybookError('NOT_FOUND');
    const item = items[index]!;
    let next: ProposalItem;
    if (input.decision === 'rejected') next = { ...item, decision: 'rejected' };
    else if (input.decision === 'edited') {
      if (!input.data)
        throw validationError([
          { field: '/data', code: 'required', message: 'Give the entry as you want it.' },
        ]);
      const issues = await dataIssues(tx, item.typeId, item.typeVersion, input.data);
      if (issues.length > 0) throw validationError(issues);
      next = { ...item, decision: 'edited', editedData: input.data };
    } else {
      const issues = await dataIssues(tx, item.typeId, item.typeVersion, item.data);
      if (issues.length > 0) throw validationError(issues);
      const { editedData: _dropped, ...rest } = item;
      next = { ...rest, decision: 'accepted' };
    }
    const updated = items.map((i, n) => (n === index ? next : i));
    const [row] = await tx
      .update(schema.extractionProposals)
      .set({ items: updated, updatedAt: new Date().toISOString() })
      .where(eq(schema.extractionProposals.id, resource.proposal.id))
      .returning();
    return proposalView(tx, actor, resource, row!);
  },
  auditDetails: (_out, { input }) => ({
    sessionId: input.sessionId,
    proposalId: input.proposalId,
    itemId: input.itemId,
    decision: input.decision,
  }),
});

/** Accepts every pending item that cites the material. Suggestions not from it stay out. */
export const acceptCitedItems = defineService<ProposalInput, ProposalResource, Proposal>({
  action: 'authoring.use',
  input: PROPOSAL_INPUT,
  load: (tx, input, actor) => loadProposal(tx, actor, input, { forUpdate: true }),
  act: async ({ tx, actor, resource }) => {
    assertInterviewer(actor, resource);
    assertPerson(actor);
    assertCurrent(resource.proposal);
    const items: ProposalItem[] = [];
    const issues: ValidationIssue[] = [];
    for (const [n, item] of resource.proposal.items.entries()) {
      if (item.decision !== 'pending' || !item.cited) {
        items.push(item);
        continue;
      }
      const problems = await dataIssues(tx, item.typeId, item.typeVersion, item.data);
      if (problems.length > 0) {
        issues.push(...problems.map((p) => ({ ...p, field: `/items/${n}${p.field}` })));
        items.push(item);
      } else items.push({ ...item, decision: 'accepted' });
    }
    const [row] = await tx
      .update(schema.extractionProposals)
      .set({ items, updatedAt: new Date().toISOString() })
      .where(eq(schema.extractionProposals.id, resource.proposal.id))
      .returning();
    // Items that need editing first stay pending; the others are accepted.
    return proposalView(tx, actor, resource, row!);
  },
  auditDetails: (out) => ({
    proposalId: out.id,
    accepted: out.items.filter((i) => i.decision === 'accepted').length,
  }),
});

// ------------------------------------------------------------ entries written by hand

export interface WriteProposalItemInput {
  sessionId: string;
  typeId: string;
  data: Record<string, unknown>;
  /** The answers the entry was written from: its sources. */
  answerIds?: string[];
}

/**
 * Adds an entry the person wrote by hand beside their answers, the path that works with no AI.
 * It is checked against its type and kept as accepted in the interview's hand-written list, with
 * the answers it was written from as its sources; createDraftFromProposal puts it in the draft.
 */
export const writeProposalItem = defineService<WriteProposalItemInput, SessionResource, Proposal>({
  action: 'authoring.use',
  input: {
    type: 'object',
    required: ['sessionId', 'typeId', 'data'],
    additionalProperties: false,
    properties: {
      sessionId: UUID,
      typeId: { type: 'string', minLength: 1, maxLength: 200 },
      data: { type: 'object' },
      answerIds: { type: 'array', maxItems: 50, items: UUID },
    },
  },
  load: (tx, input, actor) => loadSession(tx, actor, input.sessionId, { forUpdate: true }),
  act: async ({ tx, actor, input, resource }) => {
    assertInterviewer(actor, resource);
    assertPerson(actor);
    assertActive(resource.repository);
    const registry = await registryFor(tx);
    const allowed = new Set(
      CAPTURE_QUESTIONS.flatMap((q) =>
        questionTypes(q, registry.latestTypes(), resource.repository.kind),
      ),
    );
    const type = allowed.has(input.typeId) ? registry.latestType(input.typeId) : undefined;
    if (!type)
      throw validationError([
        {
          field: '/typeId',
          code: 'not-an-option',
          message: 'This kind of entry is not one the interview leads to.',
        },
      ]);
    const answers = new Set((await readAnswers(tx, resource.id)).map((a) => a.id));
    const issues: ValidationIssue[] = [];
    for (const [n, id] of (input.answerIds ?? []).entries())
      if (!answers.has(id))
        issues.push({
          field: `/answerIds/${n}`,
          code: 'invalid-reference',
          message: 'This is not an answer in this interview.',
        });
    issues.push(...(await dataIssues(tx, type.id, type.version, input.data)));
    if (issues.length > 0) throw validationError(issues);

    const sources: SourceRef[] = [...new Set(input.answerIds ?? [])].map((answerId) => ({
      kind: 'capture-answer',
      sessionId: resource.id,
      answerId,
    }));
    const item: ProposalItem = {
      id: randomUUID(),
      typeId: type.id,
      typeVersion: type.version,
      data: input.data,
      sources,
      cited: sources.length > 0,
      decision: 'accepted',
    };
    const p = schema.extractionProposals;
    const [manual] = await tx
      .select()
      .from(p)
      .where(and(eq(p.sessionId, resource.id), isNull(p.aiCallId), ne(p.status, 'superseded')))
      .orderBy(desc(p.createdAt))
      .limit(1);
    const [row] = manual
      ? await tx
          .update(p)
          .set({ items: [...manual.items, item], updatedAt: new Date().toISOString() })
          .where(eq(p.id, manual.id))
          .returning()
      : await tx
          .insert(p)
          .values({ sessionId: resource.id, orgId: resource.orgId, items: [item], status: 'open' })
          .returning();
    return proposalView(tx, actor, resource, row!);
  },
  auditDetails: (out) => ({ sessionId: out.sessionId, proposalId: out.id }),
});

// ------------------------------------------------------------ into a draft

interface DraftPlan {
  repositoryId: string;
  /** A draft of the interview's that still exists, to add to. */
  draftId: string | null;
  aiCallId: string | null;
  items: ProposalItem[];
}

/** The newest draft an earlier proposal of the interview went into, if it still exists. */
async function liveDraftOf(tx: Transaction, resource: SessionResource): Promise<string | null> {
  const proposals = await readProposals(tx, resource.id);
  const ids = [...new Set(proposals.map((p) => p.draftRef).filter((d): d is string => !!d))];
  if (ids.length === 0) return null;
  const refs = await tx
    .select({ name: schema.refs.name })
    .from(schema.refs)
    .where(
      and(
        eq(schema.refs.repositoryId, resource.repository.id),
        inArray(schema.refs.name, ids.map(draftRefName)),
      ),
    );
  const live = new Set(refs.map((r) => r.name));
  return ids.find((id) => live.has(draftRefName(id))) ?? null;
}

const planDraft = defineService<ProposalInput, ProposalResource, DraftPlan>({
  action: 'authoring.use',
  input: PROPOSAL_INPUT,
  load: (tx, input, actor) => loadProposal(tx, actor, input),
  act: async ({ tx, actor, resource }) => {
    assertInterviewer(actor, resource);
    assertPerson(actor);
    assertCurrent(resource.proposal);
    assertActive(resource.repository);
    const items = resource.proposal.items.filter(isAccepted);
    if (items.length === 0)
      throw validationError([
        {
          field: '/items',
          code: 'required',
          message: 'Accept at least one entry before putting them into a draft.',
        },
      ]);
    return {
      repositoryId: resource.repository.id,
      draftId: await liveDraftOf(tx, resource),
      aiCallId: resource.proposal.aiCallId,
      items,
    };
  },
});

const recordDraft = defineService<
  ProposalInput & { draftId: string; drafted: boolean },
  ProposalResource,
  { draftId: string }
>({
  action: 'authoring.use',
  input: (raw) => raw as ProposalInput & { draftId: string; drafted: boolean },
  load: (tx, input, actor) => loadProposal(tx, actor, input, { forUpdate: true }),
  act: async ({ tx, actor, input, resource }) => {
    assertInterviewer(actor, resource);
    await tx
      .update(schema.extractionProposals)
      .set({
        draftRef: input.draftId,
        ...(input.drafted ? { status: 'drafted' } : {}),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(schema.extractionProposals.id, resource.proposal.id));
    return { draftId: input.draftId };
  },
  auditDetails: (out, { input }) => ({ proposalId: input.proposalId, draftId: out.draftId }),
});

/**
 * The provenance an accepted item goes into the draft with. Written by hand: no AI, its answers as
 * sources. Proposed by AI: ai-proposed (or ai-proposed-edited), the call, the person who accepted
 * it, and its citations; a suggestion that cited nothing rests on the person who accepted it.
 */
export function provenanceForItem(
  item: ProposalItem,
  aiCallId: string | null,
  acceptedBy: string,
  now = new Date(),
): ProvenanceInput {
  if (aiCallId === null) return { basis: 'expert-knowledge', sources: item.sources, ai: 'none' };
  return {
    basis: 'expert-knowledge',
    sources: item.cited
      ? item.sources
      : [{ kind: 'person', userId: acceptedBy, statedAt: now.toISOString() }],
    ai: item.decision === 'edited' ? 'ai-proposed-edited' : 'ai-proposed',
    aiCallId,
    acceptedBy,
  };
}

/**
 * Puts the accepted entries of a proposal into a draft (createDraftFromProposal): the interview's
 * draft when it still exists, otherwise a new one. Pending and rejected items are never put in.
 * Each entry keeps the item's id, so doing this again adds only what was accepted since. The draft
 * is the person's own: they save and publish it like any other. A token's scopes
 * (options.tokenScopes) apply to every step.
 */
export async function createDraftFromProposal(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ServiceOptions = {},
): Promise<DraftWithEntries> {
  const scopes = options.tokenScopes ? { tokenScopes: options.tokenScopes } : {};
  const plan = await planDraft(db, actor, input, scopes);
  const ids = input as ProposalInput;
  let draftId = plan.draftId;
  if (!draftId) {
    draftId = (
      await createDraft(
        db,
        actor,
        { repositoryId: plan.repositoryId, title: CAPTURE_DRAFT_TITLE },
        scopes,
      )
    ).id;
    await recordDraft(db, actor, { ...ids, draftId, drafted: false }, scopes);
  }
  const acceptedBy = personOf(actor);
  for (const item of plan.items) {
    try {
      await putDraftEntry(
        db,
        actor,
        {
          repositoryId: plan.repositoryId,
          draftId,
          entryId: item.id,
          entry: { typeId: item.typeId, typeVersion: item.typeVersion, data: acceptedData(item) },
          provenance: provenanceForItem(item, plan.aiCallId, acceptedBy),
        },
        scopes,
      );
    } catch (error) {
      if (!(error instanceof PlaybookError)) throw error;
      throw new PlaybookError(error.code, {
        message: error.message,
        ...(error.field !== undefined ? { field: error.field } : {}),
        details: { ...(error.details ?? {}), itemId: item.id, draftId },
        cause: error,
      });
    }
  }
  await recordDraft(db, actor, { ...ids, draftId, drafted: true }, scopes);
  return getDraft(db, actor, { repositoryId: plan.repositoryId, draftId }, scopes);
}
