/**
 * Sending automations back to draft ("Needs approval again", C5 lifecycle rule 3): any edit, or an
 * adopted update that changes or removes an entry the automation is based on. Going back to draft
 * withdraws the approval and the test, so live runs are refused (the runner checks the state and
 * the approved hash before every step) until it is tested and approved again.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Actor, AutomationSpec, InvalidationReason } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { recordAudit } from '../audit/index.js';
import { readSpecAt } from '../runs/index.js';
import { currentSpecOf, type AutomationRow } from './load.js';

/** States an automation leaves for draft when it needs approval again. */
export const NEEDS_APPROVAL_AGAIN_FROM = ['tested', 'approved', 'active', 'paused'] as const;

/** The row values that send an automation back to draft, withdrawing its test and approval. */
export function draftValues(reason: InvalidationReason | null) {
  return {
    state: 'draft' as const,
    invalidatedReason: reason,
    testedCommitId: null,
    lastTestRunId: null,
    approvedCommitId: null,
    approvedSpecHash: null,
    approvedBy: null,
    approvedAt: null,
    activatedBy: null,
    activatedAt: null,
    updatedAt: new Date().toISOString(),
  };
}

export interface ReturnToDraftInput {
  /** The repository whose entries changed (for a fork update: the fork). */
  repositoryId: string;
  /** Also match automations based on entries of this repository (a fork's source). */
  sourceRepositoryId?: string;
  /** Entries added, changed or removed. */
  entryIds: readonly string[];
  reason: Extract<InvalidationReason, 'source-updated' | 'edited'>;
}

export interface ReturnedToDraft {
  automationId: string;
  from: AutomationRow['state'];
  reason: InvalidationReason;
}

async function specsOf(tx: Transaction, row: AutomationRow): Promise<AutomationSpec[]> {
  const specs: AutomationSpec[] = [];
  for (const commitId of [row.approvedCommitId, row.testedCommitId]) {
    if (!commitId) continue;
    try {
      specs.push(await readSpecAt(tx, row, commitId));
    } catch {
      // A version that holds no workflow cannot be what it was based on.
    }
  }
  const current = await currentSpecOf(tx, row);
  if (current.spec) specs.push(current.spec);
  return specs;
}

/**
 * Inside the caller's transaction, sends back to draft every automation of the actor's
 * organisation that needs approval again because these entries changed: one whose own entry is
 * among them (edited), or one based on any of them (C5 basedOn, in the approved, tested or current
 * workflow). Each is audited. Automations already in draft or retired are left as they are.
 *
 * Called by core/forks applyUpdate with the entries an adopted update changed or removed. The
 * job queue's schedule is not touched inside the transaction: a schedule left behind fires once,
 * finds the automation not active, removes itself and starts nothing (WP-29).
 */
export async function returnAutomationsToDraft(
  tx: Transaction,
  actor: Actor,
  input: ReturnToDraftInput,
): Promise<ReturnedToDraft[]> {
  const ids = new Set(input.entryIds);
  if (ids.size === 0) return [];
  const repositories = new Set(
    [input.repositoryId, input.sourceRepositoryId].filter((r): r is string => !!r),
  );
  const a = schema.automations;
  const candidates = await tx
    .select()
    .from(a)
    .where(and(eq(a.orgId, actor.orgId), inArray(a.state, [...NEEDS_APPROVAL_AGAIN_FROM])))
    .for('update');

  const returned: ReturnedToDraft[] = [];
  for (const row of candidates) {
    let reason: InvalidationReason | null = null;
    if (row.repositoryId === input.repositoryId && ids.has(row.entryId)) reason = 'edited';
    else {
      const specs = await specsOf(tx, row);
      const based = specs.some((spec) =>
        (spec.basedOn ?? []).some((b) => repositories.has(b.repositoryId) && ids.has(b.entryId)),
      );
      if (based) reason = input.reason;
    }
    if (!reason) continue;
    await tx.update(a).set(draftValues(reason)).where(eq(a.id, row.id));
    await recordAudit(tx, {
      actor,
      action: 'automation.edit',
      resourceKind: 'automation',
      resourceId: row.id,
      result: 'allowed',
      details: { from: row.state, to: 'draft', reason, repositoryId: input.repositoryId },
    });
    returned.push({ automationId: row.id, from: row.state, reason });
  }
  return returned;
}
