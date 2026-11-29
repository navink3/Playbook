/**
 * Reading what an adaptation is worked out from, as the actor through row-level security: the
 * fork at its main version or a draft, and the company data its data links point at (the Company
 * Brain, datasets and connections, all of the actor's own organisation). Adaptation is company
 * work, so only the forking organisation loads a fork (loadFork); anyone else gets NOT_FOUND.
 */
import { and, eq, inArray } from 'drizzle-orm';
import {
  PlaybookError,
  ISSUE_CODES,
  type Actor,
  type Basis,
  type DataSourceValue,
  type Entry,
  type EntryProvenance,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { TypeRegistry } from '@playbook/ontology';
import { readRef, readVersion } from '@playbook/vcs';
import { loadFork, type ForkResource } from '../forks/index.js';
import { industryLineage, industryOf } from '../industry/index.js';
import { brainLinkIssues, type EntryState } from '../links/index.js';
import {
  entryProvenanceOf,
  loadDraft,
  loadHistoryIndex,
  registryFor,
} from '../repositories/index.js';
import { readDraftState, stateOf } from '../repositories/entries.js';
import type { LinkCheck } from './analyse.js';
import { referenceId } from './analyse.js';
import { ADAPTATION_TYPES, type IndustryFit, type LastProposal } from './model.js';

export type { ForkResource };

/** A fork of the actor's own organisation; null (NOT_FOUND) for anything else. */
export function loadAdaptationFork(
  tx: Transaction,
  actor: Actor,
  repositoryId: string,
): Promise<ForkResource | null> {
  return loadFork(tx, actor, repositoryId);
}

/** A version of the fork with its entries. */
export interface ForkState {
  registry: TypeRegistry;
  state: Map<string, Entry>;
  /** The main version, or the draft's saved version. */
  versionId: string;
  draftId?: string;
  /** For a draft: the provenance of its unsaved changes, by entry id. */
  pending?: Map<string, EntryProvenance>;
}

/** The fork's entries at its main version, or in a draft with its unsaved changes. */
export async function readForkState(
  tx: Transaction,
  resource: ForkResource,
  draftId?: string,
): Promise<ForkState> {
  const registry = await registryFor(tx);
  if (draftId !== undefined) {
    const draft = await loadDraft(tx, resource.id, draftId);
    if (!draft) throw new PlaybookError('NOT_FOUND');
    const read = await readDraftState(tx, resource.id, draft.ref.name, draft.ref.commitId);
    const pending = new Map<string, EntryProvenance>();
    for (const change of read.changes)
      if (change.entry && change.provenance) pending.set(change.entryId, change.provenance);
    return { registry, state: read.state, versionId: draft.ref.commitId, draftId, pending };
  }
  const main = await readRef(tx, resource.id, 'main');
  const version = await readVersion(tx, resource.id, main.commitId);
  return { registry, state: stateOf(version), versionId: main.commitId };
}

/** The organisation's Company Brain at its main version, with each fact's current basis. */
export interface BrainState {
  repositoryId: string;
  commitId: string;
  entries: EntryState;
  basisOf(entryId: string): Basis | undefined;
}

/** The actor's organisation's Company Brain; null when it has none yet. */
export async function readBrain(tx: Transaction, actor: Actor): Promise<BrainState | null> {
  const r = schema.repositories;
  const [row] = await tx
    .select({ id: r.id })
    .from(r)
    .where(and(eq(r.orgId, actor.orgId), eq(r.kind, 'brain')))
    .limit(1);
  if (!row) return null;
  const main = await readRef(tx, row.id, 'main');
  const version = await readVersion(tx, row.id, main.commitId);
  const records = entryProvenanceOf(await loadHistoryIndex(tx, row.id, main.commitId), 'brain');
  return {
    repositoryId: row.id,
    commitId: main.commitId,
    entries: stateOf(version),
    basisOf: (entryId) => records[entryId]?.basis,
  };
}

/** Reads the brain once per transaction, on first use. */
export function brainReader(tx: Transaction, actor: Actor): () => Promise<BrainState | null> {
  let brain: Promise<BrainState | null> | undefined;
  return () => (brain ??= readBrain(tx, actor));
}

/** The data source a data link points at, when it has one. */
export function linkSource(entry: Entry): DataSourceValue | undefined {
  const source = entry.data.source;
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return undefined;
  return source as DataSourceValue;
}

/** Strips the generic "points at nothing" lead-in from a link issue, keeping what is wrong. */
function problemText(message: string): string {
  const lead = `${ISSUE_CODES['invalid-reference']} `;
  return message.startsWith(lead) ? message.slice(lead.length) : message;
}

/**
 * Checks every data link of a version: what it points at must exist in the actor's organisation
 * (the same checks as saving, core/links), and a connected app must not be disconnected. Also
 * works out what each link's data rests on: datasets and connected apps are company data
 * (verified), a Company Brain fact has its own basis.
 */
export async function checkLinks(
  tx: Transaction,
  actor: Actor,
  fork: ForkState,
  brain: () => Promise<BrainState | null>,
): Promise<Map<string, LinkCheck>> {
  const links = [...fork.state.values()].filter((e) => e.typeId === ADAPTATION_TYPES.link);
  const out = new Map<string, LinkCheck>();
  if (links.length === 0) return out;

  const connectionIds = links
    .map(linkSource)
    .flatMap((s) => (s?.kind === 'connector-tool' ? [s.connectionId] : []));
  const statuses = new Map<string, string>();
  if (connectionIds.length > 0) {
    const c = schema.connections;
    const rows = await tx
      .select({ id: c.id, status: c.status })
      .from(c)
      .where(and(inArray(c.id, [...new Set(connectionIds)]), eq(c.orgId, actor.orgId)));
    for (const row of rows) statuses.set(row.id, row.status);
  }

  for (const link of links) {
    const issues = await brainLinkIssues(tx, fork.registry, actor, link, fork.state, null, {
      brainEntries: async () => (await brain())?.entries ?? new Map(),
    });
    const problems = issues.map((i) => problemText(i.message));
    const source = linkSource(link);
    let evidenceBasis: Basis = 'verified-fact';
    if (source?.kind === 'connector-tool' && statuses.get(source.connectionId) === 'disconnected')
      problems.push('The connected app it uses has been disconnected.');
    if (source?.kind === 'brain-entry')
      evidenceBasis = (await brain())?.basisOf(source.entryId) ?? 'assumption';
    if (!referenceId(link.data.requirement)) problems.push('It names no data requirement.');
    out.set(link.id, { problems, evidenceBasis });
  }
  return out;
}

/**
 * What each condition check (hub.applicability-check) of a version rests on: the basis recorded
 * for it in that version, or for an unsaved change in a draft, the basis it was put with.
 */
export async function checkBases(
  tx: Transaction,
  resource: ForkResource,
  fork: ForkState,
): Promise<Map<string, Basis>> {
  const checks = [...fork.state.values()].filter((e) => e.typeId === ADAPTATION_TYPES.check);
  const out = new Map<string, Basis>();
  if (checks.length === 0) return out;
  const records = entryProvenanceOf(
    await loadHistoryIndex(tx, resource.id, fork.versionId),
    resource.row.kind,
  );
  for (const check of checks) {
    const basis = fork.pending?.get(check.id)?.basis ?? records[check.id]?.basis;
    if (basis) out.set(check.id, basis);
  }
  return out;
}

/** Whether the playbook names the company's industry or the sector it belongs to. */
export async function industryFit(
  tx: Transaction,
  actor: Actor,
  resource: ForkResource,
): Promise<IndustryFit> {
  const company = await industryOf(tx, actor.orgId);
  const playbook = [...(resource.row.industryCodes ?? [])];
  if (!company || playbook.length === 0) return { company, playbook, fits: null };
  const lineage = await industryLineage(tx, company.code);
  return { company, playbook, fits: lineage.some((code) => playbook.includes(code)) };
}

/** The adaptations row of a fork, if adaptation has been started. */
export async function readAdaptationRow(tx: Transaction, forkId: string) {
  const a = schema.adaptations;
  const [row] = await tx.select().from(a).where(eq(a.forkRepositoryId, forkId)).limit(1);
  return row ?? null;
}

/** The change request of the latest proposal, if it can still be read. */
export async function readLastProposal(
  tx: Transaction,
  changeRequestId: string | null,
): Promise<LastProposal | undefined> {
  if (!changeRequestId) return undefined;
  const c = schema.changeRequests;
  const [row] = await tx
    .select({ id: c.id, number: c.number, status: c.status })
    .from(c)
    .where(eq(c.id, changeRequestId))
    .limit(1);
  return row ? { changeRequestId: row.id, number: row.number, status: row.status } : undefined;
}
