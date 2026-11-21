/**
 * The Company Brain (C2 brain types, C3 REPOSITORY_KIND_RULES brain): the organisation's one
 * private repository of kind brain. What the brain services return, and the named constants the
 * missing-information list is built from.
 */
import type { RepositoryDetails } from '../repositories/index.js';

/** The name a Company Brain is created with (C10 TERMS brain). */
export const BRAIN_NAME = 'Company Brain';

/**
 * Brain types the product expects at least one entry of. The missing-information list names
 * each one that has no entry yet, in this order.
 */
export const BRAIN_EXPECTED_TYPES = [
  'hub.company.profile',
  'hub.company.objective',
  'hub.company.constraint',
  'hub.company.org-unit',
  'hub.company.role',
  'hub.company.process',
  'hub.company.policy',
  'hub.company.offering',
  'hub.company.customer-segment',
  'hub.company.supplier',
  'hub.company.system',
  'hub.company.metric',
] as const;

/** The type of the one company profile entry. */
export const BRAIN_PROFILE_TYPE = 'hub.company.profile';

/** The type whose entries are the typed relationships between brain entries. */
export const BRAIN_RELATIONSHIP_TYPE = 'hub.company.relationship';

/** Why something is on the missing-information list. */
export const MISSING_ITEM_KINDS = ['no-entries', 'required-field', 'assumption'] as const;
export type MissingItemKind = (typeof MISSING_ITEM_KINDS)[number];

/** One piece of information the Company Brain is still missing (C9 MissingItem). */
export interface MissingItem {
  /** Stable while the item stays missing: type:<typeId>, field:<entryId>:<fieldKey> or confirm:<entryId>. */
  key: string;
  label: string;
  reason: string;
  kind: MissingItemKind;
  typeId: string;
  /** The entry concerned (required-field and assumption). */
  entryId?: string;
  /** The field left empty (required-field). */
  field?: string;
  /** Playbooks whose data requirements need this; none are worked out here yet. */
  neededBy?: { repositoryId: string; entryId: string }[];
}

export interface MissingItemPage {
  items: MissingItem[];
  /** Pass as cursor for the next page. Absent on the last page. */
  nextCursor?: string;
}

/** A typed relationship between two brain entries (C9 Relationship). */
export interface Relationship {
  /** The relationship entry's id. */
  id: string;
  from: string;
  to: string;
  /** The hub.company.relationship relationKind, such as uses or reports-to. */
  kind: string;
  /** The relationship's own name. */
  name: string;
  fromTitle?: string;
  toTitle?: string;
}

export interface RelationshipPage {
  items: Relationship[];
  nextCursor?: string;
}

/** The Company Brain as getBrain returns it (C9 Brain). */
export interface Brain {
  repository: RepositoryDetails;
  /** True when the company profile exists and none of its required fields is empty. */
  profileComplete: boolean;
  /** Entries in the main version, by type id. */
  entryCounts: Record<string, number>;
  /** The main version read. */
  versionId: string;
}
