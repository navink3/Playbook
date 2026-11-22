/**
 * Organising an interview's material into proposed entries (WP-24), through @hub/ai
 * generateStructured only (rules 2 and 6).
 *
 * 1. Prepare, as a service (authoring.use, the interviewer only): every answer is one source and
 *    every document is offered in pieces of at most an excerpt's length, each its own source with
 *    its position. The output format allows only the entry types the questions lead to.
 * 2. Ask the model through generateStructured, which reads every source again as the actor,
 *    logs the call and refuses with AI_NOT_CONNECTED when there is no key.
 * 3. Check every citation: the quote must be found in the source it names. Found quotes become
 *    source pointers with a position (never text); an item left with none is a suggestion, not
 *    from the material, and is left out unless the person accepts it.
 * 4. Record the proposal (authoring.use). Nothing is written to the repository: accepting items
 *    and putting them into a draft are separate steps a person takes.
 *
 * @hub/ai depends on @hub/core, so it is loaded when first needed rather than imported here.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import {
  HubError,
  validationError,
  type Actor,
  type EntryTypeDefinition,
  type FieldDefinition,
  type SourceRef,
} from '@hub/contracts';
import { schema, type Database, type Transaction } from '@hub/db';
import { readRef, readVersion } from '@hub/vcs';
import type * as HubAi from '@hub/ai';
import { excerptAt } from '../provenance/index.js';
import { assertActive } from '../repositories/load.js';
import { registryFor } from '../repositories/registry.js';
import { defineService } from '../service/index.js';
import { locateQuote, shiftLocation, splitText } from './citations.js';
import {
  assertInterviewer,
  loadSession,
  readAnswers,
  readMaterials,
  readTexts,
  type SessionResource,
} from './load.js';
import type { Proposal, ProposalItem } from './model.js';
import { proposalView } from './proposal-view.js';
import { CAPTURE_QUESTIONS, questionTypes } from './questions.js';

/** What the call is logged as in ai_calls. */
export const EXTRACTION_PURPOSE = 'authoring.extract';

/** Most sources one extraction may use (the limit of @hub/ai, MAX_SOURCES). */
export const MAX_EXTRACTION_SOURCES = 200;

/** Most items one extraction may propose. */
export const MAX_PROPOSED_ITEMS = 60;

/** Longest quote the model may give for one citation. */
const MAX_QUOTE_LENGTH = 2000;

type AiModule = typeof HubAi;
let aiModule: Promise<AiModule> | undefined;

/** @hub/ai, loaded once, with the guided-capture answer reader registered. */
async function hubAi(): Promise<AiModule> {
  aiModule ??= import('@hub/ai').then((ai) => {
    ai.registerSourceReader('capture-answer', readCaptureAnswerSource);
    return ai;
  });
  return aiModule;
}

/**
 * Registers the authoring source readers in @hub/ai's shared registry: guided-capture answers are
 * read in full (resolveSources gives an excerpt only). Extraction does this itself; call it at
 * start-up when another feature builds prompts from capture answers.
 */
export async function registerAuthoringSourceReaders(): Promise<void> {
  await hubAi();
}

/** Whether an AI provider is connected (an Anthropic key is set), so extraction can be offered. */
export async function isAuthoringAiConnected(): Promise<boolean> {
  return (await hubAi()).isAiConnected();
}

/**
 * Reads a guided-capture answer for a prompt: the whole answer, or the text at its location.
 * Only inside the answer's own organisation; anyone else gets NOT_FOUND.
 */
export async function readCaptureAnswerSource(
  tx: Transaction,
  actor: Actor,
  source: Extract<SourceRef, { kind: 'capture-answer' }>,
): Promise<{ label: string; text: string }> {
  const [row] = await tx
    .select({
      orgId: schema.captureAnswers.orgId,
      question: schema.captureAnswers.question,
      answer: schema.captureAnswers.answer,
    })
    .from(schema.captureAnswers)
    .innerJoin(
      schema.captureSessions,
      eq(schema.captureSessions.id, schema.captureAnswers.sessionId),
    )
    .where(
      and(
        eq(schema.captureAnswers.id, source.answerId),
        eq(schema.captureAnswers.sessionId, source.sessionId),
        eq(schema.captureSessions.orgId, actor.orgId),
      ),
    )
    .limit(1);
  if (!row || row.orgId !== actor.orgId) throw new HubError('NOT_FOUND');
  const located = source.location?.start !== undefined || source.location?.end !== undefined;
  return {
    label: `Answer to "${row.question}"`,
    text: located
      ? row.answer.slice(source.location?.start ?? 0, source.location?.end ?? row.answer.length)
      : row.answer,
  };
}

