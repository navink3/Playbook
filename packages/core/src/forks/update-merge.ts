/**
 * The pure part of an update from source (C3 UPDATE_RULES), with no database: what the source
 * changed since the release the fork last took, which of those changes overlap the company's own,
 * and what the fork looks like once the company has accepted or declined each one.
 *
 * Declining works on the merge's inputs, not its output: a declined change is put back to the
 * base in the source's tree before the three-way merge, so the merge keeps the fork's version of
 * that entry, every customisation included, and the declined change raises no overlap. Everything
 * else is the ordinary @hub/vcs merge, so every overlap on an accepted change still needs a
 * resolution, and nothing is resolved automatically (MERGE_RULES never-auto-resolve).
 */
import {
  DEFAULT_BASIS,
  HubError,
  validationError,
  type Conflict,
  type EntryChange,
  type EntryObject,
  type EntryProvenance,
  type Resolution,
  type TreeObject,
  type UpdateDecision,
  type ValidationIssue,
} from '@hub/contracts';
import type { TypeRegistry } from '@hub/ontology';
import {
  applyResolutions,
  changedEntryIds,
  compareTrees,
  entryObjectsOf,
  entryTitle,
  mergeTrees,
  type ResolvedMerge,
  type TreeMergeResult,
  type Version,
} from '@hub/vcs';
import type { IncomingChange } from './model.js';

/** The three versions an update is made from. */
export interface UpdateSides {
  /** The release the fork last took (C3 base-is-last-adopted-release). */
  base: Version;
  /** The fork's main version. */
  ours: Version;
  /** The source release being taken. */
  theirs: Version;
}

/** Every entry object of the three sides, by identity. */
export function entriesOf(sides: UpdateSides): Map<string, EntryObject> {
  return entryObjectsOf(sides.base, sides.ours, sides.theirs);
}

function titleOf(registry: TypeRegistry) {
  return (entry: EntryObject) => entryTitle(registry, entry);
}

/** What the source changed since the base, and how each change meets the fork's own changes. */
export interface IncomingAnalysis {
  /** Every change from the base to the source release, per entry (C3 IncomingChange). */
  incoming: IncomingChange[];
  /** Every overlap with the company's changes, if every change were accepted. */
  conflicts: Conflict[];
}

export function analyseIncoming(sides: UpdateSides, registry: TypeRegistry): IncomingAnalysis {
  const entries = entriesOf(sides);
  const merge = mergeTrees({
    base: sides.base.tree,
    ours: sides.ours.tree,
    theirs: sides.theirs.tree,
    entries,
    titleOf: titleOf(registry),
  });
  const changes = compareTrees(sides.base.tree, sides.theirs.tree, entries, {
    titleOf: titleOf(registry),
  });
  const incoming = changes.map((change): IncomingChange => {
    const conflictIds = merge.conflicts
      .filter((c) => c.entryId === change.entryId)
      .map((c) => c.id);
    return { ...change, conflicts: conflictIds.length > 0, conflictIds };
  });
  return { incoming, conflicts: merge.conflicts };
}

/**
 * Checks the company's decisions: exactly one, accept or decline, for every incoming change, and
 * none for anything else (UPDATE_RULES explicit). Throws VALIDATION_FAILED listing every issue.
 */
