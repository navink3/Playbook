/**
 * What the adaptation screen needs on the server: the fork (only the organisation's own forks
 * are adapted), the version being adapted (the main version, or a draft for a fork that changes
 * only through review), the company data a requirement can be linked to, and the latest
 * customisations AI proposed, each with what it rests on and where it comes from. Everything is
 * read through @hub/core and @hub/connectors with the request's actor.
 */
import { notFound } from 'next/navigation';
import {
  HubError,
  type Actor,
  type Basis,
  type AiInvolvement,
  type DataSourceValue,
  type EntryTypeDefinition,
  type FieldChange,
  type ResolvedSource,
} from '@hub/contracts';
import {
  appDatabase,
  getBrain,
  getChangeRequest,
  getChangeRequestChanges,
  getDraft,
  listEntries,
  type ChangeRequestDetails,
  type EntryView as EntryRecord,
  type LastProposal,
} from '@hub/core';
import { brainFacts, connectionChoices, datasetChoices } from '../brain/server';
import { requireFork, type ForkContext } from '../collaboration/server';
import { roleAllows } from '../repository/labels';
import { requireUuid } from '../repository/server';
import { dataChoiceValue } from './labels';

export interface AdaptContext extends ForkContext {
  /** The draft being adapted, for a fork that changes only through review. */
  draftId?: string;
  /** Whether this person may link data and choose settings (C7 adaptation.run). */
  canChange: boolean;
}

/**
 * The organisation's own fork, and the draft named in the address when there is one (it must be
 * a draft of this fork). Anything else is the not-found screen.
 */
export async function adaptContext(id: string, draftParam?: string): Promise<AdaptContext> {
  const context = await requireFork(id);
  if (context.repository.kind !== 'knowledge') notFound();
  let draftId: string | undefined;
  if (draftParam) {
    draftId = requireUuid(draftParam);
    try {
      await getDraft(appDatabase(), context.actor, {
        repositoryId: context.repository.id,
        draftId,
      });
    } catch (error) {
      if (error instanceof HubError && error.code === 'NOT_FOUND') notFound();
      throw error;
    }
  }
  return {
    ...context,
    ...(draftId ? { draftId } : {}),
    canChange:
      context.repository.status === 'active' &&
      roleAllows(context.organisation.role, 'adaptationRun'),
  };
}

/** The entries of the version being adapted, by id: requirement and parameter details. */
export async function forkEntries(context: AdaptContext): Promise<Map<string, EntryRecord>> {
  const listing = await listEntries(appDatabase(), context.actor, {
    repositoryId: context.repository.id,
    ...(context.draftId ? { at: `draft:${context.draftId}` } : {}),
  });
  return new Map(listing.entries.map((e) => [e.id, e]));
}

// ------------------------------------------------------------ company data to link

/** One piece of company data a requirement can be linked to. */
export interface DataChoice {
  value: string;
  label: string;
}

export interface DataChoiceGroup {
  label: string;
  choices: DataChoice[];
}

