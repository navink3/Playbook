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
  type EntryVersion,
  type History,
  type HistoryMode,
  type HistoryOptions,
  type HistoryStart,
  type Version,
} from './history/index.js';