export function checkDecisions(
  incoming: readonly EntryChange[],
  decisions: readonly UpdateDecision[],
): { accepted: Set<string>; declined: Set<string> } {
  const byId = new Map(incoming.map((c) => [c.entryId, c]));
  const issues: ValidationIssue[] = [];
  const accepted = new Set<string>();
  const declined = new Set<string>();
  decisions.forEach((d, i) => {
    if (!byId.has(d.entryId)) {
      issues.push({
        field: `/decisions/${i}/entryId`,
        code: 'invalid-reference',
        message: 'This is not one of the changes in this update.',
      });
      return;
    }
    if (accepted.has(d.entryId) || declined.has(d.entryId)) {
      issues.push({
        field: `/decisions/${i}/entryId`,
        code: 'not-unique',
        message: 'This change has two decisions. Choose once.',
      });
      return;
    }
    (d.decision === 'accept' ? accepted : declined).add(d.entryId);
  });
  for (const change of incoming)
    if (!accepted.has(change.entryId) && !declined.has(change.entryId))
      issues.push({
        field: '/decisions',
        code: 'required',
        message: `Choose whether to take the change to "${change.title}" or keep your version.`,
      });
  if (issues.length > 0) throw validationError(issues);
  return { accepted, declined };
}

/** The source's tree with every declined change put back as it was in the base. */
export function withoutDeclined(
  base: TreeObject,
  theirs: TreeObject,
  declined: ReadonlySet<string>,
): TreeObject {
  const hashes: Record<string, string> = { ...theirs.entries };
  for (const entryId of declined) {
    const before = base.entries[entryId];
    if (before === undefined) delete hashes[entryId];
    else hashes[entryId] = before;
  }
  const entries: Record<string, string> = {};
  for (const id of Object.keys(hashes).sort()) entries[id] = hashes[id]!;
  return { entries };
}

/**
 * The resolutions that apply once declined changes are left out. A resolution for an overlap on a
 * declined change may only keep the company's version (it is then not needed); any other choice
 * contradicts the decision and is refused. `positions` maps each kept resolution back to its place
 * in the caller's list, so issues point at what the caller sent.
 */
export function resolutionsFor(
  resolutions: readonly Resolution[],
  allConflicts: readonly Conflict[],
  declined: ReadonlySet<string>,
  titles: ReadonlyMap<string, string>,
): { kept: Resolution[]; positions: number[] } {
  const conflictById = new Map(allConflicts.map((c) => [c.id, c]));
  const issues: ValidationIssue[] = [];
  const kept: Resolution[] = [];
  const positions: number[] = [];
  resolutions.forEach((r, i) => {
    const conflict = conflictById.get(r.conflictId);
    if (conflict && declined.has(conflict.entryId)) {
      if (r.choice !== 'ours')
        issues.push({
          field: `/resolutions/${i}/choice`,
          code: 'invalid',
          message: `You chose to keep your version of "${titles.get(conflict.entryId) ?? 'this entry'}", so this overlap keeps your version too.`,
        });
      return;
    }
    kept.push(r);
    positions.push(i);
  });
  if (issues.length > 0) throw validationError(issues);
  return { kept, positions };
}

/** Moves /resolutions/<n> issue paths from the kept list back to the caller's list. */
function remapResolutionIssues(error: unknown, positions: readonly number[]): unknown {
  if (!(error instanceof HubError) || error.code !== 'VALIDATION_FAILED') return error;
  const issues = error.details?.issues;
  if (!issues) return error;
  return validationError(
    issues.map((issue) => ({
      ...issue,
      field: issue.field.replace(
        /^\/resolutions\/(\d+)/,
        (_m, n: string) => `/resolutions/${positions[Number(n)] ?? n}`,
      ),
    })),
  );
}

/** The merge the company asked for: declined changes left out, overlaps resolved, all validated. */
export interface UpdateResult {
  merge: TreeMergeResult;
  resolved: ResolvedMerge;
  accepted: Set<string>;
  declined: Set<string>;
}

/**
 * Builds the fork's new state from the decisions and resolutions. Throws VALIDATION_FAILED for
 * a decision or resolution that is not valid, and MERGE_CONFLICTS (with the overlaps still open
 * in details.conflicts) when an accepted change overlaps the company's and has no resolution.
 * Every entry of the result is validated against its type (applyResolutions).
 */
