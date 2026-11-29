/**
 * What the automation screens need on the server beyond a single service call: the automation
 * being looked at, and the choices the step editor offers (where an automation can live, the
 * organisation's datasets, Company Brain facts, playbook entries, connected apps and their
 * tools, and its people). Everything goes through @playbook/core and @playbook/connectors services.
 */
import { cache } from 'react';
import { PlaybookError, type Actor, type RiskClass } from '@playbook/contracts';
import { getConnectorDefinition, listConnections } from '@playbook/connectors';
import {
  appDatabase,
  getAutomation,
  listAutomations,
  listDatasets,
  listEntries,
  listMembers,
  listRepositories,
  type AutomationView,
} from '@playbook/core';
import { requireOrganisation, type OrganisationContext } from '../identity/server';
import { orNotFound, requireUuid } from '../repository/server';
import { automationHref } from './links';

export interface AutomationContext extends OrganisationContext {
  automation: AutomationView;
}

/**
 * The signed-in person and the automation, once per request. One the person cannot see (or
 * another organisation's) is the not-found screen.
 */
export const automationContext = cache(async (id: string): Promise<AutomationContext> => {
  const context = await requireOrganisation(automationHref(id));
  const automation = await orNotFound(
    getAutomation(appDatabase(), context.actor, { automationId: requireUuid(id) }),
  );
  return { ...context, automation };
});

/** A read that the person may not be allowed to make gives nothing rather than failing. */
async function optional<T>(read: Promise<T>, fallback: T): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (
      error instanceof PlaybookError &&
      (error.code === 'NOT_FOUND' ||
        error.code === 'FORBIDDEN' ||
        error.code === 'AGENT_NOT_ALLOWED')
    )
      return fallback;
    throw error;
  }
}

/** One choice in a drop-down list. */
export interface Choice {
  id: string;
  name: string;
}

export interface ToolChoice {
  id: string;
  name: string;
  description: string;
  risk: RiskClass;
  fields: { key: string; label: string; required: boolean }[];
}

export interface ConnectionChoice extends Choice {
  /** The tools automations may use in it. */
  tools: ToolChoice[];
}

/** Everything the step editor offers, as plain data for the client. */
export interface EditorChoices {
  /** Where a new automation can be kept: private repositories and the Company Brain. */
  homes: (Choice & { kind: 'knowledge' | 'brain' })[];
  /** Whether the organisation has a Company Brain yet (one is started when first used). */
  hasBrain: boolean;
  datasets: Choice[];
  brainEntries: Choice[];
  /** The entries of the automation's own repository (playbook entries and settings). */
  entries: (Choice & { typeId: string })[];
  connections: ConnectionChoice[];
  people: Choice[];
  /** Other automations, for "when another automation completes a run". */
  automations: Choice[];
}

async function connectionChoices(actor: Actor): Promise<ConnectionChoice[]> {
  const db = appDatabase();
  const connections = await optional(listConnections(db, actor, {}), []);
  const out: ConnectionChoice[] = [];
  for (const connection of connections) {
    if (connection.status !== 'connected') continue;
    const definition = await optional(
      getConnectorDefinition(db, actor, {
        connectorId: connection.connectorId,
        version: connection.connectorVersion,
      }),
      undefined,
    );
    const tools = (definition?.tools ?? [])
      .filter((tool) => connection.grantedToolIds.includes(tool.id))
      .map((tool) => ({
        id: tool.id,
        name: tool.name,
        description: tool.description,
        risk: tool.risk,
        fields: tool.input.fields.map((f) => ({
          key: f.key,
          label: f.label,
          required: f.required === true,
        })),
      }));
    out.push({ id: connection.id, name: connection.name, tools });
  }
  return out;
}

/** The choices the step editor offers, for a new automation or for one being edited. */
export async function editorChoices(
  actor: Actor,
  automation?: AutomationView,
): Promise<EditorChoices> {
  const db = appDatabase();
  const [repositories, datasets, members, connections, automations] = await Promise.all([
    optional(listRepositories(db, actor, {}), []),
    optional(listDatasets(db, actor, { limit: 200 }), { items: [] }),
    optional(listMembers(db, actor, { organizationId: actor.orgId }), []),
    connectionChoices(actor),
    optional(listAutomations(db, actor, {}), []),
  ]);
  const brain = repositories.find((r) => r.kind === 'brain');
  const homes = repositories
    .filter((r) => (r.kind === 'knowledge' && r.visibility === 'private') || r.kind === 'brain')
    .map((r) => ({ id: r.id, name: r.name, kind: r.kind as 'knowledge' | 'brain' }))
    .sort((a, b) =>
      a.kind === b.kind ? a.name.localeCompare(b.name, 'en-GB') : a.kind === 'brain' ? -1 : 1,
    );
  const entriesOf = async (repositoryId: string) =>
    (await optional(listEntries(db, actor, { repositoryId }), undefined))?.entries.filter(
      (e) => e.typeId !== 'hub.automation',
    ) ?? [];
  const [brainEntries, entries] = await Promise.all([
    brain ? entriesOf(brain.id) : [],
    automation ? entriesOf(automation.repositoryId) : [],
  ]);
  return {
    homes,
    hasBrain: !!brain,
    datasets: datasets.items.map((d) => ({ id: d.id, name: d.name })),
    brainEntries: brainEntries.map((e) => ({ id: e.id, name: e.title })),
    entries: entries.map((e) => ({ id: e.id, name: e.title, typeId: e.typeId })),
    connections,
    people: members.map((m) => ({ id: m.userId, name: m.name })),
    automations: automations
      .filter((a) => a.id !== automation?.id && a.state !== 'retired')
      .map((a) => ({ id: a.id, name: a.name })),
  };
}