// ------------------------------------------------------------ the output format

/** Field kinds the model may fill. Links, quantities, formulas and workflows are left to people. */
const FILLED_KINDS = new Set<FieldDefinition['kind']>([
  'text',
  'richText',
  'choice',
  'boolean',
  'number',
]);

function valueSchema(field: FieldDefinition): Record<string, unknown> {
  const description = field.description ?? field.label;
  let one: Record<string, unknown>;
  switch (field.kind) {
    case 'text':
    case 'richText':
      one = {
        type: 'string',
        minLength: 1,
        ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
      };
      break;
    case 'choice':
      one = { enum: field.options.map((o) => o.value) };
      break;
    case 'boolean':
      one = { type: 'boolean' };
      break;
    case 'number':
      one = {
        type: field.integer ? 'integer' : 'number',
        ...(field.minimum !== undefined ? { minimum: field.minimum } : {}),
        ...(field.maximum !== undefined ? { maximum: field.maximum } : {}),
      };
      break;
    default:
      one = {};
  }
  return field.many
    ? {
        type: 'array',
        description,
        items: one,
        ...(field.maxItems ? { maxItems: field.maxItems } : {}),
      }
    : { ...one, description };
}

/** The fields of a type the model fills, and their format. */
export function proposedDataSchema(type: EntryTypeDefinition): Record<string, unknown> {
  const fields = type.fields.filter((f) => FILLED_KINDS.has(f.kind));
  return {
    type: 'object',
    additionalProperties: false,
    required: fields.filter((f) => f.required).map((f) => f.key),
    properties: Object.fromEntries(fields.map((f) => [f.key, valueSchema(f)])),
  };
}

/** The output format: items of the allowed types, each with its citations. */
export function extractionOutputSchema(
  types: readonly EntryTypeDefinition[],
): Record<string, unknown> {
  const citations = {
    type: 'array',
    maxItems: 10,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['sourceId', 'quote'],
      properties: {
        sourceId: { type: 'string', pattern: '^source-[0-9]+$' },
        quote: { type: 'string', minLength: 1, maxLength: MAX_QUOTE_LENGTH },
      },
    },
  };
  return {
    type: 'object',
    additionalProperties: false,
    required: ['items'],
    properties: {
      items: {
        type: 'array',
        maxItems: MAX_PROPOSED_ITEMS,
        items: {
          anyOf: types.map((type) => ({
            type: 'object',
            additionalProperties: false,
            required: ['typeId', 'data', 'citations'],
            properties: {
              typeId: { enum: [type.id] },
              data: proposedDataSchema(type),
              citations,
            },
          })),
        },
      },
    },
  };
}

interface ExtractionOutput {
  items: {
    typeId: string;
    data: Record<string, unknown>;
    citations: { sourceId: string; quote: string }[];
  }[];
}

function describeType(type: EntryTypeDefinition): string {
  const fields = type.fields
    .filter((f) => FILLED_KINDS.has(f.kind))
    .map((f) => `  - ${f.key}${f.required ? ' (required)' : ''}: ${f.description ?? f.label}`);
  return [`${type.id}: ${type.label}. ${type.description}`, ...fields].join('\n');
}

const INSTRUCTIONS = `You help an expert turn their own experience into a structured playbook.

The sources are the expert's answers to an interview and documents they added. Organise what they say into proposed entries of the kinds listed in the task.

Rules:
- Use only what the sources say. Never add advice, facts, figures, steps or examples the expert did not give. Do not fill a field the sources say nothing about, unless it is required; then write it only from what they said.
- Keep the expert's meaning and words. Write plainly, in British English.
- Every item needs at least one citation: the id of the source (for example source-2) and a quote copied word for word from that source, one or two sentences long, never shortened with "...".
- If something important seems missing and the sources do not support it, you may propose it with no citations. It will be shown as a suggestion that is not from the expert's material, and left out unless the expert accepts it.
- One item per principle, rule, step, condition, input or automation opportunity. Do not repeat the same point in two items.`;

