/**
 * C4 Provenance. Who did something, on whose behalf, what it is based on, and whether AI was involved.
 * Provenance for entry changes is written into the commit (C3), so it is versioned, immutable and
 * travels with forks. The `provenance` table indexes it for queries.
 */

export const CONTRACT_VERSION_PROVENANCE = '1.3.0';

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

/**
 * The basis an entry is given by repository kind when it is created or changed and none is
 * stated. In an industry pack it is also required: every pack entry is industry knowledge
 * (change request 013). In a Company Brain it is a default: any basis but expert-knowledge may be
 * given (brain-needs-source). In a knowledge repository it is a default, and any basis may be
 * given.
 */
export const DEFAULT_BASIS: Record<'knowledge' | 'brain' | 'industry', Basis> = {
  knowledge: 'expert-knowledge',
  brain: 'assumption',
  industry: 'industry-knowledge',
};

/**
 * Where inside a file or answer a source points. Positions only: the quoted text is never stored
 * in provenance, because provenance travels with versions to everyone who can read them.
 */
export interface SourceLocation {
  /** Character offsets in the extracted text. */
  start?: number;
  end?: number;
  page?: number;
}

/** Where something came from. Every variant can be turned into a link on screen. */
export type SourceRef =
  | { kind: 'entry'; repositoryId: string; entryId: string; commitId: string; fieldPath?: string }
  | { kind: 'file'; fileId: string; location?: SourceLocation }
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
  | { kind: 'capture-answer'; sessionId: string; answerId: string; location?: SourceLocation }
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

/**
 * Sources that point at an organisation's own material. Readers outside that organisation never
 * see what they point at: they see "the author's own material" (or, for a company, nothing).
 * Contributions replace them entirely.
 */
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

/**
 * A source as shown to a particular reader, resolved at read time through permission checks.
 * `excerpt` is read from the file or answer only if this reader may read it.
 */
export interface ResolvedSource {
  source: SourceRef;
  label: string;
  accessible: boolean;
  /** Up to 2,000 characters around the location, for accessible sources only. */
  excerpt?: string;
  /**
   * In-product link, for accessible sources only. An entry opens as cited
   * (`/repositories/<id>/entries/<entryId>?at=<commitId>`; a Company Brain entry at
   * `/company/entries/<entryId>?at=<commitId>`, change request 030). A person's statement has no page of its own: it opens the
   * history of the entry it is attached to (`/repositories/<id>/entries/<entryId>/history`) when
   * the reader resolves it for that entry, and otherwise has no link (change request 020).
   */
  href?: string;
}

/** Shown in place of a source the reader cannot open. */
export const INACCESSIBLE_SOURCE_LABEL = "The author's own material";

/** Rules every service writing content obeys. */
export const PROVENANCE_RULES = [
  'sources-are-pointers: provenance stores where a source is (ids and positions), never quoted text from it. Excerpts are read at display time, through permission checks.',
  'outsiders-see-labels: a reader outside the source owner organisation sees INACCESSIBLE_SOURCE_LABEL for COMPANY_SOURCE_KINDS sources, never their content or names.',
  'every-commit-attributed: every commit records an actor; agent commits also record onBehalfOf.',
  'every-change-has-provenance: every entry added or changed in a commit has one EntryProvenance in that commit.',
  'brain-needs-source: brain entries need at least one source and a basis other than expert-knowledge.',
  'ai-needs-source: entries with ai other than none need at least one source and an acceptedBy.',
  'no-source-no-statement: a cited answer drops any statement without a source.',
  'contributions-strip-company-sources: when knowledge is contributed to another organisation, sources of a COMPANY_SOURCE_KINDS kind are replaced by a single { kind: "external", title: "Contributed by <organisation name>" }.',
] as const;
