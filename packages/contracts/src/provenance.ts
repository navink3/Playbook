/**
 * C4 Provenance. Who did something, on whose behalf, what it is based on, and whether AI was involved.
 * Provenance for entry changes is written into the commit (C3), so it is versioned, immutable and
 * travels with forks. The `provenance` table indexes it for queries.
 */

export const CONTRACT_VERSION_PROVENANCE = '1.0.0';

export const ACTOR_KINDS = ['user', 'agent', 'system'] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

/**
 * user: a person. agent: an agent account (ours or a customer's) acting for a person.
 * system: the platform itself (scheduler, migrations); never used for a decision a person must make.
 */
export interface Actor {
  kind: ActorKind;
  id: string;
  /** The organisation the actor is acting in. */
  orgId: string;
  /** Required for agents: the person the agent acts for. Permissions never exceed that person's. */
  onBehalfOf?: string;
}

/**
 * What a statement rests on. Shown as a badge next to every fact.
 * verified-fact: confirmed company fact (company data, or a person in the company stated it).
 * industry-knowledge: from an industry pack or external source; true of many companies, not checked for this one.
 * assumption: believed but not confirmed. Shown with a prompt to confirm.
 * expert-knowledge: from the playbook's author.
 */
export const BASES = [
  'verified-fact',
  'industry-knowledge',
  'assumption',
  'expert-knowledge',
] as const;
export type Basis = (typeof BASES)[number];

/** Basis required by repository kind when an entry is created or changed. */
export const DEFAULT_BASIS: Record<'knowledge' | 'brain' | 'industry', Basis> = {
  knowledge: 'expert-knowledge',
  brain: 'assumption',
  industry: 'industry-knowledge',
};

export interface Excerpt {
  /** The quoted text. Kept to at most 2,000 characters. */
  text: string;
  /** Character offsets in the extracted text, or page for documents. */
  start?: number;
  end?: number;
  page?: number;
}

/** Where something came from. Every variant can be turned into a link on screen. */
export type SourceRef =
  | { kind: 'entry'; repositoryId: string; entryId: string; commitId: string; fieldPath?: string }
  | { kind: 'file'; fileId: string; excerpt?: Excerpt }
  | {
      kind: 'dataset';
      datasetId: string;
      version: number;
      column?: string;
      rows?: { from: number; to: number };
    }
  | { kind: 'connector'; connectionId: string; toolId: string; retrievedAt: string }
  /** Stated directly by a person in the product, e.g. typed into the Company Brain. */
  | { kind: 'person'; userId: string; statedAt: string }
  /** An answer given in guided capture. */
  | { kind: 'capture-answer'; sessionId: string; answerId: string; excerpt?: Excerpt }
  /** Outside material, e.g. a published report cited in an industry pack. */
  | { kind: 'external'; title: string; url?: string; publishedAt?: string; retrievedAt?: string }
  /** The result of an automation run. */
  | { kind: 'run'; runId: string; stepId?: string };

export const SOURCE_KINDS = [
  'entry',
  'file',
  'dataset',
  'connector',
  'person',
  'capture-answer',
  'external',
  'run',
] as const;

/** Sources that point at company material. Stripped from anything sent outside the company. */
export const COMPANY_SOURCE_KINDS: readonly SourceRef['kind'][] = [
  'file',
  'dataset',
  'connector',
  'person',
  'capture-answer',
  'run',
];

export const AI_INVOLVEMENT = ['none', 'ai-proposed', 'ai-proposed-edited'] as const;
/**
 * none: written by a person. ai-proposed: proposed by AI and accepted unchanged by a person.
 * ai-proposed-edited: proposed by AI, changed by a person before accepting.
 * AI output that no person accepted is never stored as content.
 */
export type AiInvolvement = (typeof AI_INVOLVEMENT)[number];

/** Provenance of one entry change, carried in the commit that made it. */
export interface EntryProvenance {
  entryId: string;
  basis: Basis;
  /** At least one source is required for brain entries and for anything AI proposed. */
  sources: SourceRef[];
  ai: AiInvolvement;
  aiCallId?: string;
  /** Who accepted an AI proposal, when ai is not none. */
  acceptedBy?: string;
}

/**
 * Authorship shown on screen, derived from history: the author of the commit that added the entry,
 * and everyone whose commits changed it since.
 */
export interface Authorship {
  entryId: string;
  createdBy: Actor;
  createdAt: string;
  contributors: { actor: Actor; lastChangedAt: string }[];
}

/** Rules every service writing content obeys. */
export const PROVENANCE_RULES = [
  'every-commit-attributed: every commit records an actor; agent commits also record onBehalfOf.',
  'every-change-has-provenance: every entry added or changed in a commit has one EntryProvenance in that commit.',
  'brain-needs-source: brain entries need at least one source and a basis other than expert-knowledge.',
  'ai-needs-source: entries with ai other than none need at least one source and an acceptedBy.',
  'no-source-no-statement: a cited answer drops any statement without a source.',
  'contributions-strip-company-sources: when knowledge is contributed to another organisation, sources of a COMPANY_SOURCE_KINDS kind are replaced by a single { kind: "external", title: "Contributed by <organisation name>" }.',
] as const;
