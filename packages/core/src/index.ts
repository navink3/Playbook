/** @hub/core: Core services: one folder per module under src/. Every read and write goes through here. */

// ------------------------------------------------------------ access (C7)
export {
  /** The matrix principal an actor acts as on a resource: role, reader, operator, or agent with its effective role. */
  principalFor,
  /** The stricter (lower) of two organisation roles. */
  stricterRole,
  /** Decides an action on a resource from the matrix, agent rules, composites and token scopes. */
  can,
  /** Like can(), but throws NOT_FOUND, FORBIDDEN, AGENT_NOT_ALLOWED or SELF_APPROVAL_NOT_ALLOWED. */
  authorize,
  /** The HubError a refused decision is reported as. */
  accessError,
  /** Whether the actor can see a repository, using the row-level security helper. */
  canSeeRepository,
  /** Whether the actor can see an organisation, using the row-level security helper. */
  canSeeOrganization,
  type AccessDecision,
  type AccessResource,
  type ActingPrincipal,
  type CanOptions,
  type DenialCode,
  type ResolvedPrincipal,
} from './access/index.js';

// ------------------------------------------------------------ audit
export {
  /** Appends one row to the audit log in the actor's organisation. */
  recordAudit,
  /** The results an audit row can record: allowed, denied, failed. */
  AUDIT_RESULTS,
  type AuditEntry,
  type AuditResult,
} from './audit/index.js';

// ------------------------------------------------------------ provenance (C4)
export {
  /** Enforces PROVENANCE_RULES on a write's records; throws VALIDATION_FAILED listing every issue. */
  checkProvenance,
  /** Every provenance problem as validation issues, without throwing. */
  provenanceIssues,
  /** Mirrors a stored commit's provenance into the provenance table. */
  recordCommitProvenance,
  /** One entry's provenance across the versions the actor can read, newest first. */
  readProvenance,
  /** Resolves sources for a reader; unreadable company sources become INACCESSIBLE_SOURCE_LABEL. */
  resolveSources,
  /** Up to 2,000 characters of text at a source location. */
  excerptAt,
  /** Longest excerpt resolveSources returns. */
  MAX_EXCERPT_LENGTH,
  type CheckProvenanceOptions,
  type ProvenanceRecord,
  type ProvenanceScope,
  type ResolveSourcesOptions,
} from './provenance/index.js';

// ------------------------------------------------------------ services
export {
  /** Declares a core service: validate, withActor, load, authorise, act, check provenance, audit. */
  defineService,
  /** A service input parser compiled from a JSON Schema. */
  inputSchema,
  type ContentChanges,
  type InputParser,
  type InputSchema,
  type Service,
  type ServiceContext,
  type ServiceDefinition,
  type ServiceOptions,
} from './service/index.js';

