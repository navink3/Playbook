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
// The audit log read is its own file, outside audit/index.ts, which every service imports.
export {
  /** An organisation's own audit rows, newest first, filtered and paged (audit.view: owners and admins). */
  queryAuditLog,
  /** Audit rows per page when none is asked for. */
  AUDIT_PAGE_SIZE,
  type AuditEventPage,
  type QueryAuditLogInput,
} from './audit/query.js';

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

// ------------------------------------------------------------ AI gateway (change request 022 C)
export {
  /** The model tiers an AI call can ask for: routine, standard, complex. */
  AI_MODEL_TIERS,
  /** The AI gateway core services call: the registered one, or the not-connected one. */
  aiGateway,
  /** Registers the AI gateway (from @hub/ai createAiGateway) once at start-up; undefined removes it. */
  setAiGateway,
  /** The gateway used until one is registered: every call is AI_NOT_CONNECTED. */
  notConnectedAiGateway,
  /** A HubError thrown by another loaded copy of @hub/contracts, rebuilt as this copy's. */
  asHubError,
  type AiCitedSource,
  type AiGateway,
  type AiModelTier,
  type AiSourceKind,
  type AiSourceReader,
  type AiSourceReaderMap,
  type AiStructuredRequest,
  type AiStructuredResult,
} from './ai-gateway/index.js';