export async function buildUpdate(
  sides: UpdateSides,
  registry: TypeRegistry,
  decisions: readonly UpdateDecision[],
  resolutions: readonly Resolution[],
): Promise<UpdateResult> {
  const entries = entriesOf(sides);
  const all = analyseIncoming(sides, registry);
  const { accepted, declined } = checkDecisions(all.incoming, decisions);
  const titles = new Map(all.incoming.map((c) => [c.entryId, c.title]));
  const { kept, positions } = resolutionsFor(resolutions, all.conflicts, declined, titles);

  const merge = mergeTrees({
    base: sides.base.tree,
    ours: sides.ours.tree,
    theirs: withoutDeclined(sides.base.tree, sides.theirs.tree, declined),
    entries,
    titleOf: titleOf(registry),
  });
  const answered = new Set(kept.map((r) => r.conflictId));
  const open = merge.conflicts.filter((c) => !answered.has(c.id));
  if (open.length > 0)
    throw new HubError('MERGE_CONFLICTS', {
      message: `${open.length === 1 ? 'One change overlaps' : `${open.length} changes overlap`} with your own. Choose which version to keep for each before applying the update.`,
      details: { conflicts: open },
    });
  let resolved: ResolvedMerge;
  try {
    resolved = await applyResolutions(merge, kept, registry);
  } catch (error) {
    throw remapResolutionIssues(error, positions);
  }
  return { merge, resolved, accepted, declined };
}

/**
 * One provenance record per entry the update adds or changes in the fork (C4
 * every-change-has-provenance; C3 provenance travels with forks).
 * - Taken from the source without an overlap: the source release's own snapshot record for the
 *   entry, so the source's basis and sources travel with it.
 * - An overlap the company resolved: a new record, credited to the person applying the update
 *   (the commit's author), with the basis and sources of the side they chose.
 */
export function updateProvenance(
  sides: UpdateSides,
  update: UpdateResult,
  fromSource: Readonly<Record<string, EntryProvenance>>,
  fromFork: Readonly<Record<string, EntryProvenance>>,
): EntryProvenance[] {
  const { resolved, merge } = update;
  const choices = new Map<string, Resolution['choice'][]>();
  for (const conflict of merge.conflicts) {
    const list = choices.get(conflict.entryId) ?? [];
    list.push(resolved.resolved[conflict.id]!.choice);
    choices.set(conflict.entryId, list);
  }
  const fallback = (entryId: string): EntryProvenance => ({
    entryId,
    basis: DEFAULT_BASIS.knowledge,
    sources: [],
    ai: 'none',
  });
  const out: EntryProvenance[] = [];
  for (const entryId of changedEntryIds(resolved.tree, sides.ours.tree)) {
    const entryChoices = choices.get(entryId);
    if (!entryChoices) {
      const record = fromSource[entryId];
      out.push(record ? { ...structuredClone(record), entryId } : fallback(entryId));
      continue;
    }
    const oursHolds = sides.ours.tree.entries[entryId] !== undefined;
    const side = entryChoices.every((c) => c === 'theirs')
      ? 'theirs'
      : entryChoices.every((c) => c === 'ours') || oursHolds
        ? 'ours'
        : 'theirs';
    const record =
      side === 'theirs'
        ? (fromSource[entryId] ?? fromFork[entryId])
        : (fromFork[entryId] ?? fromSource[entryId]);
    out.push({
      entryId,
      basis: record?.basis ?? DEFAULT_BASIS.knowledge,
      sources: record ? structuredClone(record.sources) : [],
      ai: 'none',
    });
  }
  return out;
}

/** Plain-language changes from the fork's current version to the updated one. */
export function changesInFork(
  sides: UpdateSides,
  resolved: ResolvedMerge,
  registry: TypeRegistry,
): EntryChange[] {
  const entries = entriesOf(sides);
  for (const [entryId, hash] of Object.entries(resolved.hashes))
    entries.set(hash, resolved.entries[entryId]!);
  return compareTrees(sides.ours.tree, resolved.tree, entries, { titleOf: titleOf(registry) });
}
