/**
 * @hub/vcs: Versioning engine: objects, commits, refs, history (WP-03); compare, merge, describe (WP-05).
 * Every function that touches the database takes a Transaction from withActor and never opens its own.
 */

// ------------------------------------------------------------ hashing (pure, no database)
export {
  /** RFC 8785 canonical JSON of a value. */
  canonicalize,
  /** Thrown by canonicalize for a value that is not JSON. */
  CanonicalJsonError,
  /** SHA-256 identity of a commit body (C3 hub-commit-v1). */
  hashCommit,
  /** SHA-256 identity of an entry object (C3 hub-entry-v1). */
  hashEntry,
  /** SHA-256 identity of a value in any C3 hash domain. */
  hashObject,
  /** SHA-256 identity of a tree object (C3 hub-tree-v1). */
  hashTree,
  /** The exact text that is hashed: domain tag, newline, canonical JSON. */
  identityPreimage,
  /** Whether a value is a well-formed identity (C3 HASH_PATTERN). */
  isHash,
  type HashDomain,
} from './hashing/index.js';

// ------------------------------------------------------------ objects
export {
  /** Put and get the entry and tree objects of one repository. */
  createObjectStore,
  /** A repository's id, owning organisation and kind, read as the actor; NOT_FOUND if unseen. */
  openRepository,
  type ObjectKind,
  type ObjectStore,
  type ObjectStoreOptions,
  type RepositoryScope,
} from './objects/index.js';

// ------------------------------------------------------------ commits
export {
  /** Entry ids added or changed in a tree relative to its parent tree. */
  changedEntryIds,
  /** Copy a release commit, its tree and its knowledge entries into another repository. */
  copyRelease,
  /** Write a commit from a stored tree, parents, author, message, kind and provenance. */
  createCommit,
  /** Read one commit; NOT_FOUND when the repository does not hold it. */
  readCommit,
  type CreateCommitInput,
} from './commits/index.js';

// ------------------------------------------------------------ refs
export {
  /** Create a main, draft or contribution ref; CONFLICT_STALE if it already exists. */
  createRef,
  /** Delete a draft or contribution ref, with its unsaved changes. */
  deleteRef,
  /** Whether a name matches C3 REF_NAME_PATTERN. */
  isRefName,
  /** List a repository's refs, optionally of one kind. */
  listRefs,
  /** Compare-and-swap move (C3 MoveRef); CONFLICT_STALE if another writer moved it first. */
  moveRef,
  /** Read one ref; NOT_FOUND when it does not exist. */
  readRef,
  /** The kind of a ref from its name; VALIDATION_FAILED outside REF_NAME_PATTERN. */
  refKindOf,
  type CreateRefInput,
  type DeleteRef,
} from './refs/index.js';

// ------------------------------------------------------------ drafts
export {
  /** List a draft's unsaved changes. */
  listDraftChanges,
  /** Put one unsaved change (an entry, or its removal) into a draft. */
  putDraftChange,
  /** Discard the unsaved change to one entry. */
  removeDraftChange,
  /** Turn a draft's unsaved changes into a commit on the draft. */
  saveDraft,
  type PutDraftChangeInput,
  type SaveDraftInput,
} from './drafts/index.js';

// ------------------------------------------------------------ history
export {
  /** The newest provenance record behind each entry's content as of a commit. */
  currentProvenance,
  /** Commits that added, changed or removed one entry, newest first. */
  entryHistory,
  /** History of a ref or commit, first-parent or full; stops at parents not held. */
  listHistory,
  /** One entry at a commit. */
  readEntryAt,
  /** The tree of a commit. */
  readTreeAt,
  /** A whole version exactly as saved: commit, tree and every entry. */
  readVersion,
  /** Whether two provenance records attest the same: basis, sources and AI involvement. */
  sameAttestation,
  type EntryVersion,
  type History,
  type HistoryMode,
  type HistoryOptions,
  type HistoryStart,
  type Version,
} from './history/index.js';

// ------------------------------------------------------------ compare and merge (WP-05)
export {
  /** The change between two versions of one entry, field by field; null when the same. */
  compareEntries,
  /** Top-level field changes between two versions of one entry. */
  compareFields,
  /** Pure compare of two trees: every entry added, removed or changed, per top-level field. */
  compareTrees,
  /** Compare two versions of a repository, with a plain-language summary (C3 Comparison). */
  compareVersions,
  /** The title used when no registry is at hand: the entry's name or title text. */
  defaultTitleOf,
  /** A lookup of entry objects by identity, built from versions (tree and entries). */
  entryObjectsOf,
  /** Splits text into words, spaces and punctuation. */
  tokenizeWords,
  /** Word-level differences between two texts, as unchanged, removed and added runs. */
  wordDiff,
  type CompareOptions,
  type CompareVersionsOptions,
  type EntryObjects,
  type TitleOf,
  type WordChange,
} from './diff/index.js';
export {
  /** Plain-language sentences for entry changes, using type labels, titles and field labels. */
  describeChanges,
  /** An entry's title, from its type's title field. */
  entryTitle,
} from './describe/index.js';
export {
  /** The state a merge agrees on, with every conflict left absent: a virtual merge base. */
  agreedState,
  /** Apply one resolution per conflict and validate every resulting entry; nothing on failure. */
  applyResolutions,
  /** Store a resolved merge, commit it with both parents and provenance, and move the ref. */
  commitMerge,
  /** Lowest common ancestor of two versions; several are merged into a virtual base. */
  findMergeBase,
  /** Whether a conflict is about a whole entry (delete-modify, type-version, add-add). */
  isEntryConflict,
  /** Lowest common ancestors of two sets of commits in a parent graph. */
  lowestCommonAncestors,
  /** Commit kinds a two-parent commit may have. */
  MERGE_COMMIT_KINDS,
  /** Pure three-way merge of trees, per top-level field; every overlap is a conflict. */
  mergeTrees,
  /** The conflicts that the given resolutions leave unresolved. */
  unresolvedConflicts,
  type CommitMergeInput,
  type CommitMergeOutput,
  type MergeBase,
  type MergeCommitKind,
  type MergeTreesInput,
  type ResolvedMerge,
  type TreeMergeResult,
} from './merge/index.js';
