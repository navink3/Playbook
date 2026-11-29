/**
 * A proposal as its reviewer sees it: every item with its title and its sources resolved at read
 * time (excerpts are read when shown, through the reader's permissions, never stored).
 */
import type { Actor, EntryTypeDefinition } from '@playbook/contracts';
import type { Transaction } from '@playbook/db';
import { resolveSources } from '../provenance/index.js';
import { registryFor } from '../repositories/registry.js';
import type { SessionResource } from './load.js';
import {
  acceptedData,
  iso,
  type Proposal,
  type ProposalItem,
  type ProposalRow,
  type ProposalStatus,
} from './model.js';

/** The title of an item, from its type's title field. */
export function itemTitle(type: EntryTypeDefinition | undefined, item: ProposalItem): string {
  const data = acceptedData(item);
  const key = type?.titleField ?? 'name';
  const value = data[key] ?? data.name ?? data.title;
  return typeof value === 'string' ? value.trim() : '';
}

export async function proposalView(
  tx: Transaction,
  actor: Actor,
  resource: SessionResource,
  row: ProposalRow,
): Promise<Proposal> {
  const registry = await registryFor(tx);
  const items = [];
  for (const item of row.items)
    items.push({
      ...item,
      title: itemTitle(registry.getType({ id: item.typeId, version: item.typeVersion }), item),
      resolvedSources: await resolveSources(tx, actor, item.sources, {
        ownerOrgId: resource.orgId,
      }),
    });
  return {
    id: row.id,
    sessionId: row.sessionId,
    repositoryId: resource.row.repositoryId,
    status: row.status as ProposalStatus,
    manual: row.aiCallId === null,
    aiCallId: row.aiCallId,
    draftId: row.draftRef,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    items,
  };
}