// ------------------------------------------------------------ files (WP-09)
export {
  /** Uploads a document (PDF, Word, plain text, Markdown), stores it and extracts its text. */
  uploadFile,
  /** A file's details; NOT_FOUND outside its organisation. */
  getFile,
  /** A file's details and its bytes, for download. */
  readFileContent,
  /** A document's extracted text, its text status and PDF page ranges. */
  getFileText,
  /** The text at a source location (start, end, page) in a document, up to 2,000 characters. */
  readFileExcerpt,
  /** Extracts a stored document's text again; the worker can call it for pending or failed files. */
  extractFileText,
  /** Checks an upload's size, extension and contents; returns its format and media type. */
  detectFile,
  /** Throws FILE_TOO_LARGE when an upload is over its limit. */
  checkFileSize,
  /** Decodes a text file (UTF-8 or Windows-1252), refusing executables and binary content. */
  decodeText,
  /** The display name of an upload: its last path segment, without control characters. */
  displayName,
  /** Extracts a document's text, with page ranges for PDFs. */
  extractDocumentText,
  /** Between PDF pages in extracted text. */
  PAGE_SEPARATOR,
  /** A local disk storage driver rooted at a folder; every path is checked to stay inside it. */
  createLocalFileStorage,
  /** Sets the storage file and dataset services use; null returns to STORAGE_LOCAL_ROOT. */
  configureFileStorage,
  /** The storage in use: the configured one, or local disk at STORAGE_LOCAL_ROOT. */
  fileStorage,
  /** A new storage key: a random id, never derived from a file name. */
  newStorageKey,
  /** Throws VALIDATION_FAILED unless a key has the storage key form. */
  assertStorageKey,
  /** Largest document upload: 25 MB. */
  MAX_DOCUMENT_BYTES,
  /** Largest spreadsheet upload: 10 MB. */
  MAX_SPREADSHEET_BYTES,
  /** Most data rows in a dataset version: 100,000. */
  MAX_DATASET_ROWS,
  /** Most columns in a dataset. */
  MAX_DATASET_COLUMNS,
  /** Most issues stored for one dataset version. */
  MAX_DATASET_ISSUES,
  /** Most bytes a Word or Excel file may unpack to. */
  MAX_UNPACKED_BYTES,
  /** Longest file name kept for display. */
  MAX_FILE_NAME_LENGTH,
  /** Longest value in a text column. */
  MAX_TEXT_CELL_LENGTH,
  /** Allowed document formats by extension, with their media types. */
  DOCUMENT_FORMATS,
  /** Allowed spreadsheet formats by extension, with their media types. */
  SPREADSHEET_FORMATS,
  /** Other extensions accepted for an allowed format. */
  EXTENSION_ALIASES,
  /** Text extraction statuses: pending, ready, failed, and none for spreadsheets. */
  FILE_TEXT_STATUSES,
  type DetectedFile,
  type DocumentFormat,
  type ExtractedText,
  type FileFormat,
  type FileRecord,
  type FileStorage,
  type FileText,
  type FileTextStatus,
  type PageRange,
  type SpreadsheetFormat,
  type UploadPurpose,
} from './files/index.js';