function isRefusal(error: unknown): boolean {
  return error instanceof HubError && (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN');
}

/**
 * The company data a requirement can be linked to, as the Company Brain screens offer it: each
 * column of a dataset in use, each tool of a connected app, and each Company Brain fact.
 */
export async function dataChoices(actor: Actor): Promise<DataChoiceGroup[]> {
  const brainId = await getBrain(appDatabase(), actor).then(
    (brain) => brain.repository.id,
    (error: unknown) => {
      if (isRefusal(error) || (error instanceof HubError && error.code === 'AGENT_NOT_ALLOWED'))
        return null;
      throw error;
    },
  );
  const [datasets, connections, facts] = await Promise.all([
    datasetChoices(actor),
    connectionChoices(actor),
    brainId ? brainFacts(actor, brainId) : Promise.resolve([]),
  ]);
  const groups: DataChoiceGroup[] = [];
  for (const { dataset, version, columns } of datasets)
    groups.push({
      label: `Dataset: ${dataset.name}`,
      choices: columns.map((column) => ({
        value: dataChoiceValue({
          kind: 'dataset-column',
          datasetId: dataset.id,
          column: column.key,
        }),
        label: `${dataset.name}, version ${version}: ${column.label}`,
      })),
    });
  const tools: DataChoice[] = [];
  for (const { connection, definition } of connections)
    for (const tool of definition?.tools ?? [])
      tools.push({
        value: dataChoiceValue({
          kind: 'connector-tool',
          connectionId: connection.id,
          toolId: tool.id,
        }),
        label: `${connection.name}: ${tool.name}`,
      });
  if (tools.length > 0) groups.push({ label: 'Connected apps', choices: tools });
  if (facts.length > 0)
    groups.push({
      label: 'Company Brain',
      choices: facts.map((fact) => ({
        value: dataChoiceValue({ kind: 'brain-entry', entryId: fact.id }),
        label: fact.title || 'Untitled fact',
      })),
    });
  return groups.filter((g) => g.choices.length > 0);
}

/** What a link points at, in words, from the choices offered. */
export function describeSource(
  groups: readonly DataChoiceGroup[],
  source: DataSourceValue | null,
): string | null {
  if (!source) return null;
  const value = dataChoiceValue(source);
  for (const group of groups) {
    const choice = group.choices.find((c) => c.value === value);
    if (choice) return choice.label;
  }
  return null;
}

// ------------------------------------------------------------ proposed customisations

/** One customisation in the latest proposal, with what it rests on and where it comes from. */
export interface CustomisationView {
  entryId: string;
  typeId: string;
  title: string;
  change: 'added' | 'changed' | 'removed';
  /** Null when nothing records it (it never is for an AI proposal). */
  basis: Basis | null;
  ai: AiInvolvement;
  sources: ResolvedSource[];
  /** The changed fields, for an entry the playbook already had. */
  fields: FieldChange[];
  /** The entry as proposed. */
  data: Record<string, unknown> | undefined;
  /** The entry before, for a changed one. */
  before: Record<string, unknown> | undefined;
}

export interface ProposalView {
  request: ChangeRequestDetails;
  customisations: CustomisationView[];
  /** The draft the proposal is in, which the person who asked for it may change. */
  draftId: string | null;
  /** Whether this person may decline single customisations (they own its draft). */
  canDecline: boolean;
  /** Entry titles at the proposal's version, for references. */
  titles: Map<string, string>;
}

/** The draft id in a change request's draft name, or null for a contribution. */
export function draftIdOfRequest(request: Pick<ChangeRequestDetails, 'kind' | 'sourceRef'>) {
  const match = /^draft\/([0-9a-f-]{36})$/i.exec(request.sourceRef);
  return request.kind === 'internal' && match ? match[1]! : null;
}

/**
 * The latest proposal of customisations: its change request, and each entry it changes with the
 * basis and sources recorded for it at the proposal's version, as this reader may open them.
 * Null when there is none or it can no longer be read.
 */
export async function proposalView(
  context: AdaptContext,
  last: LastProposal | undefined,
): Promise<ProposalView | null> {
  if (!last) return null;
  const db = appDatabase();
  const { actor, repository } = context;
  const input = { repositoryId: repository.id, number: last.number };
  let request: ChangeRequestDetails;
  let changes: Awaited<ReturnType<typeof getChangeRequestChanges>>;
  try {
    [request, changes] = await Promise.all([
      getChangeRequest(db, actor, input),
      getChangeRequestChanges(db, actor, input),
    ]);
  } catch (error) {
    if (isRefusal(error)) return null;
    throw error;
  }
  const [after, before] = await Promise.all([
    listEntries(db, actor, {
      repositoryId: repository.id,
      at: changes.comparison.to,
      withProvenance: true,
    }),
    listEntries(db, actor, { repositoryId: repository.id, at: changes.comparison.from }),
  ]);
  const afterById = new Map(after.entries.map((e) => [e.id, e]));
  const beforeById = new Map(before.entries.map((e) => [e.id, e]));
  const customisations = changes.comparison.changes.map((change): CustomisationView => {
    const entry = afterById.get(change.entryId);
    return {
      entryId: change.entryId,
      typeId: change.typeId,
      title: change.title || entry?.title || 'Untitled entry',
      change: change.change,
      basis: entry?.provenance?.basis ?? null,
      ai: entry?.provenance?.ai ?? 'none',
      sources: entry?.sources ?? [],
      fields: change.fields,
      data: entry?.data,
      before: beforeById.get(change.entryId)?.data,
    };
  });
  const draftId = draftIdOfRequest(request);
  const owner =
    request.createdBy.kind === 'user' ? request.createdBy.id : request.createdBy.onBehalfOf;
  return {
    request,
    customisations,
    draftId,
    canDecline:
      request.status === 'open' &&
      draftId !== null &&
      repository.status === 'active' &&
      owner === actor.id,
    titles: new Map(after.entries.map((e) => [e.id, e.title])),
  };
}

/** The label of a type, from a list of types. */
export function typeLabelIn(types: readonly EntryTypeDefinition[], typeId: string): string {
  return types.find((t) => t.id === typeId)?.label ?? 'Entry';
}