function taskFor(types: readonly EntryTypeDefinition[]): string {
  return [
    'Organise the sources into proposed entries. The kinds of entry you may propose, with their fields:',
    '',
    ...types.map(describeType),
    '',
    'Answer with the items only, each with its kind (typeId), its fields (data) and its citations.',
  ].join('\n');
}

// ------------------------------------------------------------ prepare

/** What a source's text is in the material, and where it starts in the whole answer or document. */
interface SourceText {
  source: SourceRef;
  text: string;
  offset: number;
}

interface Prepared {
  sessionId: string;
  sources: SourceRef[];
  texts: SourceText[];
  types: EntryTypeDefinition[];
}

/** Singleton types (one per repository) already in the main version, which cannot be added again. */
async function singletonsPresent(
  tx: Transaction,
  repositoryId: string,
  types: readonly EntryTypeDefinition[],
): Promise<Set<string>> {
  const singletons = types.filter((t) => t.singleton).map((t) => t.id);
  if (singletons.length === 0) return new Set();
  const main = await readRef(tx, repositoryId, 'main');
  const version = await readVersion(tx, repositoryId, main.commitId);
  return new Set(
    Object.values(version.entries)
      .map((e) => e.typeId)
      .filter((id) => singletons.includes(id)),
  );
}

const prepareExtraction = defineService<{ sessionId: string }, SessionResource, Prepared>({
  action: 'authoring.use',
  input: {
    type: 'object',
    required: ['sessionId'],
    additionalProperties: false,
    properties: { sessionId: { type: 'string', format: 'uuid' } },
  },
  load: (tx, input, actor) => loadSession(tx, actor, input.sessionId),
  act: async ({ tx, actor, resource }) => {
    assertInterviewer(actor, resource);
    assertActive(resource.repository);
    const registry = await registryFor(tx);
    const latest = registry.latestTypes();
    const ids = [
      ...new Set(
        CAPTURE_QUESTIONS.flatMap((q) => questionTypes(q, latest, resource.repository.kind)),
      ),
    ];
    const present = await singletonsPresent(
      tx,
      resource.repository.id,
      ids.map((id) => registry.latestType(id)!),
    );
    const types = ids.filter((id) => !present.has(id)).map((id) => registry.latestType(id)!);

    const texts: SourceText[] = [];
    for (const answer of await readAnswers(tx, resource.id))
      texts.push({
        source: { kind: 'capture-answer', sessionId: resource.id, answerId: answer.id },
        text: answer.answer,
        offset: 0,
      });
    const materials = await readMaterials(tx, resource.id);
    const documents = await readTexts(
      tx,
      materials.map((m) => m.id),
    );
    for (const material of materials) {
      const text = documents.get(material.id) ?? '';
      for (const piece of splitText(text))
        texts.push({
          source: {
            kind: 'file',
            fileId: material.id,
            location: { start: piece.start, end: piece.end },
          },
          text: excerptAt(text, { start: piece.start, end: piece.end }),
          offset: piece.start,
        });
    }
    if (texts.length === 0)
      throw validationError([
        {
          field: '/sessionId',
          code: 'required',
          message: 'Answer at least one question or add a document first.',
        },
      ]);
    if (texts.length > MAX_EXTRACTION_SOURCES)
      throw validationError([
        {
          field: '/materials',
          code: 'too-long',
          message:
            'There is too much material to organise at once. Remove a long document, or organise it in a separate interview.',
        },
      ]);
    if (types.length === 0)
      throw validationError([
        {
          field: '/repositoryId',
          code: 'invalid',
          message: 'None of the kinds of entry the interview leads to can be used here.',
        },
      ]);
    return { sessionId: resource.id, sources: texts.map((t) => t.source), texts, types };
  },
  auditDetails: (out) => ({ sessionId: out.sessionId, sources: out.sources.length }),
});

// ------------------------------------------------------------ citations

const keyOf = (source: SourceRef): string =>
  source.kind === 'capture-answer'
    ? `answer:${source.answerId}`
    : source.kind === 'file'
      ? `file:${source.fileId}:${source.location?.start ?? 0}`
      : `other:${JSON.stringify(source)}`;

/**
 * The citations of one proposed item that hold: each names a source given to the model, and its
 * quote is found in that source's text. They are returned as source pointers with the quote's
 * position in the whole answer or document; duplicates are removed.
 */