// ------------------------------------------------------------ files (WP-09)
export {
  /** Uploads a document (PDF, Word, plain text, Markdown), stores it and extracts its text. */
  uploadFile,
  /** A file's details; NOT_FOUND outside its organisation. */
  getFile,
  /** The organisation's documents, newest first, a page at a time (change request 020). */
  listFiles,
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
  /** An S3-compatible storage driver (AWS S3, MinIO and others) that never overwrites a key. */
  createS3FileStorage,
  /** The S3 driver's settings from STORAGE_S3_*, or an error naming the first one missing. */
  s3OptionsFromEnvironment,
  /** Sets the storage file and dataset services use; null returns to STORAGE_DRIVER's. */
  configureFileStorage,
  /** The storage in use: the configured one, or STORAGE_DRIVER's (local disk or S3). */
  fileStorage,
  /** STORAGE_LOCAL_ROOT as an absolute path; a relative one is taken from the Hub's own folder. */
  resolveStorageRoot,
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
  type FilePage,
  type FileRecord,
  type FileStorage,
  type S3StorageOptions,
  type FileText,
  type FileTextStatus,
  type ListFilesInput,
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
  /** The type registry as stored now, cached by a fingerprint of its rows. */
  registryFor,
  /** A repository's web address: the one given (refused if taken), or one made from its name. */
  chooseSlug,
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
  type ListedEntry,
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
// ------------------------------------------------------------ identity and organisations (WP-07)
export {
  /** Wrong passwords for one email from one address before sign-in slows down (5 in 15 minutes). */
  SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS,
  /** Wrong passwords for one email from all addresses before strangers' sign-ins slow down (10 in 15 minutes). */
  SIGN_IN_FAILURES_PER_EMAIL,
  /** Wrong passwords allowed from one network address, across every email (30 in 15 minutes). */
  SIGN_IN_FAILURES_PER_ADDRESS,
  /** The growing wait after the free wrong passwords: 30 seconds, doubling, at most 15 minutes. */
  SIGN_IN_SLOW_DOWN,
  /** How long an address that signed in to an account is remembered for it. */
  KNOWN_ADDRESS_LIFETIME_MS,
  /** Password reset emails allowed to one address (3 an hour). */
  RESET_EMAILS_PER_EMAIL,
  /** Sign-ups refused for an existing account allowed from one network address (10 an hour). */
  SIGN_UP_REFUSALS_PER_ADDRESS,
  /** "You already have an account" emails allowed to one address (3 an hour). */
  ACCOUNT_EXISTS_EMAILS_PER_EMAIL,
  /** Links to confirm an email address allowed to one address (3 an hour). */
  CONFIRMATION_EMAILS_PER_EMAIL,
  /** New accounts one visitor's address may create in an hour while confirming, by default (10). */
  DEFAULT_SIGN_UPS_PER_HOUR,
  /** SIGN_UPS_PER_HOUR read as a number, or an error naming the setting. */
  signUpsPerHour,
  /** Whole seconds a sign-in for this email from this address must wait, or 0. */
  signInWait,
  /** Forgets every sign-in, sign-up and reset count. For tests only. */
  resetAttemptLimits,
  /** The visitor's network address from a request's headers, by TRUSTED_PROXY_HOPS, or null. */
  clientAddress,
  /** At server start: every request carries its connection's own address (CONNECTION_ADDRESS_HEADER). */
  readConnectionAddresses,
  /** Whether readConnectionAddresses() has run in this process. */
  connectionAddressesRead,
  /** The header readConnectionAddresses() sets to a request's connection address. */
  CONNECTION_ADDRESS_HEADER,
  /** How many proxies in front of the Hub add to X-Forwarded-For (TRUSTED_PROXY_HOPS). */
  trustedProxyHops,
  /** Overrides TRUSTED_PROXY_HOPS, or goes back to it with undefined. For tests only. */
  setTrustedProxyHops,
  /** The key limits count an address under: the address, or the one shared unknown address. */
  addressKey,
  /** The shared key for requests whose network address is not known. */
  UNKNOWN_ADDRESS,
  /** What is unsafe in the settings of a server about to start (an https address with no trusted proxy), in plain words. */
  startupProblems,
  /** Refuses to start a server whose settings are unsafe: throws, listing every problem. */
  checkStartupSettings,
  /** Whether this server can serve: the database answers within a few seconds. Never throws. */
  databaseReady,
  /** Who may create an account: "open" (the default) or "invited" (SIGN_UP). */
  signUpMode,
  SIGN_UP_MODES,
  /** Whether an address may create an account under SIGN_UP: always when open; when invited, only with an invitation waiting or listed in SIGN_UP_ALLOWED. */
  mayCreateAccount,
  /** Whether SIGN_UP_ALLOWED lists an address, or its domain as "@domain". */
  isListedForSignUp,
  /** What a person sees when sign-up is by invitation and their address has none. */
  SIGN_UP_BY_INVITATION,
  type SignUpMode,
  /** The header core sets with the visitor's address for Better Auth. */
  CLIENT_ADDRESS_HEADER,
  /** The Better Auth instance (tests and server-side calls). */
  getAuth,
  /** Answers a request to /api/auth: reading and ending a session only. */
  handleAuthRequest,
  /** The /api/auth paths answered over the web; every other one is switched off. */
  WEB_AUTH_PATHS,
  /** Better Auth, its sign-in connection and settings (created on first use from the environment). */
  identity,
  /** Points sign-in at another database and settings (tests). */
  configureIdentity,
  /** Closes the sign-in connection (tests). */
  closeIdentity,
  /** Sign-in settings from DATABASE_AUTH_URL, APP_URL and AUTH_SECRET. */
  identityOptionsFromEnvironment,
  /** How long an invitation to join an organisation lasts, in seconds. */
  INVITATION_LIFETIME_SECONDS,
  /** How long a password reset link lasts, in seconds. */
  PASSWORD_RESET_LIFETIME_SECONDS,
  /** Prefix of the session cookie, which the web proxy checks for. */
  SESSION_COOKIE_PREFIX,
  /** The shared hub_app database handle that screens and routes pass to services. */
  appDatabase,
  /** The C4 Actor for a request: the signed-in person in their active organisation, verified, or null. */
  getActor,
  /** The person signed in on a request, from their session, or null. */
  getSignedInPerson,
  /** The actor for a signed-in person in their active organisation, if they are a member. */
  actorFor,
  /** Whether a person is a member of an organisation, checked under row-level security. */
  isMemberOf,
  /** Creates an account; with EMAIL_VERIFICATION required, emails a link to confirm it first. */
  signUp,
  /** Confirms an email address from its link and signs the person in. */
  confirmEmail,
  /** What signing in with an address not yet confirmed says: a new link has been sent. */
  EMAIL_NOT_CONFIRMED,
  /** What confirming says when the password is not the one the account was created with. */
  WRONG_SIGN_UP_PASSWORD,
  /** Whether new accounts must confirm their email address before they can sign in. */
  emailVerificationRequired,
  /** EMAIL_VERIFICATION read as a mode ("required" or "off"). */
  emailVerificationMode,
  /** The answer for a sign-up whose email already has an account. */
  SIGN_UP_REFUSED,
  /** Signs a person in with email and password, in their first organisation. */
  signIn,
  /** Signs the person on a request out. */
  signOut,
  /** Emails a password reset link if the account exists, saying nothing either way. */
  requestPasswordReset,
  /** Sets a new password from a reset link's token. */
  resetPassword,
  /** Creates an organisation; the person becomes its owner. */
  createOrganization,
  /** An organisation's profile (org.view). */
  getOrganization,
  /** Updates an organisation's name, logo, industry or publisher biography (org.update). */
  updateOrganization,
  /** The organisations a person belongs to, with their role in each. */
  listMyOrganizations,
  /** Makes another of the person's organisations the one their session works in. */
  switchOrganization,
  /** Loads an organisation the actor can see, as an access resource. */
  loadOrganisation,
  /** Suggests an organisation address from its name. */
  suggestSlug,
  /** Everyone in an organisation, with email and role (member.view). */
  listMembers,
  /** Changes a member's role, keeping owner-protection (member.change-role). */
  changeMemberRole,
  /** Removes a member, keeping owner-protection (member.remove). */
  removeMember,
  /** The person leaves the organisation they act in; never the last owner. */
  leaveOrganization,
  /** Invitations waiting for an answer (member.view). */
  listInvitations,
  /** Invites someone by email with a role and sends the email (member.invite). */
  inviteMember,
  /** An invitation as the person it was sent to sees it. */
  getInvitationForPerson,
  /** Accepts an invitation: the person joins with the invited role. */
  acceptInvitation,
  /** Declines an invitation. */
  declineInvitation,
  /** The link an invitation email points to. */
  invitationUrl,
  /** Portfolios an organisation owns or was invited to (group.view). */
  listGroups,
  /** Creates a portfolio or network (group.create). */
  createGroup,
  /** One portfolio as the acting organisation sees it (group.view). */
  getGroup,
  /** Invites an organisation to a portfolio by its address, through withCrossOrg (group.manage). */
  inviteGroupMember,
  /** Removes an organisation from a portfolio, or leaves one (group.manage or group.respond). */
  removeGroupMember,
  /** Accepts or declines a portfolio invitation inside the invited organisation (group.respond). */
  respondToGroupInvitation,
  /** An organisation's platform status, with defaults when no row is stored. */
  platformStatusOf,
  /** An organisation's usage limits, with platform defaults for anything not set. */
  limitsOf,
  /** Platform status of an organisation with no stored row. */
  DEFAULT_PLATFORM_STATUS,
  /** Usage limits of an organisation with no stored row. */
  defaultLimits,
  /** Screen words for the five roles. */
  ROLE_LABELS,
  /** A role label with its article, such as "an Editor". */
  roleWithArticle,
  type ChangeRoleInput,
  type CreateGroupInput,
  type CreateOrganisationInput,
  type Group,
  type GroupForOrganisation,
  type GroupMemberStatus,
  type GroupMemberSummary,
  type GroupResource,
  type HeaderSource,
  type HubAuth,
  type Identity,
  type IdentityOptions,
  type ConfirmEmailResult,
  type SignUpResult,
  type LandingOptions,
  type EmailVerificationMode,
  type Invitation,
  type InvitationForPerson,
  type InviteGroupMemberInput,
  type InviteMemberInput,
  type Member,
  type MemberResource,
  type MyOrganisation,
  type Organisation,
  type OrganisationLimits,
  type OrganisationResource,
  type PersonRef,
  type PlatformStatus,
  type PublisherStatus,
  type SignedInPerson,
  type UpdateOrganisationInput,
} from './identity/index.js';

// ------------------------------------------------------------ email (WP-07)
export {
  /** Sends one email with plain-text and HTML bodies over SMTP (Mailpit locally). */
  sendEmail,
  /** Builds matching plain-text and HTML bodies: heading, paragraphs and a button. */
  composeEmail,
  /** Escapes text for an HTML email body. */
  escapeHtml,
  /** The SMTP settings in use, from SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_SECURE and EMAIL_FROM. */
  emailSettings,
  /** Overrides the SMTP settings. */
  configureEmail,
  /** How the Hub connects to the mail server: signed in, and encrypted unless it is on this machine. */
  smtpTransportOptions,
  /** Whether a mail server name is this machine (localhost), where encryption is not required. */
  isLocalMailHost,
  /** How long sending one email may take at each stage, so a silent mail server fails within seconds. */
  EMAIL_TIME_LIMITS,
  type EmailMessage,
  type EmailSettings,
  type SmtpOptions,
} from './email/index.js';

// ------------------------------------------------------------ industry intelligence (WP-17)
export {
  /** Industry statuses: active (can be chosen) and deprecated (still readable). */
  INDUSTRY_STATUSES,
  /** The industry list from the industries table, by code, a page at a time. */
  listIndustries,
  /** Every industry as stored now, inside a transaction. */
  readIndustries,
  /** One industry by code, inside a transaction, or null. */
  readIndustry,
  /** An industry's code, then its parent sector's (and further ancestors), nearest first. */
  industryLineage,
  /** Adds or changes an industry as data; operators only (operator.manage-industries). */
  upsertIndustry,
  /** The industry an organisation chose; null when none, or when the actor cannot see the organisation. */
  industryOf,
  /** The basis every pack entry is surfaced with: industry-knowledge. */
  INDUSTRY_KNOWLEDGE_BASIS,
  /** The active industry packs, owned by operators, tagged with any of the given codes. */
  industryPacksFor,
  /** A pack's latest release as industry knowledge, each entry sourced to the pack entry. */
  packKnowledge,
  /** Industry knowledge relevant to an organisation, inside a transaction (for other core services). */
  industryKnowledgeFor,
  /** Industry knowledge relevant to the company, a page at a time (brain.view). */
  listIndustryKnowledge,
  type Industry,
  type IndustryKnowledge,
  type IndustryKnowledgeOptions,
  type IndustryKnowledgePage,
  type IndustryKnowledgeResult,
  type IndustryOrganisationResource,
  type IndustryPackEntry,
  type IndustryPage,
  type IndustryResource,
  type IndustryStatus,
  type ListIndustriesInput,
  type ListIndustryKnowledgeInput,
  type PackEntrySource,
  type UpsertIndustryInput,
} from './industry/index.js';
// ------------------------------------------------------------ Company Brain (WP-16)
export {
  /** The organisation's Company Brain, created on first use (always private, only one). */
  ensureBrain,
  /** The Company Brain with profile completeness and entry counts; started on first use. */
  getBrain,
  /** What the Company Brain is still missing: expected types, empty required fields, assumptions. */
  listMissingInformation,
  /** The typed relationships between Company Brain entries, optionally for one entry. */
  listRelationships,
  /** Checks a Company Brain fact (type, data, links, basis and source) without saving it. */
  checkBrainEntry,
  /** Adds or changes a Company Brain fact in a draft, after checkBrainEntry. */
  putBrainEntry,
  /** Confirms a Company Brain fact with new provenance only (an assumption now verified), with no edit. */
  confirmBrainEntry,
  /** Every problem with what a company-private entry links to: datasets, connected apps, brain entries, sources. */
  brainLinkIssues,
  /** The entries of the organisation's Company Brain at its main version; empty when it has none. */
  orgBrainEntries,
  /** Loads the actor's own Company Brain as an access resource; null when it has none. */
  loadBrain,
  /** The missing-information items for a set of brain entries and their provenance, ranked. */
  missingInformation,
  /** The relationships among a set of brain entries, ranked. */
  relationshipsOf,
  /** The required fields an entry leaves empty, by the latest version of its type. */
  emptyRequiredFields,
  /** Whether a value counts as empty for a required field (C1). */
  isEmptyValue,
  /** Whether the company profile exists with every required field filled in. */
  isProfileComplete,
  /** Brain types the product expects at least one entry of. */
  BRAIN_EXPECTED_TYPES,
  /** The name a Company Brain is created with. */
  BRAIN_NAME,
  /** The company profile entry type. */
  BRAIN_PROFILE_TYPE,
  /** The relationship entry type. */
  BRAIN_RELATIONSHIP_TYPE,
  /** The title of a draft putBrainEntry starts. */
  BRAIN_DRAFT_TITLE,
  /** Why an item is on the missing-information list. */
  MISSING_ITEM_KINDS,
  /** Text fields holding a connection id, by entry type. */
  CONNECTION_ID_FIELDS,
  type Brain,
  type BrainEntryInput,
  type CheckedBrainEntry,
  type ConfirmBrainEntryInput,
  type GetBrainInput,
  type LinkCheckOptions,
  type ListMissingInformationInput,
  type ListRelationshipsInput,
  type MissingItem,
  type MissingItemKind,
  type MissingItemPage,
  type PutBrainEntryOutput,
  type Relationship,
  type RelationshipPage,
} from './brain/index.js';
// ------------------------------------------------------------ forks and updates from source (C3, WP-14)
export {
  /** Forks a release into the actor's organisation: copies the release only, records source, licence and adoption. */
  forkRepository,
  /** Where a fork came from, the release it is on, and whether a newer source release is offered. */
  getForkSource,
  /** For a source's owner: which organisations forked it and which release each is on, never fork content. */
  listAdoptions,
  /** What taking a source release would change in a fork, and which changes overlap the company's own. */
  previewUpdate,
  /** Applies an update with a decision per incoming change and a resolution per overlap, as one two-parent version. */
  applyUpdate,
  /** Every update offered to or applied to a fork, newest first, with the decisions recorded. */
  listForkUpdates,
  /** The incoming changes from base to source release, each marked where it overlaps the fork's changes. */
  analyseIncoming,
  /** Builds a fork's updated state from decisions and resolutions; refuses open overlaps and invalid entries. */
  buildUpdate,
  /** Checks there is exactly one accept or decline for every incoming change. */
  checkDecisions,
  /** The source's tree with every declined change put back as it was in the base. */
  withoutDeclined,
  /** Loads a fork of the actor's own organisation as an access resource; null otherwise. */
  loadFork,
  type Adoption,
  type AppliedUpdate,
  type ApplyUpdateInput,
  type ForkRepositoryInput,
  type ForkResource,
  type ForkSourceDetails,
  type ForkUpdate,
  type ForkUpdatePreview,
  type IncomingAnalysis,
  type IncomingChange,
  type PreviewedChange,
  type LicenceAcceptance,
  type PreviewUpdateInput,
  type UpdateResult,
  type UpdateSides,
} from './forks/index.js';
// ------------------------------------------------------------ change requests and review (C3, WP-15)
export {
  /** Proposes a saved draft for review: a change request from the draft to the main version. */
  createChangeRequest,
  /** The change requests of a repository, newest first; outsiders see only their own contributions. */
  listChangeRequests,
  /** One change request with its approvals, required approvals and whether it is up to date. */
  getChangeRequest,
  /** What a change request changes, in plain language, and its overlaps with the main version. */
  getChangeRequestChanges,
  /** Edits a change request's title or description. */
  updateChangeRequest,
  /** Closes a change request without accepting it. */
  closeChangeRequest,
  /** Accepts an approved change request into the main version; refused without approvals or with overlaps. */
  acceptChangeRequest,
  /** Approves a change request, asks for changes or leaves a review comment, on its latest version. */
  createReview,
  /** Every review of a change request, marked current when it counts. */
  listReviews,
  /** Comments on a change request or on one change in it. */
  createComment,
  /** Every comment on a change request, oldest first. */
  listComments,
  /** Marks a comment on a change request as dealt with. */
  resolveComment,
  /** Shows exactly what a knowledge-only contribution to the source would send, and what blocks it. */
  previewContribution,
  /** Sends a knowledge-only contribution into the source repository as a change request. */
  createContribution,
  /** The contributions a fork has sent to its source. */
  listContributions,
  /** Builds a contribution from a fork in a transaction, without writing anything. */
  buildContribution,
  /** Loads a change request as the actor, as an access resource naming its authors; null when unseen. */
  loadChangeRequest,
  type AcceptChangeRequestInput,
  type AcceptedChangeRequest,
  type AcceptedVersion,
  type ApprovalState,
  type BuildInput,
  type BuiltContribution,
  type ChangeRequestChanges,
  type ChangeRequestDetails,
  type ChangeRequestInput,
  type ChangeRequestPage,
  type ChangeRequestResource,
  type ContributionBlock,
  type ContributionEntry,
  type ContributionInput,
  type ContributionPreview,
  type ContributionRemoval,
  type CreateChangeRequestInput,
  type CreateCommentInput,
  type CreateContributionInput,
  type CreateReviewInput,
  type ListChangeRequestsInput,
  type ListContributionsInput,
  type ResolveCommentInput,
  type ReviewView,
  type UpdateChangeRequestInput,
} from './change-requests/index.js';
// ------------------------------------------------------------ entry types and units as stored (C1, CR 008)
export {
  /** The latest version of every active entry type, optionally only those allowed in a kind of repository. */
  listEntryTypes,
  /** One entry type at a version (default: the latest), as stored; NOT_FOUND when unknown. */
  getEntryType,
  /** The units registry as stored: every dimension and its units. */
  listUnits,
  type GetEntryTypeInput,
  type ListEntryTypesInput,
  type ListUnitsInput,
} from './types/index.js';

// ------------------------------------------------------------ notifications (C9 events, WP-20)
export {
  /** Delivers one C9 event now (inbox and email), for code outside defineService; never throws. */
  notify,
  /** Delivers committed events; registered with defineService, so services only call emit. */
  deliverEvents,
  /** Who an event reaches, by organisation, before their settings apply. */
  planDeliveries,
  /** Registers (or clears) the handler defineService hands committed events to. */
  setEventDelivery,
  /** The person's inbox in the organisation they act in, newest first. */
  listNotifications,
  /** How many unread notifications the person has in this organisation. */
  countUnreadNotifications,
  /** Marks one of the person's notifications as read. */
  markNotificationRead,
  /** Marks all the person's notifications in this organisation as read. */
  markAllNotificationsRead,
  /** The person's notification settings: every event they can receive, by channel. */
  getNotificationPreferences,
  /** Changes some of the person's notification settings. */
  updateNotificationPreferences,
  /** Watches a repository the person can see. */
  watchRepository,
  /** Stops watching a repository. */
  unwatchRepository,
  /** Whether the person watches a repository. */
  getWatchStatus,
  /** Whether an event reaches a person on a channel when they have not chosen. */
  defaultEnabled,
  /** The events a person can receive, in settings order. */
  NOTIFIABLE_EVENTS,
  /** Screen words for each event, for notification settings. */
  EVENT_LABELS as NOTIFICATION_EVENT_LABELS,
  /** The payload fields that may reach people outside the event's organisation. */
  OUTSIDE_FIELDS,
  /** The inbox line of an event, from its C9 title and payload. */
  renderTitle,
  /** The screen a notification opens, as a path. */
  linkFor,
  type Delivery,
  type EmittedEvent,
  type EventDelivery,
  type ListNotificationsInput,
  type Notification,
  type NotificationChannel,
  type NotificationPage,
  type NotificationPreference,
  type NotificationPreferences,
  type WatchStatus,
} from './notifications/index.js';
// ------------------------------------------------------------ access tokens and AI agents (C7, WP-21)
export {
  /** Creates an access token for the person, or for an AI agent working for them; the secret is shown once. */
  createToken,
  /** The organisation's unrevoked access tokens: the person's own, or everyone's for owners and admins. */
  listTokens,
  /** Revokes an access token at once: one's own, or anyone's for owners and admins. */
  revokeToken,
  /** Creates an AI agent account with a role ceiling of editor or viewer (agent.manage). */
  createAgent,
  /** The organisation's AI agents, including those turned off. */
  listAgents,
  /** Turns an AI agent off and revokes all its tokens (agent.manage). */
  disableAgent,
  /** The role ceilings an AI agent can be created with: editor and viewer. */
  AGENT_ROLE_CEILINGS,
  /** The longest name a token or AI agent may have. */
  MAX_ACCESS_NAME_LENGTH,
  /** Resolves a bearer token into its actor and scopes; refused tokens are audited in their organisation. */
  resolveAccessToken,
  /** Writes every waiting count of unknown tokens to the platform audit log now (tests, shutdown). */
  flushUnknownTokenRecords,
  /** How often a token's last use is written, at most. */
  LAST_USED_PRECISION_MS,
  /** Unknown tokens from one address are counted for this long, then recorded as one row. */
  UNKNOWN_TOKEN_RECORD_WINDOW_MS,
  /** Why a token can be refused: malformed, unknown, revoked, expired, not-a-member, agent-disabled. */
  TOKEN_REFUSALS,
  /** The system actor id that records refused tokens. */
  TOKEN_RESOLVER_ACTOR_ID,
  /** Throws unless a token holds a scope, for calls that are not a C7 action; the refusal is audited. */
  requireTokenScope,
  /** SHA-256 of a token secret, as stored. */
  hashTokenSecret,
  /** Whether a string has the form of a token secret. */
  looksLikeTokenSecret,
  /** A new random token secret. */
  newTokenSecret,
  /** The recognisable first characters of a token secret. */
  tokenPrefixOf,
  /** Characters of a secret kept as its prefix. */
  TOKEN_PREFIX_LENGTH,
  /** What every token secret starts with. */
  TOKEN_SECRET_PREFIX,
  /** Counts one API request by an access token (600 a minute). */
  takeTokenRequest,
  /** Counts one API request by a signed-in person (600 a minute). */
  takePersonRequest,
  /** Whether token sign-ins from a network address must wait after too many failures. */
  tokenSignInsBlocked,
  /** Counts one failed token sign-in from a network address. */
  recordFailedTokenSignIn,
  /** Forgets every API request count. For tests only. */
  resetApiRateLimits,
  /** API requests allowed per signed-in person. */
  API_REQUESTS_PER_PERSON,
  /** API requests allowed per access token. */
  API_REQUESTS_PER_TOKEN,
  /** Failed token sign-ins allowed per network address. */
  FAILED_TOKEN_SIGN_INS_PER_ADDRESS,
  type AccessToken,
  type AgentAccount,
  type CreateAgentInput,
  type CreatedToken,
  type CreateTokenInput,
  type RateDecision,
  type RateRule,
  type TokenCaller,
  type TokenRefusal,
  type TokenResolution,
} from './tokens/index.js';

// ------------------------------------------------------------ discovery and the library (WP-19)
export {
  /** Searches released playbooks the actor may see, by text and the five library filters (C9 searchLibrary). */
  searchLibrary,
  /** The choices for each library filter, with counts of the repositories the actor can see. */
  listLibraryFilters,
  /** An author's page: the organisation and its released playbooks the actor can see (C9 getCreator). */
  getCreator,
  /** Builds, replaces or removes a repository's library document inside the owner's transaction. */
  indexRepository,
  /** The repository kinds the library lists. */
  LIBRARY_KINDS,
  /** The parts of a repository a text query can match, as reported on each result. */
  MATCHED_PARTS,
  /** The PostgreSQL text search configuration of the library. */
  SEARCH_CONFIGURATION,
  type Creator,
  type LibraryFilterOption,
  type LibraryFilters,
  type LibraryResult,
  type LibraryResultPage,
  type MatchedPart,
  type SearchLibraryInput,
} from './discovery/index.js';

// ------------------------------------------------------------ export, import and outside AI tools (WP-23)
export {
  /** Exports a version as a folder of Markdown files with structured headers (C9 exportRepository). */
  exportRepository,
  /** An export as one ZIP file holding its folder. */
  exportArchive,
  /** Imports an exported folder into a new draft, every file checked by file and field (C9 importRepository). */
  importRepository,
  /** Whether an outside AI tool may work with a repository or Company Brain: the publisher's switch. */
  checkOutsideToolAccess,
  /** The files of an uploaded ZIP archive or Markdown file, within the import limits. */
  readUpload,
  /** Files under one folder as a ZIP archive. */
  zipFolder,
  /** Reads one entry file: its header and marked Markdown fields, with every problem by field. */
  parseEntryFile,
  /** Writes one entry as a Markdown file with its structured header. */
  writeEntryFile,
  /** Where an import's issues for a file sit: /files/<path>. */
  filePointer,
  /** The largest upload an import reads, and the most files and bytes it unpacks. */
  IMPORT_LIMITS,
  /** The format named in an export's hub.yaml. */
  EXPORT_FORMAT,
  /** The format named in each entry file's header. */
  ENTRY_FORMAT,
  /** The name of an export's description file. */
  MANIFEST_FILE,
  /** The name of an export's note for people. */
  README_FILE,
  /** The folder holding an export's entry files. */
  ENTRIES_FOLDER,
  type EntryHeader,
  type ExportManifest,
  type ExportRepositoryInput,
  type ExportedFile,
  type ImportRepositoryInput,
  type ImportedRepository,
  type OutsideToolAccessInput,
  type ParsedEntryFile,
  type RepositoryExport,
  type UploadedText,
} from './exchange/index.js';

// ------------------------------------------------------------ AI-assisted authoring (WP-24)
export {
  /** The guided capture interview: one question per part of a playbook, with the entry types it leads to. */
  CAPTURE_QUESTIONS,
  /** The interview question with a key. */
  captureQuestion,
  /** The entry types a question can become in a kind of repository, from the stored types. */
  questionTypes,
  /** Statuses of a capture interview. */
  CAPTURE_SESSION_STATUSES,
  /** Statuses of a proposal: open, drafted, superseded. */
  PROPOSAL_STATUSES,
  /** Decisions on a proposed entry: pending, accepted, edited, rejected. */
  PROPOSAL_DECISIONS,
  /** Shown on a proposed entry that cites nothing in the material. */
  UNCITED_LABEL,
  /** Shortest quote that counts as a citation. */
  MIN_QUOTE_LENGTH,
  /** Where a quote appears in a text, ignoring case, spacing and curly quotes; null when absent. */
  locateQuote,
  /** Splits a document's text into pieces no longer than an excerpt. */
  splitText,
  /** Longest answer to one question. */
  MAX_ANSWER_LENGTH,
  /** Most documents one interview can hold. */
  MAX_MATERIALS,
  /** Starts a guided capture interview for a playbook (C9 createCaptureSession). */
  createCaptureSession,
  /** The capture interviews of a playbook; none for readers outside its organisation. */
  listCaptureSessions,
  /** An interview's questions, answers and documents (C9 getCaptureSession). */
  getCaptureSession,
  /** Records an answer to an interview question, kept as given (C9 answerCaptureQuestion). */
  answerCaptureQuestion,
  /** Adds an uploaded document to an interview's material (C9 addCaptureMaterial). */
  addCaptureMaterial,
  /** What extraction calls are logged as in the AI call log. */
  EXTRACTION_PURPOSE,
  /** Most sources one extraction may use. */
  MAX_EXTRACTION_SOURCES,
  /** Most entries one extraction may propose. */
  MAX_PROPOSED_ITEMS,
  /** Organises an interview's material into proposed entries, each citing it, through the AI gateway (C9 extractProposals). */
  extractProposals,
  /** The citations of a proposed entry whose quotes are found in the sources they name, as pointers. */
  checkCitations,
  /** The output format extraction asks the model for. */
  extractionOutputSchema,
  /** The fields of an entry type the model fills, and their format. */
  proposedDataSchema,
  /** Whether an AI provider is connected, so extraction can be offered. */
  isAuthoringAiConnected,
  /** Reads a guided-capture answer in full for a prompt, inside its organisation only. */
  readCaptureAnswerSource,
  /** The source readers authoring's AI calls pass: guided-capture answers in full. */
  AUTHORING_SOURCE_READERS,
  /** The proposals of an interview, newest first. */
  listProposals,
  /** Proposed entries with their sources resolved and excerpts read for the reader (C9 getProposal). */
  getProposal,
  /** Accepts, edits or rejects a proposed entry; accepting checks it against its type (C9 decideProposalItem). */
  decideProposalItem,
  /** Accepts every pending entry that cites the material; suggestions stay out. */
  acceptCitedItems,
  /** Adds an entry written by hand beside the answers: the path that works without AI. */
  writeProposalItem,
  /** Puts a proposal's accepted entries into the interview's draft (C9 createDraftFromProposal). */
  createDraftFromProposal,
  /** The provenance an accepted entry goes into the draft with. */
  provenanceForItem,
  /** The title of drafts made from captured expertise. */
  CAPTURE_DRAFT_TITLE,
  type AnswerCaptureQuestionInput,
  type CaptureAnswer,
  type CaptureQuestion,
  type CaptureQuestionDefinition,
  type CaptureSession,
  type CaptureSessionSummary,
  type DecideProposalItemInput,
  type ExtractProposalsOptions,
  type Proposal,
  type ProposalDecision,
  type ProposalItem,
  type ProposalStatus,
  type ProposalSummary,
  type ProposedItem,
  type TextPiece,
  type WriteProposalItemInput,
} from './authoring/index.js';

// ------------------------------------------------------------ adaptation (WP-25)
export {
  /** C2 types adaptation reads and writes: data requirements, parameters, conditions, recipes, data links, settings, condition checks. */
  ADAPTATION_TYPES,
  /** What AI proposals may cover (C9 ProposalRequest scope) and the entry types of each. */
  PROPOSAL_SCOPES,
  /** What proposal calls are logged as in the AI call log. */
  ADAPTATION_PURPOSE,
  /** Statuses of an adaptation: in progress, or complete when nothing is missing. */
  ADAPTATION_STATUSES,
  /** A fork's requirements, links, gaps, parameters, warnings and automation opportunities (C9 getAdaptation). */
  getAdaptation,
  /** Works out a fork's adaptation inside a transaction another core service holds. */
  buildAdaptation,
  /** Requirements, gaps, parameters, warnings and opportunities of a version's entries (pure). */
  analyseAdaptation,
  /** The counts kept in the adaptations row. */
  summaryOf,
  /** The weakest of some bases: what a conclusion drawn from all of them rests on. */
  weakestBasis,
  /** Links a data requirement to company data as a company-private data link in the fork (C9 linkRequirement). */
  linkRequirement,
  /** Removes a requirement's data links from the fork (C9 unlinkRequirement). */
  unlinkRequirement,
  /** Records a fork's adaptation status and counts in the adaptations table. */
  recordAdaptation,
  /** The title of drafts started to apply a person's data links to the main version. */
  DATA_LINKS_DRAFT_TITLE,
  /** Asks AI for customisations of a fork, proposed as a change request with basis and sources (C9 proposeCustomisations). */
  proposeCustomisations,
  /** The output format proposal calls ask the model for. */
  proposalOutputSchema,
  /** The title of the draft and change request AI proposals go into. */
  CUSTOMISATIONS_TITLE,
  /** Most customisations one proposal call may give. */
  MAX_CUSTOMISATIONS,
  /** Most sources one proposal call may use. */
  MAX_PROPOSAL_SOURCES,
  /** The answers a company's condition check gives: yes, no, not sure (change request 026 D). */
  CHECK_ANSWERS,
  /** Chooses the company's value for a playbook parameter as a setting in the fork (C9 setParameterValue). */
  setParameterValue,
  /** Removes the company's setting for a parameter from the fork (C9 clearParameterValue). */
  clearParameterValue,
  /** Declines one AI-proposed customisation, taking it out of its change request (C9 declineCustomisation). */
  declineCustomisation,
  /** The draft a change request on a fork was opened from, or null. */
  proposalDraftId,
  /** The settings of a parameter in a version of a fork, by entry id. */
  settingsOf,
  /** The value field a parameter's setting uses, by the parameter's kind of value. */
  valueFieldOf,
  /** The title of drafts started to apply a person's settings to the main version. */
  SETTINGS_DRAFT_TITLE,
  /** The setting value field for each kind of parameter value. */
  SETTING_VALUE_FIELDS,
  type Adaptation,
  type AdaptationGap,
  type AdaptationParameter,
  type AdaptationRequirement,
  type AdaptationStatus,
  type AdaptationSummary,
  type Analysis,
  type AnalysisInput,
  type ApplicabilityWarning,
  type AutomationOpportunity,
  type CheckAnswer,
  type ClearParameterValueInput,
  type DeclineCustomisationInput,
  type DeclineCustomisationOutput,
  type GetAdaptationInput,
  type SetParameterValueInput,
  type SetParameterValueOutput,
  type SettingValue,
  type SettingValueField,
  type IndustryFit,
  type LastProposal,
  type LinkCheck,
  type LinkRequirementInput,
  type LinkRequirementOutput,
  type ProposalScope,
  type ProposeCustomisationsInput,
  type ProposeCustomisationsOutput,
  type ProposedCustomisation,
  type RequirementStatus,
  type UnlinkRequirementInput,
  type WarningKind,
} from './adaptation/index.js';

// ------------------------------------------------------------ cited answers (WP-28)
export {
  /** Asks a question of a repository or the Company Brain; every statement cites its entries (C9 askQuestion). */
  askQuestion,
  /** An answer the person asked earlier, with its sources resolved for them now. */
  getAnswer,
  /** Every problem with an answer: a statement with no source, or a source not retrieved for it. */
  answerIssues,
  /** Refuses an answer holding an unsourced statement, listing every problem (VALIDATION_FAILED). */
  assertCitedAnswer,
  /** The statements of a model's answer that cite retrieved entries; the rest are dropped. */
  citedStatements,
  /** A stable key for an entry at a version. */
  entrySourceKey,
  /** Where a cited entry opens: the entry screen at the version cited. */
  entryAtVersionHref,
  /** The entries that match a question, best first (pure). */
  matchEntries,
  /** The words of a text as retrieval compares them. */
  termsOf,
  /** Trims common English endings, as retrieval does. */
  stem,
  /** Every piece of text in an entry's data, without ids. */
  textsOf,
  /** The output format answer calls ask the model for. */
  ANSWER_OUTPUT_SCHEMA,
  /** What answer calls are logged as in the AI call log. */
  ANSWER_PURPOSE,
  /** What a question can be asked of: a repository or the Company Brain. */
  ANSWER_SCOPE_KINDS,
  /** Longest question. */
  MAX_QUESTION_LENGTH,
  /** Most entries retrieved for one question. */
  MAX_RETRIEVED_ENTRIES,
  /** Most statements one answer holds. */
  MAX_STATEMENTS,
  /** What a person is told when nothing they may read answers the question. */
  NOT_ENOUGH_INFORMATION,
  type AnswerScope,
  type AnswerScopeKind,
  type AnswerSourceLink,
  type AnswerStatement,
  type AnswerStatementView,
  type AnswerView,
  type AskQuestionInput,
  type CitedAnswer,
  type EntrySource,
  type GetAnswerInput,
  type Match,
  type ModelAnswer,
  type Retrievable,
  type RetrievedEntry,
} from './answers/index.js';
// ------------------------------------------------------------ reports and what runs send (WP-30)
export {
  /** Saves a report for a live run, with the sources the step gave and every source the run recorded. */
  saveReport,
  /** One report, with sections marked where AI wrote them and its sources resolved for the reader. */
  getReport,
  /** The organisation's reports, newest first, a page at a time; optionally one run's. */
  listReports,
  /** Every source a run's steps have recorded so far, each once. */
  listRunSources,
  /** Sends an in-app message from a live run to members holding roles and to named people (C9 automation.message). */
  sendRunMessage,
  /** Emails members (by role or by person) and outside addresses from a live run, one email each. */
  sendRunEmail,
  /** Whether a value carries the AI-generated mark anywhere inside it. */
  containsAiGenerated,
  /** A stable key for a source, so the same source is listed once. */
  sourceKey,
  /** The sources, each once, in the order first seen. */
  uniqueSources,
  /** The key an AI task's output carries to show AI wrote it. */
  AI_GENERATED_KEY,
  /** The form an outside email address must have. */
  EMAIL_ADDRESS_PATTERN,
  /** Longest email body a run sends. */
  MAX_EMAIL_BODY_LENGTH,
  /** Most people and addresses one email step sends to. */
  MAX_EMAIL_RECIPIENTS,
  /** Longest email subject a run sends. */
  MAX_EMAIL_SUBJECT_LENGTH,
  /** Longest in-app message a run sends. */
  MAX_MESSAGE_LENGTH,
  /** Largest report, as JSON. */
  MAX_REPORT_BYTES,
  /** Most sections in one report. */
  MAX_REPORT_SECTIONS,
  /** Most sources a report lists. */
  MAX_REPORT_SOURCES,
  /** Longest report title or section heading. */
  MAX_REPORT_TITLE_LENGTH,
  type ListReportsInput,
  type Report,
  type ReportDetails,
  type ReportPage,
  type ReportSection,
  type ReportSummary,
  type RunResource,
  type SaveReportInput,
  type SendRunEmailInput,
  type SendRunMessageInput,
} from './reports/index.js';
// ------------------------------------------------------------ automation runs (C5 run record, WP-29)
export {
  /** Starts a run: live (the approved version of an active automation) or test (the spec given); queued for the worker. */
  startRun,
  /** One run with every step, input, output and decision (C9 getRun). */
  getRun,
  /** An automation's runs, newest first, paged (C9 listRuns). */
  listRuns,
  /** Cancels a run that has not ended; the runner stops before its next step (C9 cancelRun). */
  cancelRun,
  /** Approvals waiting for the person in their organisation, oldest first (C9 listPendingApprovals). */
  listPendingApprovals,
  /** Approves or rejects a waiting approval step, by one of its approvers; the run carries on (C9 decideApproval). */
  decideApproval,
  /** Makes the job queue's schedule for an automation match its state and approved trigger. */
  syncAutomationSchedule,
  /** Turns on the organisation's pause switch: no live run starts, runs under way stop before their next step (C9). */
  pauseOrganisationAutomations,
  /** Turns off the organisation's pause switch, leaving every automation as it was (C9). */
  resumeOrganisationAutomations,
  /** The organisation's pause switch, for its own members. */
  getOrganisationAutomationsPause,
  /** The organisation's pause switch as a transaction sees it. */
  organisationPauseOf,
  /** Runner: opens a run, checking it may go on, and returns it with its spec and step records. */
  openRun,
  /** Runner: checks the run may take its next step (ending it if not) and records the step as running. */
  startStep,
  /** Runner: records a step's result, the steps it skipped, a retry, and an AI call's cost. */
  recordStep,
  /** Runner: pauses a run at an approval step and tells the approvers. */
  requestApproval,
  /** Runner: whether a waiting approval was decided; one past its time is marked expired. */
  checkApproval,
  /** Runner: ends a run as succeeded, failed or cancelled, emitting the C9 run events. */
  finishRun,
  /** Runner: who a job's run acts as, its mode and status, read as the platform. */
  runJobContext,
  /** Runner: stops a run whose person may no longer run it, pausing an unattended run's automation. */
  stopRunForLostActor,
  /** Runner: ends a run the worker could not carry on, on the job queue's last try, and tells the people told of failed runs. */
  stopRunAfterWorkerFailures,
  /** What a run record says when the worker gave up on the run after trying many times. */
  RUN_ABANDONED_MESSAGE,
  /** Starts the live run of an automation's schedule for one period, at most once per period. */
  startScheduledRun,
  /** Starts the runs of every active automation an event triggers, following chains up to their limit. */
  startTriggeredRuns,
  /** Wraps an event delivery so committed trigger events are queued for the worker. */
  withAutomationTriggers,
  /** Why a run may not take its next step (not approved and active, paused, cancelled), or null. */
  continuationProblem,
  /** Whether an organisation's automations are paused (its pause switch, or its runs a day set to 0). */
  organisationPaused,
  /** Runs an organisation may start a day. */
  runsPerDayLimit,
  /** LIMIT_REACHED when the organisation has started its runs for the day. */
  checkDailyLimit,
  /** The C7 action a run of a mode is taken under. */
  runAction,
  /** The C7 action that cancels a run of a mode. */
  cancelAction,
  /** The platform's actor for the runner's bookkeeping in an organisation. */
  runnerIn,
  /** The hash of a spec, as stored in RunRecord.specHash and automations.approved_spec_hash. */
  specHash,
  /** JSON with keys sorted at every level, which specHash hashes. */
  canonicalJson,
  /** Whether a value has the outline of a C5 spec. */
  isSpecShaped,
  /** An automation's approved spec, or AUTOMATION_NOT_APPROVED. */
  readApprovedSpec,
  /** The spec in an automation's entry at a version. */
  readSpecAt,
  /** Every step of a spec, for-each steps followed by the steps inside them. */
  allSteps,
  /** One step of a spec by id, at any level. */
  findStep,
  /** Run statuses that have ended. */
  FINISHED_RUN_STATUSES,
  /** Step statuses after which a step does not run again. */
  SETTLED_STEP_STATUSES,
  /** The longest an approval waits, in hours (30 days). */
  MAX_APPROVAL_HOURS,
  /** The message on a run stopped because its person may no longer run it. */
  LOST_ACTOR_MESSAGE,
  /** The job queue's schema. */
  JOB_SCHEMA,
  /** The job queues the runner uses. */
  JOB_QUEUES,
  /** The job queue (pg-boss) for a database, started on first use. */
  jobQueue,
  /** Stops the job queue of a database, or of all. */
  stopJobQueue,
  /** Sends a job, inside a transaction when one is given. */
  sendJob,
  /** Wakes a run now (at most one wake-up waits per run). */
  wakeRun,
  /** Wakes a run at a time. */
  wakeRunAt,
  /** Works every automation queue with the given handlers (a worker). */
  workJobs,
  /** Registers or replaces an automation's schedule in the job queue. */
  setSchedule,
  /** Removes an automation's schedule from the job queue. */
  removeSchedule,
  /** The schedule registered for an automation, if any. */
  scheduleOf,
  type ApprovalState as RunApprovalState,
  type ApprovalView,
  type AutomationResource,
  type DecideApprovalInput,
  type EventJob,
  type FinishRunInput,
  type JobHandlers,
  type JobTry,
  type JobQueueOptions,
  type ListApprovalsInput,
  type ListRunsInput,
  type OpenedRun,
  type OrganisationPause,
  type Page as RunPage,
  type RecordStepInput,
  type RequestApprovalInput,
  type RunForExecution,
  type RunJob,
  type RunJobContext,
  type RunStop,
  type RunView,
  type ScheduleJob,
  type StartRunInput,
  type StartStepInput,
  type StartedStep,
  type StepKey,
  type StepRecordFields,
  type TimerJob,
  type WorkOptions as JobWorkOptions,
} from './runs/index.js';

// ------------------------------------------------------------ automation life cycle (C5, WP-31)
export {
  /** The entry type that holds an automation (hub.automation). */
  AUTOMATION_TYPE_ID,
  /** States an automation leaves for draft when it needs approval again. */
  NEEDS_APPROVAL_AGAIN_FROM,
  /** Creates a draft automation: the workflow checked, then saved as a new hub.automation entry. */
  createAutomation,
  /** One automation with its workflow as it stands. */
  getAutomation,
  /** The organisation's automations, newest first, optionally in one state. */
  listAutomations,
  /** Every version of an automation's workflow, newest first, with the workflow each held. */
  listAutomationVersions,
  /** Checks the workflow as it stands against the C5 safety rules and the connections now. */
  validateAutomation,
  /** A plain-language explanation of each step of the workflow as it stands. */
  explainAutomation,
  /** Edits the workflow as a new version; any change sends the automation back to draft. */
  updateAutomationSpec,
  /** Changes an automation's name or description; its workflow, test run and approval stand. */
  updateAutomation,
  /** Starts a test run of the workflow as it stands, every side effect simulated. */
  testRunAutomation,
  /** Approves the tested version: never its author, never an AI agent. */
  approveAutomation,
  /** Switches on an approved or paused automation. */
  activateAutomation,
  /** Pauses an active automation. */
  pauseAutomation,
  /** Retires an automation for good. */
  retireAutomation,
  /** Sends back to draft the automations that changed entries make need approval again. */
  returnAutomationsToDraft,
  /** Sends back to draft (connection-changed) the automations using a connection or tools that went. */
  returnAutomationsUsingConnection,
  /** The connector tools a spec uses, in its steps and bindings. */
  connectorToolsOf,
  /** For each entry, the automations a change to it affects (its own, or based on it). */
  automationsAffectedBy,
  /** Loads an automation as an access resource, optionally with everyone who authored it. */
  loadAutomation,
  type AffectedAutomation,
  type AffectedInput as AutomationsAffectedInput,
  type ConnectionChangeInput,
  type AutomationExplanation,
  type AutomationValidation,
  type AutomationVersion,
  type AutomationView,
  type CreateAutomationInput,
  type LifecycleResource as AutomationLifecycleResource,
  type ListAutomationsInput,
  type ReturnToDraftInput,
  type ReturnedToDraft,
  type RunSummary as AutomationRunSummary,
  type TestRunAutomationInput,
  type UpdateAutomationInput,
  type UpdateAutomationSpecInput,
} from './automations/index.js';
// ------------------------------------------------------------ automation progress (change request 042)
export {
  /** How one automation is doing over 7, 30 or 90 days: activity, results and its goal. */
  getAutomationProgress,
  /** How each of the organisation's automations is doing, in summary. */
  listAutomationProgress,
  /** Sets the goal for one number an automation works out; its workflow and approval stand. */
  setAutomationGoal,
  /** Removes an automation's goal. */
  clearAutomationGoal,
  /** How far a goal has come from its starting value to its target, 0 to 1. */
  goalProgress,
  /** A step's output as a number: a plain number, or a quantity with its unit. */
  numberOf,
  DEFAULT_PROGRESS_PERIOD,
  GOAL_DIRECTIONS,
  MAX_RESULT_POINTS,
  PROGRESS_PERIODS,
  type ActionCounts,
  type AutomationActivity,
  type AutomationGoal,
  type AutomationProgress,
  type AutomationProgressSummary,
  type FailureKind,
  type GoalDirection,
  type GoalStatus,
  type ProgressPeriod,
  type ResultPoint,
  type ResultSeries,
  type RunCounts,
  type RunMoment,
  type SetAutomationGoalInput,
} from './progress/index.js';
// ------------------------------------------------------------ opportunity scan (change request 043)
export {
  /** Every playbook the company can see, ranked by how well its data fits (nothing stored). */
  scanOpportunities,
  /** One playbook in full: each data requirement with what matches it, or what is missing. */
  getOpportunity,
  /** For a fork: company data the scan matches to each requirement not yet linked. */
  listSuggestedLinks,
  /** AI's short reason a playbook fits or not, each statement citing its sources. */
  explainOpportunity,
  OPPORTUNITY_PURPOSE,
  FITS,
  MAX_SCANNED_PLAYBOOKS,
  type Caution as OpportunityCaution,
  type Fit,
  type MatchStatus,
  type NeedCounts,
  type NeedMatch,
  type Opportunity,
  type OpportunityExplanation,
  type OpportunitySummary,
  type RecipeFit,
  type RequirementFit,
  type SuggestedLink,
} from './opportunities/index.js';
// ------------------------------------------------------------ ratings and reviews (change request 046)
export {
  /** How the companies that use a playbook rate it, and whether the reader may review it. */
  getReviewSummary,
  /** Reviews of a playbook, newest first, each with the publisher's reply. */
  listPlaybookReviews,
  /** Writes or replaces the reader's company's review of a playbook it has forked. */
  saveMyReview,
  /** Removes the reader's company's review of a playbook. */
  deleteMyReview,
  /** The publisher's one public reply under a review of its playbook. */
  replyToReview,
  /** Removes the publisher's reply to a review. */
  deleteReviewReply,
  /** Operators: hides a review that breaks the rules, with a reason. */
  hideReview,
  /** Operators: shows a hidden review again. */
  showReview,
  /** The average and number of visible reviews of each playbook, read as the actor. */
  ratingsOf,
  /** SQL for a playbook's average visible rating, for ordering. */
  averageRatingOf,
  /** SQL for a playbook's number of visible reviews, for ordering. */
  reviewCountOf,
  MAX_RATING,
  MIN_RATING,
  MAX_REVIEW_TEXT,
  MAX_REPLY_TEXT,
  MAX_LISTED_REVIEWS,
  type PlaybookReview,
  type ReviewRating,
  type ReviewSummary,
  type ReviewWriter,
  type WhyNoReview,
  type HideReviewInput,
  type ListPlaybookReviewsInput,
  type ReplyToReviewInput,
  type SaveMyReviewInput,
} from './reviews/index.js';
// ------------------------------------------------------------ automation generation (WP-33)
export {
  /** Proposes a draft automation from a recipe of an adapted playbook or a description, validated first. */
  generateAutomation,
  /** Every recipe of the organisation's forks, with whether its linked data makes it possible. */
  listAutomationRecommendations,
  /** A recipe's workflow template with each requirement binding replaced by the company's data link. */
  resolveTemplate,
  /** The binding that reads what a data link points at. */
  bindingForLink,
  /** The requirements a workflow's requirement bindings name. */
  requirementIdsOf,
  /** The playbook entries a generated automation is based on, at the version read. */
  basedOnFor,
  /** The source readers a generation call passes to the AI gateway, showing the ids a workflow uses. */
  GENERATION_SOURCE_READERS,
  /** What generation calls are logged as in the AI call log. */
  GENERATION_PURPOSE,
  /** Where a proposal starts from: a recipe or a description. */
  GENERATION_SOURCES,
  /** The instructions a model is given when it proposes an automation. */
  GENERATION_INSTRUCTIONS,
  /** The format of a model's proposal. */
  GENERATION_OUTPUT_SCHEMA,
  /** Most assumptions a proposal may list. */
  MAX_ASSUMPTIONS,
  /** Longest description a person may give. */
  MAX_DESCRIPTION_LENGTH,
  /** Most sources one generation call places in the prompt. */
  MAX_GENERATION_SOURCES,
  type AutomationRecommendation,
  type GenerateAutomationInput,
  type GeneratedAutomation,
  type GenerationOutput,
  type GenerationSource,
  type ListAutomationRecommendationsInput,
} from './automation-generation/index.js';
// ------------------------------------------------------------ portfolio (C7 portfolio-limits, WP-34)
export {
  /** The portfolio library: the owner's repositories shared with the portfolio, with their latest release. */
  listPortfolioLibrary,
  /** Which active members forked which release of each library repository, and how far behind they are. */
  getPortfolioAdoption,
  /** Recommends a release of a library repository to every member; members are told in the inbox and by email. */
  recommendUpdate,
  /** A portfolio's recommendations, newest first; a member also sees whether its own fork took each one. */
  listUpdateRecommendations,
  /** The metric values in the organisation's own Company Brain that it could share. */
  listMetricChoices,
  /** Shares a Company Brain metric value with a portfolio's owner by copying its current value. */
  shareMetric,
  /** Stops sharing a metric: the portfolio owner loses access to it and its values at once. */
  revokeSharedMetric,
  /** The owner: metrics active members chose to share. A member: its own shares in the portfolio. */
  listSharedMetrics,
  /** Loads a portfolio the acting organisation owns as an access resource; null otherwise. */
  loadOwnedPortfolio,
  /** Loads a portfolio as the acting organisation's own membership (or, if allowed, as its owner). */
  loadPortfolio,
  /** The Company Brain type whose entries can be shared with a portfolio owner. */
  SHAREABLE_METRIC_TYPE,
  type MemberAdoption,
  type MetricChoice,
  type PortfolioAdoption,
  type PortfolioRepository,
  type PortfolioResource,
  type RecommendUpdateInput,
  type RepositoryAdoption,
  type ShareMetricInput,
  type SharedMetric,
  type SharedMetricValue,
  type UpdateRecommendation,
} from './portfolio/index.js';

// ------------------------------------------------------------ operator console (C7 operators, WP-35)
export {
  /** Whether the actor works in a Hub operator organisation; screens show the console only then. */
  isHubOperator,
  /** Whether the actor's organisation is a Hub operator, inside the caller's transaction. */
  actorIsOperator,
  /** The resource of an operator read, present only for operators (everyone else NOT_FOUND). */
  operatorConsole,
  /** Appends a platform-level audit row (no organisation) for a change an operator made. */
  recordPlatformAudit,
  /** Every publisher status an operator can set: none, verified, featured, suspended. */
  PUBLISHER_STATUSES,
  /** Every organisation with its publisher status and public playbooks, a page at a time (operator.curate-publishers). */
  listPublishers,
  /** Verifies, features or suspends a publisher; suspending hides its repositories outside it at once. */
  setPublisherStatus,
  /** Loads an organisation an operator acts on, through row-level security. */
  loadTargetOrganisation,
  /** Every stored entry type version, deprecated ones included, newest first. */
  listEntryTypeVersions,
  /** Publishes a new entry type or type version as data through registerType; usable at once (operator.manage-types). */
  publishEntryType,
  /** Deprecates or restores an entry type version that an operator published (operator.manage-types). */
  setEntryTypeStatus,
  /** Adds a unit to the units registry; quantity fields accept it at once (operator.manage-types). */
  addUnit,
  /** Every stored connector definition version, newest first. */
  listConnectorDefinitionVersions,
  /** Publishes a connector definition or new version, checked against the C6 schema (operator.manage-connectors). */
  publishConnectorDefinition,
  /** Every problem with a connector definition under the C6 definition schema. */
  connectorDefinitionIssues,
  /** The form of every connector setting: CONNECTOR_<APP_ID>_CLIENT_ID or _CLIENT_SECRET. */
  CONNECTOR_SETTING_PATTERN,
  /** Connector ids never published from the console: the built-in test app. */
  UNPUBLISHABLE_CONNECTOR_IDS,
  /** Every problem with the OAuth settings a connector definition names (only its own two). */
  /** Every problem with how an app definition's web requests are made: address, paging, account values. */
  connectorRequestIssues,
  connectorSettingIssues,
  /** The two settings an app may use for its OAuth client id and secret, named after its id. */
  connectorSettingNames,
  /** Only the connector settings of an environment (by default process.env). */
  connectorSettingsFrom,
  /** Whether a name is a connector setting (CONNECTOR_…_CLIENT_ID or _CLIENT_SECRET). */
  isConnectorSettingName,
  /** Whether a definition names exactly the two settings called after its app id. */
  usesOwnConnectorSettings,
  /** Reads a definition written as structured text into an object, or VALIDATION_FAILED at /definition. */
  parseDefinitionText,
  /** Reads an app's tools written as structured text (a list) for the console's app form. */
  parseToolsText,
  /** AI calls, tokens, cost and automation runs by organisation for a month, with limits; totals only (operator.view-usage). */
  getUsage,
  /** Sets an organisation's AI spending and daily run limits; one left out goes back to the default (operator.set-limits). */
  setLimits,
  /** An organisation's limits as stored, without defaults. */
  storedLimits,
  /** One organisation's stored limits and the platform defaults, for the limits form (operator.view-usage). */
  getOrganisationLimits,
  /** The current month as YYYY-MM in UTC. */
  currentPeriod,
  /** Platform-level audit rows (no organisation), newest first (operator.view-audit). */
  queryPlatformAudit,
  type AddUnitInput,
  type AuditEvent,
  type ConnectorDefinitionVersion,
  type EntryTypeVersion,
  type GetUsageInput,
  type Limits,
  type ListPublishersInput,
  type OperatorPage,
  type OrganisationLimitsView,
  type OrganisationUsage,
  type PlatformAuditEntry,
  type PlatformResource,
  type Publisher,
  type QueryPlatformAuditInput,
  type SetEntryTypeStatusInput,
  type SetLimitsInput,
  type SetPublisherStatusInput,
  type Unit,
  type Usage,
} from './operators/index.js';

export {
  /** Copies the audit rows not yet copied to the file store, as one copy (security review S-07). */
  copyAuditLog,
  /** Copies until nothing is left to copy. */
  copyAllAuditRows,
  /** Compares the audit log with every copy: changed, deleted or later rows, and the chain. */
  verifyAuditLog,
  /** How often the worker copies the audit log: every hour. */
  AUDIT_COPY_INTERVAL_MS,
  type AuditCheck,
  type AuditCopy,
  type AuditCopyOptions,
  type AuditProblem,
} from './audit-copies/index.js';
export {
  /** Removes every limit count that has expired (the worker, hourly; security review S-09). */
  sweepLimits,
} from './identity/limit-store.js';
