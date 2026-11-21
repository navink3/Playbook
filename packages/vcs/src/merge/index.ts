export {
  commitMerge,
  MERGE_COMMIT_KINDS,
  type CommitMergeInput,
  type CommitMergeOutput,
  type MergeCommitKind,
} from './commit-merge.js';
export { findMergeBase, lowestCommonAncestors, type MergeBase } from './merge-base.js';
export {
  agreedState,
  isEntryConflict,
  mergeTrees,
  type MergeTreesInput,
  type TreeMergeResult,
} from './merge-trees.js';
export { applyResolutions, unresolvedConflicts, type ResolvedMerge } from './resolutions.js';
