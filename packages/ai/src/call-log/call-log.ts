/**
 * The AI call log: one ai_calls row per call that got past authorisation and the context
 * builder, whatever happened next. It records who asked, for whom, what for, every source placed
 * in the prompt, the model, tokens, cost and the outcome. It never records prompt or answer text.
 */
import { and, desc, eq } from 'drizzle-orm';
import type { Actor, ErrorCode, SourceRef } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';

/**
 * in-progress: the call has passed every check and its worst-case cost is reserved against the
 * monthly limit while the model is asked; the row is then updated with the outcome.
 * succeeded: a validated answer was returned. not-connected: no key, or the key was refused.
 * limit-reached: over the monthly limit, no model called. output-invalid: the answer failed its
 * schema twice, or the model declined. failed: any other error.
 */
export const AI_CALL_STATUSES = [
  'in-progress',
  'succeeded',
  'not-connected',
  'limit-reached',
  'output-invalid',
  'failed',
] as const;
export type AiCallStatus = (typeof AI_CALL_STATUSES)[number];

export interface AiCallRecord {
  purpose: string;
  provider: string;
  /** The model that answered; null when no model was called. */
  model: string | null;
  sources: readonly SourceRef[];
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  status: AiCallStatus;
  errorCode?: ErrorCode | null;
}

export interface AiCall extends AiCallRecord {
  id: string;
  orgId: string;
  actorKind: Actor['kind'];
  actorId: string;
  onBehalfOf: string | null;
  createdAt: string;
}

/** The status recorded for an error code. */
export function statusForError(code: ErrorCode): AiCallStatus {
  switch (code) {
    case 'AI_NOT_CONNECTED':
      return 'not-connected';
    case 'AI_LIMIT_REACHED':
      return 'limit-reached';
    case 'AI_OUTPUT_INVALID':
      return 'output-invalid';
    default:
      return 'failed';
  }
}

/** Appends one ai_calls row in the actor's organisation and returns its id. */
export async function recordAiCall(
  tx: Transaction,
  actor: Actor,
  record: AiCallRecord,
): Promise<string> {
  const [row] = await tx
    .insert(schema.aiCalls)
    .values({
      orgId: actor.orgId,
      actorKind: actor.kind,
      actorId: actor.id,
      onBehalfOf: actor.onBehalfOf ?? null,
      purpose: record.purpose,
      provider: record.provider,
      model: record.model,
      sources: [...record.sources],
      inputTokens: record.inputTokens,
      outputTokens: record.outputTokens,
      costUsd: record.costUsd.toFixed(6),
      status: record.status,
      errorCode: record.errorCode ?? null,
    })
    .returning({ id: schema.aiCalls.id });
  return row!.id;
}

/** Records the outcome of a call that was logged as in-progress: model, tokens, cost, status. */
export async function completeAiCall(
  tx: Transaction,
  id: string,
  outcome: Pick<
    AiCallRecord,
    'model' | 'inputTokens' | 'outputTokens' | 'costUsd' | 'status' | 'errorCode'
  >,
): Promise<void> {
  const updated = await tx
    .update(schema.aiCalls)
    .set({
      model: outcome.model,
      inputTokens: outcome.inputTokens,
      outputTokens: outcome.outputTokens,
      costUsd: outcome.costUsd.toFixed(6),
      status: outcome.status,
      errorCode: outcome.errorCode ?? null,
    })
    .where(and(eq(schema.aiCalls.id, id), eq(schema.aiCalls.status, 'in-progress')))
    .returning({ id: schema.aiCalls.id });
  if (updated.length === 0) throw new Error(`AI call ${id} is not in progress.`);
}

type Row = typeof schema.aiCalls.$inferSelect;

function toAiCall(row: Row): AiCall {
  return {
    id: row.id,
    orgId: row.orgId,
    actorKind: row.actorKind,
    actorId: row.actorId,
    onBehalfOf: row.onBehalfOf,
    purpose: row.purpose,
    provider: row.provider,
    model: row.model,
    sources: row.sources,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    costUsd: Number(row.costUsd),
    status: row.status as AiCallStatus,
    errorCode: (row.errorCode as ErrorCode | null) ?? null,
    createdAt: row.createdAt,
  };
}

/** The organisation's AI calls, newest first (row-level security limits them to the actor's). */
export async function listAiCalls(
  tx: Transaction,
  orgId: string,
  options: { limit?: number; purpose?: string } = {},
): Promise<AiCall[]> {
  const rows = await tx
    .select()
    .from(schema.aiCalls)
    .where(
      and(
        eq(schema.aiCalls.orgId, orgId),
        options.purpose ? eq(schema.aiCalls.purpose, options.purpose) : undefined,
      ),
    )
    .orderBy(desc(schema.aiCalls.createdAt))
    .limit(options.limit ?? 100);
  return rows.map(toAiCall);
}