// ------------------------------------------------------------ datasets (WP-09)
export {
  /** Reads a spreadsheet without storing it: header, sample rows and suggested columns. */
  previewDataset,
  /** Uploads a spreadsheet as a new dataset; version 1 is validated against its columns. */
  createDataset,
  /** Uploads a new version of a dataset; earlier versions stay readable. */
  uploadDatasetVersion,
  /** A dataset's details. */
  getDataset,
  /** The organisation's datasets, by name, a page at a time. */
  listDatasets,
  /** Every version of a dataset, newest first, with its issue count. */
  listDatasetVersions,
  /** One dataset version with its status and issues; defaults to the current version. */
  getDatasetVersion,
  /** A page of a dataset version's rows. */
  listDatasetRows,
  /** Reads a CSV or the first sheet of an XLSX into a header and rows. */
  readSpreadsheet,
  /** Suggested columns from a header and sample rows. */
  suggestColumns,
  /** Problems with the columns an uploader set, against the spreadsheet's header. */
  columnIssues,
  /** A column key from a header label. */
  columnKeyFor,
  /** Validates rows against columns; every issue names its row and column. */
  validateRows,
  /** Reads one cell as its column's kind. */
  readCell,
  /** The units registry from the platform tables. */
  loadUnits,
  /** The column kinds C8 DatasetColumn allows. */
  DATASET_COLUMN_KINDS,
  /** JSON Schema for the columns an uploader sets. */
  DATASET_COLUMNS_SCHEMA,
  /** The pattern a column key must match. */
  COLUMN_KEY_PATTERN,
  /** Rows suggestColumns samples per column. */
  SUGGESTION_SAMPLE_ROWS,
  /** Dataset version statuses: valid, invalid. */
  DATASET_VERSION_STATUSES,
  type Cell,
  type DatasetColumn,
  type DatasetColumnKind,
  type DatasetPage,
  type DatasetPreview,
  type DatasetRecord,
  type DatasetRowRecord,
  type DatasetValue,
  type DatasetVersionRecord,
  type DatasetVersionStatus,
  type DatasetVersionSummary,
  type RowValidation,
  type Spreadsheet,
  type SpreadsheetRow,
} from './datasets/index.js';
// ------------------------------------------------------------ repositories (C3, WP-08)
export {
  /** Creates a knowledge repository, Company Brain or industry pack with its first version and main version. */
  createRepository,
  /** One repository with its review rule and latest release. */
  getRepository,
  /** The repositories the actor's organisation owns. */
  listRepositories,
  /** Updates a repository's description, licence, review rule and other settings. */
  updateRepository,
  /** Changes who can see a repository, within PRIVATE_CLASS_RULES, REPOSITORY_KIND_RULES and FORK_RULES. */
  setVisibility,
  /** Shares a repository with an organisation or group. */
  addShare,
  /** Stops sharing a repository with an organisation or group. */
  removeShare,
  /** The organisations and groups a repository is shared with. */
  listShares,
  /** Starts a draft owned by the person (or the person an agent acts for). */
  createDraft,
  /** The drafts of a repository. */
  listDrafts,
  /** A draft with its unsaved changes and every entry as it stands in it. */
  getDraft,
  /** Discards a draft and its unsaved changes. */
  deleteDraft,
  /** Adds or changes an entry in a draft, after checking it against its type and the repository. */
  putDraftEntry,
  /** Removes an entry in a draft. */
  removeDraftEntry,
  /** Throws away the unsaved change to one entry in a draft. */
  discardDraftChange,
  /** Saves a draft's unsaved changes as a version of the draft. */
  saveVersion,
  /** What applying a draft to the main version would change, and any overlaps. */
  previewPublishDraft,
  /** Applies a saved draft to the main version; REVIEW_REQUIRED when the repository requires review. */
  publishDraft,
  /** Publishes a numbered, immutable release and everything VISIBILITY_RULES publish-on-release requires. */
  createRelease,
  /** The releases of a repository, newest first. */
  listReleases,
  /** One release with its authorship and provenance snapshot. */
  getRelease,
  /** Always refuses with RELEASE_IMMUTABLE: releases never change. */
  updateRelease,
  /** Marks a version published and builds its release snapshot, inside a transaction. */
  publishVersion,
  /** Every entry of a repository at a version (main, a version id, a release number or a draft). */
  listEntries,
  /** One entry at a version, with its authorship and provenance. */
  getEntry,
  /** The versions of a repository, newest first; outside the organisation, its releases. */
  listVersions,
  /** One version exactly as saved, with a plain-language summary of what changed. */
  getVersion,
  /** The versions that added, changed or removed one entry. */
  getEntryHistory,
  /** Compares two versions in plain language; outside the organisation, releases only. */
  compareRepositoryVersions,
  /** Everyone who contributed to a repository, derived from history. */
  listContributors,
  /** Loads a version's full history and trees once, for authorship and provenance. */
  loadHistoryIndex,
  /** C4 Authorship of every entry at the newest version of a history index. */
  authorshipOf,
  /** The provenance behind every entry's current content at the newest version of a history index. */
  entryProvenanceOf,
  /** The contributors of a history index: authors of versions that added or changed entries. */
  contributorsOf,
  /** Checks entries against their types and the repository's rules before they are stored. */
  checkEntries,
  /** Whether an entry's type is company-private (unknown types count as company-private). */
  isCompanyPrivateEntry,
  /** Loads a repository as the actor, as an access resource; null when unseen. */
  loadRepository,
  /** Loads a draft as the actor, as an access resource owned by its person; null when unseen. */
  loadDraft,
  /** Resolves a version selector (main, version id, release number, draft:<id>) for the actor. */
  resolveVersion,
  /** A C3 Repository, with review rule and latest release, from its row. */
  toRepository,
  type CheckOptions,
  type Contributor,
  type CreateDraftInput,
  type CreateReleaseInput,
  type CreateRepositoryInput,
  type DraftDetails,
  type DraftEntryInput,
  type DraftPreview,
  type DraftResource,
  type DraftWithEntries,
  type EntriesAtVersion,
  type EntryDetails,
  type EntryHistoryItem,
  type EntryView,
  type GetEntryInput,
  type HistoryIndex,
  type ListEntriesInput,
  type ListRepositoriesInput,
  type ListVersionsInput,
  type PendingChange,
  type ProvenanceInput,
  type PublishDraftInput,
  type PublishedDraft,
  type PublishedVersion,
  type PutDraftEntryInput,
  type PutDraftEntryOutput,
  type ReleaseInput,
  type ReleaseSummary,
  type RepositoryDetails,
  type RepositoryResource,
  type ResolvedVersion,
  type SavedVersion,
  type SaveVersionInput,
  type Share,
  type ShareInput,
  type UpdateReleaseInput,
  type UpdateRepositoryInput,
  type VersionDetails,
  type VersionState,
  type VersionSummary,
} from './repositories/index.js';
