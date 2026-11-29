/**
 * What the Company Brain and data screens need on the server: who is asking, their Company
 * Brain, its facts with what each rests on, and the company data a fact can point to. Everything
 * goes through @playbook/core and @playbook/connectors services.
 */
import { cache } from 'react';
import {
  PlaybookError,
  type Actor,
  type Connection,
  type ConnectorDefinition,
} from '@playbook/contracts';
import { listConnections } from '@playbook/connectors';
import {
  appDatabase,
  getBrain,
  getDatasetVersion,
  listDatasets,
  listEntries,
  listFiles,
  type Brain,
  type DatasetColumn,
  type DatasetRecord,
  type EntryDetails,
  type FileRecord,
} from '@playbook/core';
import { connectionDefinition } from '../connections/server';
import { requireOrganisation, type OrganisationContext } from '../identity/server';
import { roleAllows } from '../repository/labels';

export interface BrainContext extends OrganisationContext {
  /** Null when there is no Company Brain yet and this person may not start one. */
  brain: Brain | null;
  /** Whether this person may change the Company Brain (brain.edit). */
  canEdit: boolean;
}

function isRefusal(error: unknown): boolean {
  return (
    error instanceof PlaybookError &&
    (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN' || error.code === 'AGENT_NOT_ALLOWED')
  );
}

/**
 * The signed-in person and their organisation's Company Brain, once per request. Reading it
 * starts it on first use for anyone who may.
 */
export const brainContext = cache(async (returnTo: string): Promise<BrainContext> => {
  const context = await requireOrganisation(returnTo);
  let brain: Brain | null = null;
  try {
    brain = await getBrain(appDatabase(), context.actor);
  } catch (error) {
    if (!isRefusal(error)) throw error;
  }
  return { ...context, brain, canEdit: roleAllows(context.organisation.role, 'brainEdit') };
});

/**
 * Every fact in the Company Brain's main version with its author, basis and sources (resolved for
 * this reader), in title order: one listEntries call, which reads the history once for all of them.
 */
export const brainFacts = cache(async (actor: Actor, brainId: string): Promise<EntryDetails[]> => {
  const listing = await listEntries(appDatabase(), actor, {
    repositoryId: brainId,
    withAuthorship: true,
    withProvenance: true,
  });
  return listing.entries
    .map((entry) => ({
      ...entry,
      versionId: listing.versionId,
      authorship: entry.authorship ?? null,
      provenance: entry.provenance ?? null,
      sources: entry.sources ?? [],
    }))
    .sort((a, b) => a.title.localeCompare(b.title, 'en-GB'));
});

/** The organisation's documents, newest first, up to the first 200. Empty when refused. */
export async function documentList(actor: Actor): Promise<FileRecord[]> {
  try {
    return (await listFiles(appDatabase(), actor, { limit: 200 })).items;
  } catch (error) {
    if (isRefusal(error)) return [];
    throw error;
  }
}

/** A dataset with the columns of its current version, for choosing one as a source. */
export interface DatasetChoice {
  dataset: DatasetRecord;
  version: number;
  columns: DatasetColumn[];
}

/** Every dataset of the organisation, a page at a time until the end. */
export async function allDatasets(actor: Actor): Promise<DatasetRecord[]> {
  const db = appDatabase();
  const out: DatasetRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await listDatasets(db, actor, { limit: 200, ...(cursor ? { cursor } : {}) });
    out.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

/** The datasets with a current (valid) version, which a fact can rest on. Empty when refused. */
export async function datasetChoices(actor: Actor): Promise<DatasetChoice[]> {
  try {
    const datasets = (await allDatasets(actor)).filter((d) => d.currentVersion !== null);
    const db = appDatabase();
    return await Promise.all(
      datasets.map(async (dataset) => {
        const version = await getDatasetVersion(db, actor, { datasetId: dataset.id });
        return { dataset, version: version.version, columns: version.columns };
      }),
    );
  } catch (error) {
    if (isRefusal(error)) return [];
    throw error;
  }
}

/** A connected app with its definition, for choosing one of its tools as a source. */
export interface ConnectionChoice {
  connection: Connection;
  definition: ConnectorDefinition | undefined;
}

/** The organisation's connected apps with the definitions they were made with. Empty when refused. */
export async function connectionChoices(actor: Actor): Promise<ConnectionChoice[]> {
  try {
    const connections = await listConnections(appDatabase(), actor, {});
    return await Promise.all(
      connections.map(async (connection) => ({
        connection,
        definition: await connectionDefinition(actor, connection),
      })),
    );
  } catch (error) {
    if (isRefusal(error)) return [];
    throw error;
  }
}