export function checkCitations(
  citations: readonly { sourceId: string; quote: string }[],
  given: readonly { id: string; source: SourceRef }[],
  texts: ReadonlyMap<string, SourceText>,
): SourceRef[] {
  const out: SourceRef[] = [];
  const seen = new Set<string>();
  for (const citation of citations) {
    const block = given.find((g) => g.id === citation.sourceId);
    const material = block ? texts.get(keyOf(block.source)) : undefined;
    if (!material) continue;
    const found = locateQuote(material.text, citation.quote);
    if (!found) continue;
    const location = shiftLocation(found, material.offset);
    const source: SourceRef =
      material.source.kind === 'capture-answer'
        ? { ...material.source, location }
        : material.source.kind === 'file'
          ? { kind: 'file', fileId: material.source.fileId, location }
          : material.source;
    const key = JSON.stringify(source);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(source);
  }
  return out;
}

// ------------------------------------------------------------ record

interface RecordInput {
  sessionId: string;
  aiCallId: string;
  items: ProposalItem[];
}

const recordProposal = defineService<RecordInput, SessionResource, Proposal>({
  action: 'authoring.use',
  input: (raw) => raw as RecordInput,
  load: (tx, input, actor) => loadSession(tx, actor, input.sessionId, { forUpdate: true }),
  act: async ({ tx, actor, input, resource }) => {
    assertInterviewer(actor, resource);
    const p = schema.extractionProposals;
    // A new organisation of the material replaces the earlier AI proposals of the interview.
    await tx
      .update(p)
      .set({ status: 'superseded', updatedAt: new Date().toISOString() })
      .where(
        and(
          eq(p.sessionId, resource.id),
          inArray(p.status, ['open', 'drafted']),
          // Entries written by hand are kept: only proposals made by AI are replaced.
          isNotNull(p.aiCallId),
        ),
      );
    const [row] = await tx
      .insert(p)
      .values({
        sessionId: resource.id,
        orgId: resource.orgId,
        items: input.items,
        aiCallId: input.aiCallId,
        status: 'open',
      })
      .returning();
    return proposalView(tx, actor, resource, row!);
  },
  auditDetails: (out) => ({
    sessionId: out.sessionId,
    proposalId: out.id,
    aiCallId: out.aiCallId,
    items: out.items.length,
    cited: out.items.filter((i) => i.cited).length,
  }),
});

export type ExtractProposalsOptions = HubAi.GenerateStructuredOptions;

/**
 * Organises an interview's answers and documents into proposed entries (C9 extractProposals).
 * Every item cites the material it came from; items that cite nothing are flagged as
 * suggestions. Nothing reaches the repository: a person reviews every item. Without an AI key
 * this is AI_NOT_CONNECTED, and the entries can be written by hand beside the answers instead.
 */
export async function extractProposals(
  db: Database,
  actor: Actor,
  input: unknown,
  options: ExtractProposalsOptions = {},
): Promise<Proposal> {
  const scopes = options.tokenScopes ? { tokenScopes: options.tokenScopes } : {};
  const prepared = await prepareExtraction(db, actor, input, scopes);
  const ai = await hubAi();
  const result = await ai.generateStructured<ExtractionOutput>(
    db,
    actor,
    {
      purpose: EXTRACTION_PURPOSE,
      system: INSTRUCTIONS,
      task: taskFor(prepared.types),
      sources: prepared.sources,
      outputSchema: extractionOutputSchema(prepared.types),
      modelTier: 'complex',
    },
    options,
  );
  const texts = new Map(prepared.texts.map((t) => [keyOf(t.source), t]));
  const versions = new Map(prepared.types.map((t) => [t.id, t.version]));
  const items: ProposalItem[] = result.output.items
    .filter((item) => versions.has(item.typeId))
    .map((item) => {
      const sources = checkCitations(item.citations, result.sources, texts);
      return {
        id: randomUUID(),
        typeId: item.typeId,
        typeVersion: versions.get(item.typeId)!,
        data: item.data,
        sources,
        cited: sources.length > 0,
        decision: 'pending',
      };
    });
  return recordProposal(
    db,
    actor,
    { sessionId: prepared.sessionId, aiCallId: result.aiCallId, items },
    scopes,
  );
}
