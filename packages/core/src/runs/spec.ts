/**
 * Which spec a run executes. A live run executes exactly the approved version: the hub.automation
 * entry at the automation's approved_commit_id, whose spec must hash to approved_spec_hash.
 */
import { createHash } from 'node:crypto';
import { PlaybookError, type AutomationSpec } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { readEntryAt } from '@playbook/vcs';
import { eq } from 'drizzle-orm';

export type AutomationRow = typeof schema.automations.$inferSelect;

/** JSON with object keys sorted at every level, so equal specs give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * The hash of a spec (RunRecord.specHash): SHA-256 of its canonical JSON, as `sha256:<64 hex
 * characters>`. The approval must store the same hash in automations.approved_spec_hash.
 */
export function specHash(spec: AutomationSpec): string {
  return `sha256:${createHash('sha256').update(canonicalJson(spec)).digest('hex')}`;
}

/** The automation row as the transaction's actor sees it. */
export async function readAutomation(
  tx: Transaction,
  automationId: string,
): Promise<AutomationRow | null> {
  const [row] = await tx
    .select()
    .from(schema.automations)
    .where(eq(schema.automations.id, automationId))
    .limit(1);
  return row ?? null;
}

/** The spec in an automation's hub.automation entry at a version. */
export async function readSpecAt(
  tx: Transaction,
  automation: Pick<AutomationRow, 'repositoryId' | 'entryId'>,
  commitId: string,
): Promise<AutomationSpec> {
  const entry = await readEntryAt(tx, automation.repositoryId, commitId, automation.entryId);
  const spec = (entry.data as { spec?: unknown }).spec;
  if (!isSpecShaped(spec))
    throw new PlaybookError('AUTOMATION_INVALID', {
      message: 'This version of the automation has no workflow that can run.',
    });
  return spec;
}

/**
 * The approved spec of an automation, or AUTOMATION_NOT_APPROVED when it has no approved version
 * or the version does not hash to what was approved.
 */
export async function readApprovedSpec(
  tx: Transaction,
  automation: AutomationRow,
): Promise<{ spec: AutomationSpec; commitId: string; hash: string }> {
  const commitId = automation.approvedCommitId;
  const hash = automation.approvedSpecHash;
  if (!commitId || !hash) throw new PlaybookError('AUTOMATION_NOT_APPROVED');
  const spec = await readSpecAt(tx, automation, commitId);
  if (specHash(spec) !== hash)
    throw new PlaybookError('AUTOMATION_NOT_APPROVED', {
      message: 'This version of the automation is not the one that was approved.',
    });
  return { spec, commitId, hash };
}

/** Whether a value has the outline of an automation spec spec (the validator, checks the rest). */
export function isSpecShaped(value: unknown): value is AutomationSpec {
  const spec = value as Partial<AutomationSpec> | null;
  return (
    !!spec &&
    typeof spec === 'object' &&
    spec.specVersion === 1 &&
    Array.isArray(spec.steps) &&
    Array.isArray(spec.inputs) &&
    !!spec.trigger &&
    typeof spec.trigger === 'object'
  );
}
