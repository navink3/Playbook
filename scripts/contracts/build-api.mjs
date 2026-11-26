// C9 source. Builds packages/contracts/api/openapi.yaml and mcp-tools.json from the compact
// definitions below. Edit this file, then run `npm run contracts:api`. `npm run check` runs it
// with --check and fails if the committed files differ. Change only through docs/contracts/changes.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import YAML from 'yaml';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const checkOnly = process.argv.includes('--check');

// ---------------------------------------------------------------- schema helpers
const $ = (name) => ({ $ref: `#/components/schemas/${name}` });
const str = (extra = {}) => ({ type: 'string', ...extra });
const uuid = { type: 'string', format: 'uuid' };
const int = (extra = {}) => ({ type: 'integer', ...extra });
const num = { type: 'number' };
const bool = { type: 'boolean' };
const dt = { type: 'string', format: 'date-time' };
const arr = (items, extra = {}) => ({ type: 'array', items, ...extra });
const anyObj = (description) => ({
  type: 'object',
  additionalProperties: true,
  ...(description ? { description } : {}),
});
const en = (...values) => ({ type: 'string', enum: values });
const nullable = (schema, description) => ({
  oneOf: [schema, { type: 'null' }],
  ...(description ? { description } : {}),
});
const obj = (required, properties, extra = {}) => ({
  type: 'object',
  ...(required.length ? { required } : {}),
  properties,
  ...extra,
});
const page = (item) =>
  obj(['items'], {
    items: arr($(item)),
    nextCursor: str({
      description: 'Pass as cursor to get the next page. Absent on the last page.',
    }),
  });

const ROLE = en('owner', 'admin', 'approver', 'editor', 'viewer');
const VIS = en('private', 'shared', 'public');
const BASIS = en('verified-fact', 'industry-knowledge', 'assumption', 'expert-knowledge');

const DRAFT_PROPERTIES = {
  id: uuid,
  title: str(),
  ownerUserId: str(),
  baseVersionId: str(),
  headVersionId: str(),
  pendingChanges: arr(
    obj(['entryId', 'change'], {
      entryId: uuid,
      change: en('added', 'changed', 'removed'),
      title: str(),
    }),
  ),
  updatedAt: dt,
};

const schemas = {
  Error: obj(['code', 'message'], {
    code: str({ description: 'Stable error code from C10 (packages/contracts/src/errors.ts).' }),
    message: str({ description: 'Plain-language message for people.' }),
    field: str({ description: 'JSON Pointer to the field at fault.' }),
    details: obj(
      [],
      { issues: arr($('ValidationIssue')), conflicts: arr($('Conflict')) },
      { additionalProperties: true },
    ),
  }),
  ValidationIssue: obj(['field', 'code', 'message'], { field: str(), code: str(), message: str() }),
  Actor: obj(['kind', 'id', 'orgId'], {
    kind: en('user', 'agent', 'system'),
    id: str(),
    orgId: str(),
    onBehalfOf: str(),
    name: str(),
  }),
  Me: obj(['id', 'name', 'email', 'organisations'], {
    id: str(),
    name: str(),
    email: str({ format: 'email' }),
    organisations: arr(
      obj(['id', 'name', 'role'], { id: str(), name: str(), slug: str(), role: ROLE }),
    ),
  }),
  Organisation: obj(['id', 'name', 'slug'], {
    id: str(),
    name: str(),
    slug: str(),
    logo: str(),
    industryCode: str(),
    publisherStatus: en('none', 'verified', 'featured', 'suspended'),
    publisherBio: str(),
    automationsPaused: {
      ...$('AutomationsPause'),
      description:
        "The organisation's pause switch for its automations (change request 027). Given to the organisation's own members only.",
    },
    createdAt: dt,
  }),
  AutomationsPause: obj(['paused'], {
    paused: bool,
    pausedAt: { ...dt, description: 'When the switch was turned on. Absent while it is off.' },
    pausedBy: str({ description: 'The person who turned it on. Absent while it is off.' }),
  }),
  OrganisationCreate: obj(['name', 'slug'], {
    name: str({ minLength: 1, maxLength: 200 }),
    slug: str({ pattern: '^[a-z0-9][a-z0-9-]{1,62}$' }),
    industryCode: str(),
  }),
  OrganisationUpdate: obj([], {
    name: str(),
    logo: str(),
    industryCode: str(),
    publisherBio: str({ maxLength: 2000 }),
  }),
  Member: obj(['id', 'userId', 'name', 'email', 'role'], {
    id: str(),
    userId: str(),
    name: str(),
    email: str({ format: 'email' }),
    role: ROLE,
    createdAt: dt,
  }),
  Invitation: obj(['id', 'email', 'role', 'status'], {
    id: str(),
    email: str({ format: 'email' }),
    role: ROLE,
    status: str(),
    expiresAt: dt,
  }),
  InvitationCreate: obj(['email', 'role'], { email: str({ format: 'email' }), role: ROLE }),
  RoleChange: obj(['role'], { role: ROLE }),
  Group: obj(['id', 'ownerOrgId', 'kind', 'name'], {
    id: str(),
    ownerOrgId: str(),
    kind: en('portfolio', 'network'),
    name: str(),
    description: str(),
    members: arr(
      obj(['orgId', 'name', 'status'], {
        orgId: str(),
        name: str(),
        status: en('invited', 'active', 'declined', 'left', 'removed'),
      }),
    ),
  }),
  GroupCreate: obj(['kind', 'name'], {
    kind: en('portfolio', 'network'),
    name: str({ minLength: 1, maxLength: 200 }),
    description: str(),
  }),
  GroupInvite: obj(['orgSlug'], { orgSlug: str() }),
  GroupResponse: obj(['accept'], { accept: bool }),
  Token: obj(['id', 'name', 'prefix', 'scopes', 'holderKind'], {
    id: str(),
    name: str(),
    prefix: str(),
    scopes: arr(en('read', 'write', 'automations', 'admin')),
    holderKind: en('user', 'agent'),
    userId: str({
      description:
        'The person behind the token: its holder, or the person its AI agent works for. Owners and admins see everyone’s tokens.',
    }),
    agentId: str(),
    expiresAt: dt,
    lastUsedAt: dt,
    createdAt: dt,
  }),
  TokenCreate: obj(['name', 'scopes'], {
    name: str(),
    scopes: arr(en('read', 'write', 'automations', 'admin'), { minItems: 1 }),
    agentId: str(),
    expiresAt: dt,
  }),
  TokenCreated: obj(['token', 'secret'], {
    token: $('Token'),
    secret: str({ description: 'Shown once. Not stored.' }),
  }),
  Agent: obj(['id', 'name', 'roleCeiling'], {
    id: str(),
    name: str(),
    description: str(),
    roleCeiling: en('approver', 'editor', 'viewer'),
    createdAt: dt,
    disabledAt: dt,
  }),
  AgentCreate: obj(['name'], {
    name: str(),
    description: str(),
    roleCeiling: en('editor', 'viewer'),
  }),

  EntryType: anyObj(
    'An entry type definition (C1 metamodel, packages/contracts/ontology/metamodel.schema.json).',
  ),
  Unit: obj(['code', 'dimension', 'label'], {
    code: str(),
    dimension: str(),
    label: str(),
    symbol: str(),
  }),
  UnitCreate: obj(['code', 'dimension', 'label'], {
    code: str(),
    dimension: str(),
    label: str(),
    symbol: str(),
  }),
  Industry: obj(['code', 'label'], {
    code: str(),
    label: str(),
    parent: str(),
    description: str(),
  }),
  IndustryUpsert: obj(['label'], {
    label: str(),
    parent: str(),
    description: str(),
    status: en('active', 'deprecated'),
  }),

  Repository: obj(['id', 'orgId', 'kind', 'slug', 'name', 'visibility', 'licence'], {
    id: uuid,
    orgId: str(),
    owner: $('Organisation'),
    kind: en('knowledge', 'brain', 'industry'),
    slug: str(),
    name: str(),
    summary: str(),
    objective: str(),
    industryCodes: arr(str()),
    functions: arr(str()),
    useCases: arr(str()),
    licence: en('all-rights-reserved', 'hub-standard', 'cc-by-4.0', 'cc-by-nc-4.0', 'cc-by-sa-4.0'),
    visibility: VIS,
    reviewRequired: bool,
    requiredApprovals: int({ minimum: 1 }),
    acceptsContributions: bool,
    allowExportAndAgents: bool,
    forkOf: obj(['repositoryId', 'releaseId', 'commitId'], {
      repositoryId: uuid,
      releaseId: uuid,
      commitId: str(),
      version: str(),
    }),
    latestRelease: $('Release'),
    status: en('active', 'archived'),
    createdAt: dt,
    updatedAt: dt,
  }),
  RepositoryCreate: obj(['name', 'slug'], {
    orgId: str({ description: 'Defaults to the active organisation.' }),
    name: str({ minLength: 1, maxLength: 200 }),
    slug: str({ pattern: '^[a-z0-9][a-z0-9-]{1,62}$' }),
    summary: str({ maxLength: 500 }),
    objective: str({ maxLength: 2000 }),
    industryCodes: arr(str()),
    functions: arr(str()),
    useCases: arr(str()),
    licence: str(),
  }),
  RepositoryUpdate: obj([], {
    name: str(),
    summary: str(),
    objective: str(),
    industryCodes: arr(str()),
    functions: arr(str()),
    useCases: arr(str()),
    licence: str(),
    reviewRequired: bool,
    requiredApprovals: int({ minimum: 1, maximum: 10 }),
    acceptsContributions: bool,
    allowExportAndAgents: bool,
    status: en('active', 'archived'),
  }),
  VisibilityChange: obj(['visibility'], { visibility: VIS }),
  Share: obj(['granteeKind', 'granteeId'], {
    granteeKind: en('organisation', 'group'),
    granteeId: str(),
    granteeName: str(),
    createdAt: dt,
  }),
  Entry: obj(['id', 'typeId', 'typeVersion', 'data'], {
    id: uuid,
    typeId: str(),
    typeVersion: int({ minimum: 1 }),
    title: str(),
    data: anyObj('Validated against the entry type (C1).'),
    companyPrivate: bool,
    basis: BASIS,
    authorship: $('Authorship'),
    sources: arr($('ResolvedSource'), {
      description:
        'getEntry, and listEntries with withProvenance: the entry\'s sources (C4), resolved for the reader. Company sources the reader may not open show only "The author\'s own material".',
    }),
  }),
  EntryInput: obj(['typeId', 'typeVersion', 'data'], {
    typeId: str(),
    typeVersion: int({ minimum: 1 }),
    data: anyObj('Validated against the entry type (C1).'),
    basis: BASIS,
    sources: arr($('SourceRef')),
  }),
  SourceRef: anyObj(
    'A source reference (C4, packages/contracts/src/provenance.ts). Discriminated by kind.',
  ),
  ResolvedSource: obj(['source', 'label', 'accessible'], {
    source: $('SourceRef'),
    label: str(),
    accessible: bool,
    excerpt: str({ description: 'Up to 2,000 characters, for accessible sources only.' }),
    href: str({ description: 'In-product link, for accessible sources only.' }),
  }),
  Authorship: obj(['createdBy', 'createdAt', 'contributors'], {
    createdBy: $('Actor'),
    createdAt: dt,
    contributors: arr(obj(['actor', 'lastChangedAt'], { actor: $('Actor'), lastChangedAt: dt })),
  }),
  Draft: obj(['id', 'title', 'baseVersionId', 'headVersionId'], DRAFT_PROPERTIES),
  DraftWithEntries: obj(['id', 'title', 'baseVersionId', 'headVersionId', 'entries'], {
    ...DRAFT_PROPERTIES,
    entries: arr($('Entry'), {
      description: 'Every entry as it stands in the draft, unsaved changes included.',
    }),
  }),
  DraftCreate: obj([], {
    title: str({ maxLength: 200 }),
    fromVersionId: str({ description: 'Defaults to the latest version.' }),
  }),
  SaveVersion: obj(['message'], { message: str({ minLength: 1, maxLength: 2000 }) }),
  PublishDraft: obj([], {
    expectedMainVersionId: str({
      pattern: '^[0-9a-f]{64}$',
      description: 'The main version you saw. Refused with CONFLICT_STALE when it has moved since.',
    }),
    resolutions: arr($('Resolution'), {
      description:
        'One per conflict, when the main version moved and changes overlap (the conflicts of a MERGE_CONFLICTS refusal).',
    }),
    message: str({ minLength: 1, maxLength: 2000 }),
  }),
  Version: obj(['id', 'parents', 'author', 'message', 'createdAt', 'kind'], {
    id: str({ pattern: '^[0-9a-f]{64}$' }),
    parents: arr(str()),
    author: $('Actor'),
    message: str(),
    createdAt: dt,
    kind: en('edit', 'merge', 'fork', 'update-from-source', 'contribution', 'import', 'initial'),
    releaseVersion: str(),
    summary: arr(str()),
  }),
  Release: obj(['id', 'version', 'versionId', 'notes', 'createdAt'], {
    id: uuid,
    version: str(),
    versionId: str(),
    notes: str(),
    createdBy: str(),
    createdAt: dt,
  }),
  ReleaseCreate: obj(['version'], {
    version: str({ pattern: '^\\d+\\.\\d+(\\.\\d+)?$' }),
    notes: str({ maxLength: 20000 }),
    versionId: str({ description: 'Defaults to the latest version.' }),
  }),
  Comparison: obj(['from', 'to', 'changes', 'summary'], {
    from: str(),
    to: str(),
    changes: arr($('EntryChange')),
    summary: arr(str()),
  }),
  EntryChange: obj(['entryId', 'typeId', 'title', 'change', 'fields'], {
    entryId: uuid,
    typeId: str(),
    title: str(),
    change: en('added', 'removed', 'changed'),
    fields: arr(obj(['path'], { path: str(), label: str(), before: {}, after: {} })),
    description: str(),
  }),
  Conflict: obj(['id', 'kind', 'entryId'], {
    id: str(),
    kind: en('field', 'delete-modify', 'type-version', 'add-add'),
    entryId: uuid,
    fieldPath: str(),
    base: {},
    ours: {},
    theirs: {},
  }),
  Resolution: obj(['conflictId', 'choice'], {
    conflictId: str(),
    choice: en('ours', 'theirs', 'edited'),
    value: {},
  }),
  Contributor: obj(['actor', 'versions'], {
    actor: $('Actor'),
    versions: int(),
    lastContributedAt: dt,
  }),

  ForkCreate: obj(['releaseId', 'acceptLicence'], {
    releaseId: uuid,
    name: str(),
    slug: str(),
    acceptLicence: { type: 'boolean', const: true },
  }),
  ForkSource: obj(
    [
      'forkOf',
      'repository',
      'forkedRelease',
      'currentReleaseId',
      'currentRelease',
      'updateAvailable',
    ],
    {
      forkOf: obj(['repositoryId', 'releaseId', 'commitId'], {
        repositoryId: uuid,
        releaseId: uuid,
        commitId: str(),
      }),
      repository: nullable($('Repository'), 'Null when accessRevoked is true.'),
      forkedRelease: nullable($('Release'), 'Null when accessRevoked is true.'),
      currentReleaseId: { ...uuid, description: 'The release the fork last took. Always known.' },
      currentRelease: nullable($('Release'), 'Null when accessRevoked is true.'),
      latestRelease: nullable($('Release'), 'Null when accessRevoked is true.'),
      updateAvailable: bool,
      accessRevoked: bool,
    },
  ),
  UpdatePreviewRequest: obj(['toReleaseId'], { toReleaseId: uuid }),
  UpdatePreview: obj(['updateId', 'fromRelease', 'toRelease', 'incoming', 'conflicts'], {
    updateId: uuid,
    fromRelease: $('Release'),
    toRelease: $('Release'),
    incoming: arr({
      allOf: [
        $('EntryChange'),
        obj([], { conflicts: bool, conflictIds: arr(str()), affectsAutomations: arr(uuid) }),
      ],
    }),
    conflicts: arr($('Conflict')),
  }),
  UpdateApply: obj(['updateId', 'decisions'], {
    updateId: uuid,
    decisions: arr(
      obj(['entryId', 'decision'], { entryId: uuid, decision: en('accept', 'decline') }),
    ),
    resolutions: arr($('Resolution')),
  }),

  ChangeRequest: obj(['id', 'number', 'kind', 'title', 'status', 'createdBy', 'aiProposed'], {
    id: uuid,
    number: int(),
    kind: en('internal', 'contribution'),
    targetRepositoryId: uuid,
    title: str(),
    description: str(),
    status: en('open', 'merged', 'closed'),
    createdBy: $('Actor'),
    contributor: obj(['orgId', 'name'], { orgId: str(), name: str() }),
    aiProposed: bool,
    approvals: int(),
    requiredApprovals: int(),
    upToDate: bool,
    createdAt: dt,
    updatedAt: dt,
  }),
  ChangeRequestCreate: obj(['draftId', 'title'], {
    draftId: uuid,
    title: str({ minLength: 1, maxLength: 200 }),
    description: str({ maxLength: 20000 }),
  }),
  ChangeRequestUpdate: obj([], { title: str(), description: str() }),
  ChangeRequestChanges: obj(['comparison', 'conflicts'], {
    comparison: $('Comparison'),
    conflicts: arr($('Conflict')),
  }),
  Review: obj(['id', 'reviewer', 'decision', 'createdAt'], {
    id: uuid,
    reviewer: $('Actor'),
    decision: en('approve', 'request-changes', 'comment'),
    body: str(),
    current: bool,
    createdAt: dt,
  }),
  ReviewCreate: obj(['decision'], {
    decision: en('approve', 'request-changes', 'comment'),
    body: str({ maxLength: 20000 }),
  }),
  Comment: obj(['id', 'author', 'body', 'createdAt'], {
    id: uuid,
    author: $('Actor'),
    entryId: uuid,
    fieldPath: str(),
    body: str(),
    resolvedAt: dt,
    createdAt: dt,
  }),
  CommentCreate: obj(['body'], {
    body: str({ minLength: 1, maxLength: 20000 }),
    entryId: uuid,
    fieldPath: str(),
  }),
  AcceptChangeRequest: obj([], { resolutions: arr($('Resolution')) }),
  ContributionRequest: obj(['entryIds'], {
    entryIds: arr(uuid, { minItems: 1 }),
    title: str({ maxLength: 200 }),
    description: str({ maxLength: 20000 }),
    expectedContentId: str({
      pattern: '^[0-9a-f]{64}$',
      description:
        'createContribution: the contentId of the preview. Refused with CONFLICT_STALE when the contribution has changed since.',
    }),
  }),
  ContributionPreview: obj(['entries', 'removed', 'blocked'], {
    contentId: str({
      pattern: '^[0-9a-f]{64}$',
      description: 'Send as expectedContentId when creating the contribution.',
    }),
    entries: arr($('EntryChange')),
    removed: arr(obj(['entryId', 'reason'], { entryId: uuid, fieldPath: str(), reason: str() })),
    blocked: arr(
      obj(['entryId', 'fieldPath', 'reason'], { entryId: uuid, fieldPath: str(), reason: str() }),
    ),
  }),

  LibraryResult: obj(['repository', 'creator'], {
    repository: $('Repository'),
    creator: $('Organisation'),
    forkCount: int(),
    matched: arr(str()),
    rating: {
      ...$('ReviewRating'),
      description: 'Change request 046: when companies that use it have reviewed it.',
    },
  }),
  LibraryFilterOption: obj(['value', 'label', 'count'], {
    value: str({ description: 'What to pass to searchLibrary for this filter.' }),
    label: str(),
    count: int({ description: 'Repositories in the library the caller can see with this value.' }),
  }),
  LibraryFilters: obj(['industries', 'functions', 'useCases', 'creators', 'total'], {
    industries: arr($('LibraryFilterOption')),
    functions: arr($('LibraryFilterOption')),
    useCases: arr($('LibraryFilterOption')),
    creators: arr($('LibraryFilterOption'), {
      description: "Each value is the organisation's web address.",
    }),
    total: int({ description: 'Repositories in the library the caller can see.' }),
  }),
  Creator: obj(['organisation', 'repositories'], {
    organisation: $('Organisation'),
    repositories: arr($('Repository')),
  }),
  ImportResult: obj(['draft'], { draft: $('Draft'), entries: int() }),

  Brain: obj(['repository', 'profileComplete'], {
    repository: $('Repository'),
    profileComplete: bool,
    entryCounts: anyObj(),
  }),
  MissingItem: obj(['key', 'label', 'reason'], {
    key: str(),
    label: str(),
    reason: str(),
    kind: en('no-entries', 'required-field', 'assumption'),
    typeId: str(),
    entryId: uuid,
    field: str(),
    neededBy: arr(obj(['repositoryId', 'entryId'], { repositoryId: uuid, entryId: uuid })),
  }),
  Relationship: obj(['id', 'from', 'to', 'kind'], {
    id: uuid,
    name: str(),
    from: uuid,
    to: uuid,
    kind: str(),
    fromTitle: str(),
    toTitle: str(),
  }),
  IndustryKnowledge: obj(['entry', 'packRepositoryId', 'basis'], {
    entry: $('Entry'),
    packRepositoryId: uuid,
    basis: { type: 'string', const: 'industry-knowledge' },
  }),

  File: obj(['id', 'name', 'mediaType', 'sizeBytes', 'createdAt'], {
    id: uuid,
    name: str(),
    mediaType: str(),
    sizeBytes: int(),
    textStatus: str(),
    uploadedBy: str(),
    createdAt: dt,
  }),
  Upload: obj(['file'], {
    file: { type: 'string', format: 'binary' },
    name: str({ description: "The file's name, if not the uploaded file's own." }),
  }),
  DatasetColumn: obj(['key', 'label', 'kind'], {
    key: str(),
    label: str(),
    kind: en('text', 'number', 'quantity', 'date', 'boolean'),
    unit: str(),
  }),
  DatasetUpload: obj(['file'], {
    file: { type: 'string', format: 'binary' },
    name: str(),
    description: str(),
    columns: str({
      description:
        'JSON array of DatasetColumn, one per spreadsheet column, in order. When absent, the suggested columns (previewDataset) are used.',
    }),
  }),
  DatasetVersionUpload: obj(['file'], {
    file: { type: 'string', format: 'binary' },
    columns: str({
      description:
        "JSON array of DatasetColumn, one per spreadsheet column, in order. When absent, the current version's columns are kept if the header matches, otherwise the suggestion.",
    }),
  }),
  DatasetPreview: obj(
    ['fileName', 'mediaType', 'header', 'sampleRows', 'rowCount', 'suggestedColumns'],
    {
      fileName: str(),
      mediaType: str(),
      header: arr(str()),
      sampleRows: arr(obj(['rowNumber', 'cells'], { rowNumber: int(), cells: arr({}) })),
      rowCount: int(),
      suggestedColumns: arr($('DatasetColumn')),
    },
  ),
  Dataset: obj(['id', 'name'], {
    id: uuid,
    name: str(),
    description: str(),
    currentVersion: int(),
    createdAt: dt,
    updatedAt: dt,
  }),
  DatasetVersion: obj(['id', 'version', 'columns', 'rowCount', 'status', 'issues'], {
    id: uuid,
    version: int(),
    columns: arr($('DatasetColumn')),
    rowCount: int(),
    status: en('valid', 'invalid'),
    issues: arr($('ValidationIssue')),
    createdAt: dt,
  }),
  DatasetRow: obj(['rowNumber', 'data'], { rowNumber: int(), data: anyObj() }),

  Connector: anyObj(
    'A connector definition (C6, packages/contracts/connectors/definition.schema.json).',
  ),
  Connection: obj(['id', 'connectorId', 'name', 'status', 'grantedToolIds'], {
    id: uuid,
    connectorId: str(),
    connectorVersion: int(),
    name: str(),
    status: en('pending', 'connected', 'error', 'disconnected'),
    grantedToolIds: arr(str()),
    lastTestedAt: dt,
    lastError: obj(['code', 'message'], { code: str(), message: str() }),
    createdAt: dt,
  }),
  ConnectionCreate: obj(['connectorId', 'name'], {
    connectorId: str(),
    name: str(),
    credentials: anyObj('For api-key connectors: the field values. Never returned.'),
    account: anyObj(
      'For OAuth connectors whose definition asks the person which account to connect (account fields "from person"): those values, by key (change request 041). Never returned.',
    ),
  }),
  ConnectionCreated: obj(['connection'], {
    connection: $('Connection'),
    authorizeUrl: str({ description: 'For OAuth connectors: send the person here.' }),
  }),
  ConnectionUpdate: obj([], { name: str(), grantedToolIds: arr(str()) }),
  ConnectionTest: obj(['ok'], { ok: bool, error: $('Error') }),

  Adaptation: obj(['forkRepositoryId', 'requirements', 'gaps', 'warnings', 'opportunities'], {
    forkRepositoryId: uuid,
    versionId: str({
      description: "The version read: the fork's main version, or the draft's saved version.",
    }),
    draftId: str({
      format: 'uuid',
      description: 'Set when a draft was read: its unsaved changes are included.',
    }),
    status: en('in-progress', 'complete'),
    industry: obj(['company', 'playbook', 'fits'], {
      company: nullable($('Industry'), "The company's industry; null when it has chosen none."),
      playbook: arr(str(), { description: 'The industries the playbook names.' }),
      fits: nullable(bool, 'Null when either side names no industry.'),
    }),
    lastProposal: obj(['changeRequestId', 'number', 'status'], {
      changeRequestId: uuid,
      number: int(),
      status: en('open', 'merged', 'closed'),
    }),
    requirements: arr(
      obj(['entryId', 'title', 'essential', 'linked'], {
        entryId: uuid,
        title: str(),
        essential: bool,
        linked: bool,
        status: en('linked', 'not-linked', 'link-broken'),
        link: $('Entry'),
        linkIds: arr(uuid, { description: 'Every data link of the requirement, by entry id.' }),
        problems: arr(str(), { description: 'What is wrong with a broken link.' }),
        evidenceBasis: { ...BASIS, description: 'What the linked data rests on.' },
      }),
    ),
    gaps: arr(
      obj(['entryId', 'title'], {
        entryId: uuid,
        title: str(),
        essential: bool,
        reason: en('not-linked', 'link-broken'),
        message: str(),
      }),
    ),
    parameters: arr(
      obj(['entryId', 'title', 'set'], {
        entryId: uuid,
        title: str(),
        set: bool,
        value: $('Entry'),
      }),
    ),
    warnings: arr(
      obj(['entryId', 'title', 'effect', 'reason'], {
        entryId: uuid,
        title: str(),
        effect: str(),
        kind: en(
          'cannot-check',
          'rests-on-assumption',
          'fails-when',
          'caution-when',
          'confirm-applies',
          'does-not-apply',
          'fails-here',
          'caution-here',
        ),
        reason: str(),
        basis: BASIS,
        inputs: arr(uuid, { description: 'The data requirements used to check it.' }),
        check: obj(['entryId', 'holds'], {
          entryId: uuid,
          holds: en('yes', 'no', 'not-sure'),
        }),
      }),
      {
        description:
          "Conditions of where the playbook applies that the company is not shown to meet. A condition the company has checked (C2 hub.applicability-check) is left out when its answer, resting on a verified fact, is that the condition is met; the opposite answer gives a stronger warning (does-not-apply, fails-here, caution-here) with the check's basis.",
      },
    ),
    opportunities: arr(
      obj(['recipeEntryId', 'title', 'ready'], {
        recipeEntryId: uuid,
        title: str(),
        ready: bool,
        missing: arr(uuid),
        parametersNotSet: arr(uuid, {
          description:
            'Parameters it uses that have no setting yet. They do not stop it being ready.',
        }),
      }),
    ),
  }),
  RequirementLink: obj(['source'], {
    source: anyObj('A data source value (C1 dataSource kind).'),
    transformation: str(),
    note: str(),
  }),
  ParameterValueInput: obj(
    [],
    {
      draftId: { ...uuid, description: 'Write into this draft. Required for AI agents.' },
      number: num,
      quantity: obj(['value', 'unit'], { value: num, unit: str() }),
      text: str({ maxLength: 500 }),
      flag: bool,
      rationale: str({ minLength: 1, maxLength: 20000 }),
    },
    {
      description:
        "Exactly one value, of the parameter's kind: number, quantity (an amount with a unit), text (also for a choice, one of its options) or flag (yes or no).",
      minProperties: 1,
    },
  ),
  ProposalRequest: obj([], {
    scope: en('all', 'parameters', 'steps', 'rules'),
    instructions: str({ maxLength: 2000 }),
  }),
  CustomisationProposal: {
    allOf: [
      $('ChangeRequest'),
      obj(['customisations', 'dropped'], {
        aiCallId: str(),
        customisations: arr(
          obj(
            ['entryId', 'targetEntryId', 'typeId', 'title', 'change', 'basis', 'sources', 'reason'],
            {
              entryId: {
                ...uuid,
                description: 'The entry in the proposal: the one edited, or the setting written.',
              },
              targetEntryId: { ...uuid, description: 'The playbook entry it customises.' },
              typeId: str(),
              title: str(),
              change: en('added', 'changed'),
              basis: {
                ...BASIS,
                description: 'Worked out from what it cites, never from the model.',
              },
              sources: arr($('SourceRef'), { minItems: 1 }),
              reason: str(),
            },
          ),
        ),
        dropped: arr(
          obj(['entryId', 'reason'], {
            entryId: str(),
            reason: en('no-source', 'no-change', 'invalid'),
          }),
          {
            description:
              'Proposals left out: no usable source, no change, or not valid for the entry.',
          },
        ),
      }),
    ],
  },
  CustomisationDeclined: obj(['entryId', 'title', 'change', 'versionId'], {
    entryId: uuid,
    title: str(),
    change: en('restored', 'removed'),
    versionId: str({ description: "The proposal's version after declining." }),
  }),

  CaptureSession: obj(['id', 'repositoryId', 'status', 'questions', 'answers'], {
    id: uuid,
    repositoryId: uuid,
    status: str(),
    createdBy: str({ description: 'The person who started the interview.' }),
    createdAt: dt,
    updatedAt: dt,
    questions: arr(
      obj(['key', 'question'], {
        key: str(),
        question: str(),
        help: str(),
        answered: bool,
        typeIds: arr(str(), {
          description: 'The entry types an answer to this question can become in this repository.',
        }),
      }),
    ),
    answers: arr(
      obj(['id', 'questionKey', 'answer'], {
        id: uuid,
        questionKey: str(),
        question: str({ description: 'The question as it was asked.' }),
        answer: str(),
        answeredBy: str(),
        createdAt: dt,
      }),
      { description: 'Every answer, oldest first. Kept as given: answering again adds an answer.' },
    ),
    materials: arr($('File')),
  }),
  CaptureSessionSummary: obj(['id', 'repositoryId', 'status', 'answerCount', 'materialCount'], {
    id: uuid,
    repositoryId: uuid,
    status: str(),
    createdBy: str(),
    createdAt: dt,
    updatedAt: dt,
    answerCount: int({ minimum: 0 }),
    materialCount: int({ minimum: 0 }),
  }),
  CaptureAnswer: obj(['questionKey', 'answer'], {
    questionKey: str(),
    answer: str({ minLength: 1, maxLength: 50000 }),
  }),
  CaptureMaterial: obj(['fileId'], { fileId: uuid }),
  Proposal: obj(['id', 'items', 'status'], {
    id: uuid,
    sessionId: uuid,
    repositoryId: uuid,
    status: str(),
    manual: { ...bool, description: 'Entries written by hand beside the answers, with no AI.' },
    aiCallId: str({ description: 'The AI call that proposed the items. Absent when manual.' }),
    draftId: str({ description: 'The draft accepted items were put into, once they were.' }),
    createdAt: dt,
    updatedAt: dt,
    items: arr(
      obj(['id', 'typeId', 'data', 'sources', 'cited', 'decision'], {
        id: str(),
        typeId: str(),
        typeVersion: int(),
        title: str(),
        data: anyObj(),
        editedData: anyObj('The entry as the person edited it, when the decision is edited.'),
        sources: arr($('SourceRef')),
        resolvedSources: arr($('ResolvedSource'), {
          description:
            'Each source resolved for the reader at read time, with its excerpt (C4 sources are pointers).',
        }),
        cited: bool,
        decision: en('pending', 'accepted', 'edited', 'rejected'),
      }),
    ),
  }),
  ProposalSummary: obj(['id', 'status', 'manual', 'itemCount'], {
    id: uuid,
    status: str(),
    manual: bool,
    draftId: str(),
    createdAt: dt,
    itemCount: int({ minimum: 0 }),
    citedCount: int({ minimum: 0 }),
    acceptedCount: int({ minimum: 0 }),
  }),
  WrittenEntry: obj(['typeId', 'data'], {
    typeId: str({ description: 'An entry type one of the interview questions leads to.' }),
    data: anyObj('Validated against the entry type (C1).'),
    answerIds: arr(uuid, {
      maxItems: 50,
      description: 'The answers the entry was written from; they become its sources.',
    }),
  }),
  ProposalItemDecision: obj(['decision'], {
    decision: en('accepted', 'edited', 'rejected'),
    data: anyObj(),
  }),

  // Change request 043: which playbooks fit the company. Worked out on request; nothing stored.
  OpportunityCaution: obj(['kind', 'text'], {
    kind: en('industry', 'condition'),
    text: str(),
    entryId: { ...uuid, description: 'For a condition: its entry in the playbook.' },
  }),
  OpportunityRecipe: obj(['entryId', 'title', 'ready', 'missing'], {
    entryId: uuid,
    title: str(),
    ready: { ...bool, description: 'Every data requirement it needs is met.' },
    missing: arr(str(), { description: 'The requirements it needs that are not met, by title.' }),
  }),
  OpportunitySummary: obj(
    ['repository', 'creator', 'release', 'fit', 'score', 'needs', 'cautions', 'recipes'],
    {
      repository: obj(['id', 'name', 'industryCodes'], {
        id: uuid,
        name: str(),
        summary: str(),
        objective: str(),
        industryCodes: arr(str()),
      }),
      creator: obj(['id', 'name', 'slug'], { id: str(), name: str(), slug: str() }),
      release: obj(['id', 'version'], { id: uuid, version: str() }),
      fit: {
        ...en('strong', 'partial', 'low'),
        description:
          'Strong: every essential data requirement met and written for the company’s industry (or none). Partial: at least half met or likely. Low: the rest.',
      },
      score: { type: 'number', minimum: 0, maximum: 1 },
      needs: obj(['total', 'met', 'likely', 'missing', 'essentialMissing'], {
        total: int(),
        met: int(),
        likely: int(),
        missing: int(),
        essentialMissing: int(),
      }),
      cautions: arr($('OpportunityCaution')),
      recipes: arr($('OpportunityRecipe')),
      fork: obj(['repositoryId', 'name'], {
        repositoryId: uuid,
        name: str(),
      }),
    },
  ),
  OpportunitySummaryPage: page('OpportunitySummary'),
  OpportunityMatch: obj(['status', 'reasons', 'strength'], {
    status: en('met', 'likely', 'missing'),
    candidate: obj(['source', 'label', 'basis'], {
      source: anyObj('A data source value (C1 dataSource kind), ready for linkRequirement.'),
      label: str(),
      basis: BASIS,
    }),
    reasons: arr(str()),
    strength: { type: 'number', minimum: 0, maximum: 1 },
  }),
  Opportunity: {
    allOf: [
      $('OpportunitySummary'),
      obj(['requirements'], {
        requirements: arr(
          obj(['entryId', 'title', 'essential', 'dataKind', 'match'], {
            entryId: uuid,
            title: str(),
            essential: bool,
            dataKind: en('number', 'quantity', 'table', 'document', 'text', 'date', 'list'),
            unit: str(),
            match: $('OpportunityMatch'),
          }),
        ),
      }),
    ],
  },
  SuggestedLink: obj(['requirementId', 'title', 'status', 'source', 'label', 'reasons'], {
    requirementId: uuid,
    title: str(),
    status: en('met', 'likely'),
    source: anyObj('A data source value (C1 dataSource kind), ready for linkRequirement.'),
    label: str(),
    reasons: arr(str()),
  }),
  SuggestedLinkPage: page('SuggestedLink'),
  OpportunityExplanation: obj(['repositoryId', 'fit', 'statements', 'aiCallId'], {
    repositoryId: uuid,
    fit: en('strong', 'partial', 'low'),
    statements: arr(
      obj(['text', 'sources'], {
        text: str(),
        sources: arr($('SourceRef'), {
          minItems: 1,
          description:
            'Entry sources: the playbook’s entries at its release, or the company’s own.',
        }),
      }),
      { maxItems: 3 },
    ),
    aiCallId: uuid,
  }),
  // Change request 046: ratings and reviews of playbooks by the companies that use them.
  ReviewRating: obj(['average', 'count'], {
    average: { type: 'number', minimum: 1, maximum: 5 },
    count: int({ minimum: 1 }),
  }),
  PlaybookReview: obj(
    ['id', 'repositoryId', 'rating', 'release', 'writer', 'mine', 'createdAt', 'updatedAt'],
    {
      id: uuid,
      repositoryId: uuid,
      rating: int({ minimum: 1, maximum: 5 }),
      text: str({ maxLength: 5000 }),
      release: obj(['id', 'version'], {
        id: uuid,
        version: str({ description: 'The release the company’s fork was on when it wrote this.' }),
      }),
      writer: obj(['label', 'named'], {
        label: str({
          description:
            'As shown: "Writer, Company", or "A company in {industry}" when the writer chose not to be named.',
        }),
        named: bool,
        companyName: str({ description: 'Only when named.' }),
        writerName: str({ description: 'Only when named.' }),
        industry: str({ description: 'The company’s industry code when it wrote this, if any.' }),
      }),
      reply: obj(['text', 'createdAt', 'updatedAt'], {
        text: str(),
        createdAt: dt,
        updatedAt: dt,
      }),
      hidden: {
        ...obj(['reason', 'at'], { reason: str(), at: dt }),
        description:
          'Only for the company that wrote it and for operators: an operator hid it, and why.',
      },
      mine: { ...bool, description: 'Written by the caller’s company.' },
      createdAt: dt,
      updatedAt: dt,
    },
  ),
  PlaybookReviewPage: page('PlaybookReview'),
  ReviewSummary: obj(['repositoryId', 'count', 'byRating', 'mayReview'], {
    repositoryId: uuid,
    count: int({ description: 'Visible reviews.' }),
    average: { type: 'number', minimum: 1, maximum: 5 },
    byRating: obj(['1', '2', '3', '4', '5'], {
      1: int(),
      2: int(),
      3: int(),
      4: int(),
      5: int(),
    }),
    mine: $('PlaybookReview'),
    mayReview: { ...bool, description: 'The caller may write or change its company’s review.' },
    reviewable: {
      ...bool,
      description: 'A released playbook that is not itself a fork: the only kind that is reviewed.',
    },
    whyNot: {
      ...en('not-a-playbook', 'own-playbook', 'no-fork', 'role'),
      description: 'When mayReview is false: why.',
    },
  }),
  ReviewInput: obj(['rating', 'showNames'], {
    rating: int({ minimum: 1, maximum: 5 }),
    text: str({ maxLength: 5000 }),
    showNames: {
      ...bool,
      description:
        'Show the company’s and the writer’s names. False: shown as "A company in {industry}".',
    },
  }),
  ReviewReplyInput: obj(['text'], { text: str({ minLength: 1, maxLength: 2000 }) }),
  ReviewHideInput: obj(['reason'], { reason: str({ minLength: 1, maxLength: 500 }) }),
  AnswerRequest: obj(['scope', 'question'], {
    scope: obj(['kind', 'repositoryId'], { kind: en('repository', 'brain'), repositoryId: uuid }),
    question: str({ minLength: 1, maxLength: 2000 }),
  }),
  Answer: obj(['statements', 'insufficient'], {
    id: { ...uuid, description: 'The answer, to read again with getAnswer.' },
    statements: arr(
      obj(['text', 'sources'], {
        text: str(),
        sources: arr($('SourceRef'), {
          minItems: 1,
          description:
            'Always entry sources at the version read: { kind: "entry", repositoryId, entryId, commitId }.',
        }),
        resolvedSources: arr($('ResolvedSource'), {
          description:
            'One per source, in the same order: its label and a link that opens the entry at the version cited (C4).',
        }),
      }),
    ),
    insufficient: bool,
    message: str({
      description:
        'When insufficient: "Not enough information to answer this question." in plain language.',
    }),
    aiUsed: bool,
  }),

  AutomationSpec: anyObj(
    'An automation spec (C5, packages/contracts/automation/spec.schema.json). Validated against that schema and the C5 rules.',
  ),
  Automation: obj(['id', 'name', 'state', 'repositoryId', 'entryId'], {
    id: uuid,
    name: str(),
    description: str(),
    state: en('draft', 'tested', 'approved', 'active', 'paused', 'retired'),
    invalidatedReason: en('edited', 'source-updated', 'connection-changed'),
    pausedReason: {
      ...en('by-person', 'actor-not-allowed', 'no-activator', 'organisation-paused'),
      description:
        'Why it is paused (change request 027): someone paused it; the person its runs act as may no longer run it; nobody switched it on; or the organisation paused all its automations.',
    },
    repositoryId: uuid,
    entryId: uuid,
    spec: $('AutomationSpec'),
    versionId: str(),
    approvedVersionId: str(),
    approvedBy: str(),
    approvedAt: dt,
    generated: bool,
    lastRun: $('Run'),
    createdAt: dt,
    updatedAt: dt,
  }),
  AutomationCreate: obj(['repositoryId', 'name', 'spec'], {
    repositoryId: uuid,
    name: str(),
    description: str(),
    recipeEntryId: uuid,
    spec: $('AutomationSpec'),
  }),
  AutomationGenerate: obj(['from'], {
    from: en('recipe', 'description'),
    forkRepositoryId: uuid,
    recipeEntryId: uuid,
    description: str({ maxLength: 5000 }),
  }),
  AutomationGenerated: obj(['automation', 'explanation', 'assumptions'], {
    automation: $('Automation'),
    explanation: arr(str()),
    assumptions: arr(str()),
    aiUsed: bool,
    aiCallId: { ...uuid, description: 'The AI call that proposed it, when AI was used.' },
  }),
  AutomationRecommendation: obj(['title', 'ready'], {
    title: str(),
    forkRepositoryId: uuid,
    forkName: str(),
    recipeEntryId: uuid,
    ready: bool,
    missing: arr(str(), {
      description: 'The data requirements still to link, by title, essential ones first.',
    }),
    missingRequirementIds: arr(uuid),
    parametersNotSet: arr(uuid, {
      description: 'Parameters it uses that have no setting yet. They do not stop it being ready.',
    }),
    hasTemplate: {
      ...bool,
      description:
        'Built directly from the data links once ready, without AI; otherwise AI proposes the workflow from the recipe.',
    },
  }),
  SpecUpdate: obj(['spec'], { spec: $('AutomationSpec'), message: str() }),
  AutomationUpdate: obj([], {
    name: str({ minLength: 1, maxLength: 200 }),
    description: {
      ...str({ maxLength: 50000 }),
      description: 'An empty description removes it. Left out, the description stays.',
    },
    message: str(),
  }),
  // Change request 042: how an automation is doing, and a goal for one of its numbers.
  RunCounts: obj(['total', 'succeeded', 'failed', 'cancelled', 'inProgress'], {
    total: int(),
    succeeded: int(),
    failed: int(),
    cancelled: int(),
    inProgress: { ...int(), description: 'Queued, running or waiting for an approval.' },
  }),
  RunMoment: obj(['runId', 'status', 'at'], {
    runId: uuid,
    status: en('queued', 'running', 'waiting-for-approval', 'succeeded', 'failed', 'cancelled'),
    at: dt,
  }),
  AutomationGoal: obj(['stepId', 'label', 'direction', 'target', 'status', 'setBy', 'setAt'], {
    stepId: str(),
    label: str(),
    direction: {
      ...en('higher', 'lower'),
      description: 'Whether a higher or a lower number is better.',
    },
    target: num,
    unit: str(),
    startingValue: { ...num, description: 'The latest value when the goal was set.' },
    dueOn: { type: 'string', format: 'date' },
    current: obj(['at', 'value'], { at: dt, value: num }),
    progress: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      description: 'How far from the starting value to the target. Absent with no current value.',
    },
    status: en('achieved', 'in-progress', 'no-value-yet', 'no-longer-worked-out'),
    setBy: obj(['kind', 'id'], { kind: en('user', 'agent', 'system'), id: str() }),
    setAt: dt,
  }),
  AutomationGoalSet: obj(['stepId', 'direction', 'target'], {
    stepId: {
      ...str({ minLength: 1 }),
      description: 'A top-level step of the workflow as it stands.',
    },
    direction: en('higher', 'lower'),
    target: num,
    dueOn: { type: 'string', format: 'date' },
  }),
  ResultSeries: obj(['stepId', 'label', 'points', 'rolledUp'], {
    stepId: str(),
    label: str(),
    unit: str(),
    points: arr(
      obj(['at', 'value'], {
        at: dt,
        value: num,
        runId: uuid,
        runs: {
          ...int(),
          description: 'On a point that stands for a day: how many runs it averages.',
        },
      }),
    ),
    latest: obj(['at', 'value'], { at: dt, value: num }),
    rolledUp: {
      ...bool,
      description: 'More than 200 runs in the period, so each point is the average of a day.',
    },
  }),
  AutomationProgress: obj(['automationId', 'name', 'state', 'period', 'activity', 'results'], {
    automationId: uuid,
    name: str(),
    state: str(),
    period: obj(['days', 'from', 'to'], {
      days: { type: 'integer', enum: [7, 30, 90] },
      from: dt,
      to: dt,
    }),
    activity: obj(['runs', 'did', 'failures'], {
      runs: $('RunCounts'),
      did: obj(
        ['emailsSent', 'noticesSent', 'reportsSaved', 'appActions', 'aiTasks', 'approvalsDecided'],
        {
          emailsSent: int(),
          noticesSent: int(),
          reportsSaved: int(),
          appActions: { ...int(), description: 'Calls to connected apps.' },
          aiTasks: int(),
          approvalsDecided: int(),
        },
      ),
      lastRun: $('RunMoment'),
      nextRunAt: {
        ...dt,
        description: 'When its schedule next starts a run, while it is switched on.',
      },
      failures: arr(
        obj(['reason', 'count', 'lastAt'], {
          stepId: str(),
          stepLabel: str(),
          reason: str(),
          count: int(),
          lastAt: dt,
        }),
        { description: 'The commonest failures over the period, at most five.' },
      ),
    }),
    results: arr($('ResultSeries')),
    goal: $('AutomationGoal'),
  }),
  AutomationProgressSummary: obj(['automationId', 'name', 'state', 'runs'], {
    automationId: uuid,
    name: str(),
    state: str(),
    runs: $('RunCounts'),
    lastRun: $('RunMoment'),
    nextRunAt: dt,
    goal: $('AutomationGoal'),
  }),
  AutomationProgressPage: page('AutomationProgressSummary'),
  Explanation: obj(['steps'], {
    trigger: str(),
    steps: arr(
      obj(['stepId', 'label', 'explanation', 'risk'], {
        stepId: str(),
        label: str(),
        explanation: str(),
        risk: en('read', 'write', 'consequential'),
      }),
    ),
  }),
  ValidationResult: obj(['valid', 'issues'], {
    valid: bool,
    issues: arr(obj(['rule', 'message'], { rule: str(), stepId: str(), message: str() })),
  }),
  RunRequest: obj([], { inputs: anyObj('Values for inputs bound to run-input.') }),
  Run: obj(['id', 'automationId', 'mode', 'status', 'specVersionId', 'startedBy'], {
    id: uuid,
    automationId: uuid,
    mode: en('live', 'test'),
    status: en('queued', 'running', 'waiting-for-approval', 'succeeded', 'failed', 'cancelled'),
    specVersionId: str(),
    specHash: str(),
    basedOn: arr(
      obj(['repositoryId', 'entryId', 'commitId'], {
        repositoryId: uuid,
        entryId: uuid,
        commitId: str(),
      }),
    ),
    trigger: anyObj(),
    startedBy: $('Actor'),
    approvedBy: $('Actor'),
    steps: arr(anyObj('A step run record (C5 StepRunRecord).')),
    costUsd: num,
    error: $('Error'),
    queuedAt: dt,
    startedAt: dt,
    endedAt: dt,
  }),
  Approval: obj(['id', 'runId', 'stepId', 'status', 'message'], {
    id: uuid,
    runId: uuid,
    automationId: uuid,
    automationName: str(),
    stepId: str(),
    message: str(),
    shown: anyObj(),
    covers: arr(obj(['stepId', 'label', 'risk'], { stepId: str(), label: str(), risk: str() })),
    status: en('pending', 'approved', 'rejected', 'expired'),
    requestedAt: dt,
    expiresAt: dt,
  }),
  ApprovalDecision: obj(['decision'], {
    decision: en('approved', 'rejected'),
    comment: str({ maxLength: 2000 }),
  }),
  ReportSummary: obj(['id', 'runId', 'title', 'sectionCount', 'sourceCount', 'createdAt'], {
    id: uuid,
    runId: nullable(uuid, 'The run that saved it; null once that run is deleted.'),
    title: str(),
    sectionCount: int(),
    sourceCount: int(),
    createdAt: dt,
  }),
  Report: obj(
    [
      'id',
      'orgId',
      'runId',
      'automationId',
      'title',
      'sections',
      'sources',
      'resolvedSources',
      'createdAt',
    ],
    {
      id: uuid,
      orgId: str(),
      runId: nullable(uuid, 'The run that saved it; null once that run is deleted.'),
      automationId: nullable(uuid, 'The automation whose run saved it, while the run is there.'),
      title: str(),
      sections: arr(
        obj(['heading', 'body', 'aiGenerated'], {
          heading: str(),
          body: { description: 'Text, a number, a table or a record.' },
          aiGenerated: { ...bool, description: 'Written by an AI task of the run.' },
        }),
      ),
      sources: arr($('SourceRef')),
      resolvedSources: arr($('ResolvedSource'), {
        description: 'The sources resolved for the reader, in the same order.',
      }),
      createdAt: dt,
    },
  ),

  Notification: obj(['id', 'event', 'title', 'subject', 'createdAt'], {
    id: uuid,
    event: str(),
    title: str(),
    subject: obj(['kind', 'id'], { kind: str(), id: str() }),
    link: str(),
    readAt: dt,
    createdAt: dt,
  }),
  NotificationPreference: obj(['event', 'channel', 'enabled'], {
    event: str(),
    channel: en('in-app', 'email'),
    enabled: bool,
  }),
  NotificationPreferences: obj(['preferences'], { preferences: arr($('NotificationPreference')) }),

  Adoption: obj(['repositories'], {
    repositories: arr(
      obj(['repository', 'latestRelease', 'members'], {
        repository: $('Repository'),
        latestRelease: $('Release'),
        members: arr(
          obj(['orgId', 'name', 'forked'], {
            orgId: str(),
            name: str(),
            forked: bool,
            forkedRelease: str(),
            currentRelease: str(),
            releasesBehind: int(),
          }),
        ),
      }),
    ),
  }),
  UpdateRecommendation: obj(['repositoryId', 'releaseId'], {
    repositoryId: uuid,
    releaseId: uuid,
    message: str({ maxLength: 2000 }),
  }),
  SharedMetric: obj(['id', 'orgId', 'label'], {
    id: uuid,
    orgId: str(),
    orgName: str(),
    label: str(),
    values: arr(obj(['asOf', 'value'], { asOf: str(), value: {} })),
    sharedAt: dt,
  }),
  SharedMetricCreate: obj(['brainEntryId', 'label'], {
    brainEntryId: uuid,
    label: str({ maxLength: 200 }),
  }),

  Publisher: obj(['organisation', 'status'], {
    organisation: $('Organisation'),
    status: en('none', 'verified', 'featured', 'suspended'),
    publicRepositories: int(),
  }),
  PublisherStatus: obj(['status'], {
    status: en('none', 'verified', 'featured', 'suspended'),
    reason: str(),
  }),
  TypeStatus: obj(['status'], { status: en('active', 'deprecated') }),
  Usage: obj(['organisations'], {
    period: str(),
    organisations: arr(
      obj(['orgId', 'name', 'aiCostUsd', 'aiCalls', 'runs'], {
        orgId: str(),
        name: str(),
        aiCostUsd: num,
        aiCalls: int(),
        runs: int(),
        limitUsd: num,
      }),
    ),
  }),
  Limits: obj([], { aiMonthlyLimitUsd: num, automationRunsPerDay: int() }),
  AuditEvent: obj(['id', 'actor', 'action', 'resourceKind', 'result', 'at'], {
    id: int(),
    actor: $('Actor'),
    action: str(),
    resourceKind: str(),
    resourceId: str(),
    result: en('allowed', 'denied', 'failed'),
    details: anyObj(),
    at: dt,
  }),
  Health: obj(['status'], { status: { type: 'string', const: 'ok' } }),
};

for (const n of [
  'Organisation',
  'Member',
  'Group',
  'Token',
  'Agent',
  'Repository',
  'Share',
  'Entry',
  'Draft',
  'Version',
  'Release',
  'Contributor',
  'ChangeRequest',
  'Review',
  'Comment',
  'LibraryResult',
  'MissingItem',
  'Relationship',
  'IndustryKnowledge',
  'File',
  'Dataset',
  'DatasetRow',
  'Connector',
  'Connection',
  'Automation',
  'AutomationRecommendation',
  'Run',
  'Approval',
  'Notification',
  'SharedMetric',
  'Publisher',
  'AuditEvent',
  'EntryType',
  'Unit',
  'Industry',
  'Invitation',
  'CaptureSessionSummary',
  'ProposalSummary',
]) {
  schemas[`${n}Page`] = page(n);
}
schemas.ReportPage = page('ReportSummary');

// ---------------------------------------------------------------- operations
// [method, path, operationId, tag, summary, { body, res, status, query, security, media, description, ai }]
// ai: the operation asks a model, so it can also answer 502 AI_OUTPUT_INVALID and 503 AI_NOT_CONNECTED;
// ai: 'output' only 502, for an operation that answers without a model when none is connected.
const Q = {
  cursor: {
    name: 'cursor',
    in: 'query',
    schema: str(),
    description: 'Cursor from the previous page.',
  },
  limit: { name: 'limit', in: 'query', schema: int({ minimum: 1, maximum: 200, default: 50 }) },
  at: {
    name: 'at',
    in: 'query',
    schema: str(),
    description:
      'Which version to read: "main" (default), a version id, a release number such as 1.2, or draft:<draftId>.',
  },
};
const DRAFT_Q = {
  name: 'draftId',
  in: 'query',
  schema: { type: 'string', format: 'uuid' },
  description: 'Write into this draft instead of the main version. Required for AI agents.',
};
const DRAFT_READ_Q = {
  name: 'draftId',
  in: 'query',
  schema: { type: 'string', format: 'uuid' },
  description: 'Read a draft, with its unsaved changes, instead of the main version.',
};
const DRAFT_NOTE =
  'People may write to the main version or a draft. AI agents must name a draft they own; a person then saves it (C7 agents-write-drafts).';
const q = (name, schema, description) => ({
  name,
  in: 'query',
  schema,
  ...(description ? { description } : {}),
});

const ops = [
  [
    'get',
    '/health',
    'getHealth',
    'Platform',
    'Check the service is running',
    { res: 'Health', security: [] },
  ],
  [
    'get',
    '/me',
    'getMe',
    'Identity',
    'The signed-in person and their organisations',
    { res: 'Me' },
  ],

  [
    'get',
    '/organisations',
    'listMyOrganisations',
    'Organisations',
    'Organisations I belong to',
    { res: 'OrganisationPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/organisations',
    'createOrganisation',
    'Organisations',
    'Create an organisation (I become its owner)',
    { body: 'OrganisationCreate', res: 'Organisation', status: 201 },
  ],
  [
    'get',
    '/organisations/{orgId}',
    'getOrganisation',
    'Organisations',
    'Get an organisation',
    {
      description:
        'Returns 404 unless the organisation is visible to the caller (C7 organisation-directory).',
      res: 'Organisation',
    },
  ],
  [
    'patch',
    '/organisations/{orgId}',
    'updateOrganisation',
    'Organisations',
    'Update an organisation',
    { body: 'OrganisationUpdate', res: 'Organisation' },
  ],
  [
    'get',
    '/organisations/{orgId}/members',
    'listMembers',
    'Organisations',
    'List members',
    { res: 'MemberPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'get',
    '/organisations/{orgId}/invitations',
    'listInvitations',
    'Organisations',
    'List pending invitations',
    { res: 'InvitationPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/organisations/{orgId}/invitations',
    'inviteMember',
    'Organisations',
    'Invite someone by email',
    { body: 'InvitationCreate', res: 'Invitation', status: 201 },
  ],
  [
    'patch',
    '/organisations/{orgId}/members/{memberId}',
    'changeMemberRole',
    'Organisations',
    'Change a member role',
    { body: 'RoleChange', res: 'Member' },
  ],
  [
    'delete',
    '/organisations/{orgId}/members/{memberId}',
    'removeMember',
    'Organisations',
    'Remove a member',
    { status: 204 },
  ],
  [
    'get',
    '/organisations/{orgId}/groups',
    'listGroups',
    'Portfolios',
    'Portfolios the organisation owns or belongs to',
    { res: 'GroupPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/organisations/{orgId}/groups',
    'createGroup',
    'Portfolios',
    'Create a portfolio',
    { body: 'GroupCreate', res: 'Group', status: 201 },
  ],
  ['get', '/groups/{groupId}', 'getGroup', 'Portfolios', 'Get a portfolio', { res: 'Group' }],
  [
    'post',
    '/groups/{groupId}/members',
    'inviteGroupMember',
    'Portfolios',
    'Invite an organisation to a portfolio',
    { body: 'GroupInvite', res: 'Group', status: 201 },
  ],
  [
    'delete',
    '/groups/{groupId}/members/{memberOrgId}',
    'removeGroupMember',
    'Portfolios',
    'Remove an organisation, or leave',
    { status: 204 },
  ],
  [
    'post',
    '/groups/{groupId}/response',
    'respondToGroupInvitation',
    'Portfolios',
    'Accept or decline a portfolio invitation',
    { body: 'GroupResponse', res: 'Group' },
  ],

  [
    'get',
    '/organisations/{orgId}/tokens',
    'listTokens',
    'Access',
    'List access tokens',
    { res: 'TokenPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/organisations/{orgId}/tokens',
    'createToken',
    'Access',
    'Create an access token',
    { body: 'TokenCreate', res: 'TokenCreated', status: 201 },
  ],
  [
    'delete',
    '/organisations/{orgId}/tokens/{tokenId}',
    'revokeToken',
    'Access',
    'Revoke an access token',
    { status: 204 },
  ],
  [
    'get',
    '/organisations/{orgId}/agents',
    'listAgents',
    'Access',
    'List AI agents',
    { res: 'AgentPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/organisations/{orgId}/agents',
    'createAgent',
    'Access',
    'Create an AI agent account',
    { body: 'AgentCreate', res: 'Agent', status: 201 },
  ],
  [
    'delete',
    '/organisations/{orgId}/agents/{agentId}',
    'disableAgent',
    'Access',
    'Disable an AI agent and revoke its tokens',
    { status: 204 },
  ],

  [
    'get',
    '/entry-types',
    'listEntryTypes',
    'Platform',
    'List entry types',
    {
      res: 'EntryTypePage',
      query: [q('repositoryKind', en('knowledge', 'brain', 'industry')), Q.cursor, Q.limit],
    },
  ],
  [
    'get',
    '/entry-types/{typeId}/versions/{version}',
    'getEntryType',
    'Platform',
    'Get one entry type version',
    { res: 'EntryType' },
  ],
  [
    'get',
    '/units',
    'listUnits',
    'Platform',
    'List units',
    { res: 'UnitPage', query: [q('dimension', str()), Q.cursor, Q.limit] },
  ],
  [
    'get',
    '/industries',
    'listIndustries',
    'Platform',
    'List industries',
    { res: 'IndustryPage', query: [Q.cursor, Q.limit] },
  ],

  [
    'get',
    '/repositories',
    'listRepositories',
    'Repositories',
    'Repositories my organisation owns',
    {
      res: 'RepositoryPage',
      query: [
        q('orgId', str()),
        q('kind', en('knowledge', 'brain', 'industry')),
        q('forks', bool, 'Only forks, or only originals.'),
        Q.cursor,
        Q.limit,
      ],
    },
  ],
  [
    'post',
    '/repositories',
    'createRepository',
    'Repositories',
    'Create a repository',
    { body: 'RepositoryCreate', res: 'Repository', status: 201 },
  ],
  [
    'get',
    '/repositories/{repositoryId}',
    'getRepository',
    'Repositories',
    'Get a repository',
    { res: 'Repository' },
  ],
  [
    'patch',
    '/repositories/{repositoryId}',
    'updateRepository',
    'Repositories',
    'Update repository settings',
    { body: 'RepositoryUpdate', res: 'Repository' },
  ],
  [
    'put',
    '/repositories/{repositoryId}/visibility',
    'setVisibility',
    'Repositories',
    'Change who can see a repository',
    { body: 'VisibilityChange', res: 'Repository' },
  ],
  [
    'get',
    '/repositories/{repositoryId}/shares',
    'listShares',
    'Repositories',
    'Organisations and portfolios it is shared with',
    { res: 'SharePage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/repositories/{repositoryId}/shares',
    'addShare',
    'Repositories',
    'Share with an organisation or portfolio',
    { body: 'Share', res: 'Share', status: 201 },
  ],
  [
    'delete',
    '/repositories/{repositoryId}/shares/{granteeKind}/{granteeId}',
    'removeShare',
    'Repositories',
    'Stop sharing',
    { status: 204 },
  ],
  [
    'get',
    '/repositories/{repositoryId}/entries',
    'listEntries',
    'Repositories',
    'List entries at a version',
    {
      res: 'EntryPage',
      query: [
        Q.at,
        q('typeId', str()),
        q(
          'withAuthorship',
          bool,
          "Give each entry its authorship (C4), from the version's history.",
        ),
        q(
          'withProvenance',
          bool,
          'Give each entry its basis and its sources resolved for the reader (C4), as getEntry does.',
        ),
        Q.cursor,
        Q.limit,
      ],
    },
  ],
  [
    'get',
    '/repositories/{repositoryId}/entries/{entryId}',
    'getEntry',
    'Repositories',
    'Get an entry at a version, with its author and sources',
    { res: 'Entry', query: [Q.at] },
  ],
  [
    'get',
    '/repositories/{repositoryId}/entries/{entryId}/history',
    'getEntryHistory',
    'History',
    'Versions that changed this entry',
    { res: 'VersionPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'get',
    '/repositories/{repositoryId}/contributors',
    'listContributors',
    'History',
    'Everyone who contributed',
    { res: 'ContributorPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/repositories/{repositoryId}/watch',
    'watchRepository',
    'Notifications',
    'Watch a repository',
    { status: 204 },
  ],
  [
    'delete',
    '/repositories/{repositoryId}/watch',
    'unwatchRepository',
    'Notifications',
    'Stop watching',
    { status: 204 },
  ],

  [
    'get',
    '/repositories/{repositoryId}/drafts',
    'listDrafts',
    'Drafts',
    'List drafts',
    { res: 'DraftPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/repositories/{repositoryId}/drafts',
    'createDraft',
    'Drafts',
    'Start a draft',
    { body: 'DraftCreate', res: 'Draft', status: 201 },
  ],
  [
    'get',
    '/repositories/{repositoryId}/drafts/{draftId}',
    'getDraft',
    'Drafts',
    'Get a draft and its unsaved changes',
    { res: 'Draft' },
  ],
  [
    'delete',
    '/repositories/{repositoryId}/drafts/{draftId}',
    'deleteDraft',
    'Drafts',
    'Discard a draft',
    { status: 204 },
  ],
  [
    'put',
    '/repositories/{repositoryId}/drafts/{draftId}/entries/{entryId}',
    'putDraftEntry',
    'Drafts',
    'Add or change an entry in a draft',
    {
      body: 'EntryInput',
      res: 'Entry',
      description:
        'Validated against the entry type. Invalid data is rejected with VALIDATION_FAILED and an issue per field.',
    },
  ],
  [
    'delete',
    '/repositories/{repositoryId}/drafts/{draftId}/entries/{entryId}',
    'removeDraftEntry',
    'Drafts',
    'Remove an entry in a draft',
    { status: 204 },
  ],
  [
    'post',
    '/repositories/{repositoryId}/drafts/{draftId}/versions',
    'saveVersion',
    'Drafts',
    'Save the draft changes as a version',
    { body: 'SaveVersion', res: 'Version', status: 201 },
  ],
  [
    'post',
    '/repositories/{repositoryId}/drafts/{draftId}/publish',
    'publishDraft',
    'Drafts',
    'Apply a draft to the main version (only when review is off)',
    {
      body: 'PublishDraft',
      bodyOptional: true,
      res: 'Version',
      description:
        'Refused with REVIEW_REQUIRED when the repository requires review, and for agents always. When the main version has moved and changes overlap, the first request is refused with MERGE_CONFLICTS listing the conflicts; send it again with a resolution for each.',
    },
  ],

  [
    'get',
    '/repositories/{repositoryId}/versions',
    'listVersions',
    'History',
    'Version history',
    {
      description:
        'Outside the owning organisation, only release versions are listed (C3 VISIBILITY_RULES).',
      res: 'VersionPage',
      query: [q('ref', str(), 'main (default) or draft:<draftId>.'), Q.cursor, Q.limit],
    },
  ],
  [
    'get',
    '/repositories/{repositoryId}/versions/{versionId}',
    'getVersion',
    'History',
    'Get a version',
    { res: 'Version' },
  ],
  [
    'get',
    '/repositories/{repositoryId}/compare',
    'compareVersions',
    'History',
    'Compare two versions in plain language',
    {
      res: 'Comparison',
      query: [
        { ...q('from', str(), 'Version id, release number or draft:<id>.'), required: true },
        { ...q('to', str()), required: true },
      ],
    },
  ],
  [
    'get',
    '/repositories/{repositoryId}/releases',
    'listReleases',
    'Releases',
    'List releases',
    { res: 'ReleasePage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/repositories/{repositoryId}/releases',
    'createRelease',
    'Releases',
    'Publish a release',
    { body: 'ReleaseCreate', res: 'Release', status: 201 },
  ],
  [
    'get',
    '/repositories/{repositoryId}/releases/{releaseId}',
    'getRelease',
    'Releases',
    'Get a release',
    { res: 'Release' },
  ],

  [
    'post',
    '/repositories/{repositoryId}/forks',
    'forkRepository',
    'Forks',
    'Fork a release into my organisation',
    {
      description:
        'Needs read access to the release and editor rights or higher in the receiving organisation. Copies the release only, not earlier versions.',
      body: 'ForkCreate',
      res: 'Repository',
      status: 201,
    },
  ],
  [
    'get',
    '/repositories/{repositoryId}/source',
    'getForkSource',
    'Forks',
    'Where a fork came from and whether an update is available',
    { res: 'ForkSource' },
  ],
  [
    'post',
    '/repositories/{repositoryId}/updates/preview',
    'previewUpdate',
    'Forks',
    'See what an update from source would change',
    { body: 'UpdatePreviewRequest', res: 'UpdatePreview' },
  ],
  [
    'post',
    '/repositories/{repositoryId}/updates',
    'applyUpdate',
    'Forks',
    'Apply an update with a decision for every change',
    { body: 'UpdateApply', res: 'Version', status: 201 },
  ],

  [
    'get',
    '/repositories/{repositoryId}/change-requests',
    'listChangeRequests',
    'Change requests',
    'List change requests',
    {
      res: 'ChangeRequestPage',
      query: [q('status', en('open', 'merged', 'closed')), Q.cursor, Q.limit],
    },
  ],
  [
    'post',
    '/repositories/{repositoryId}/change-requests',
    'createChangeRequest',
    'Change requests',
    'Propose a draft for review',
    { body: 'ChangeRequestCreate', res: 'ChangeRequest', status: 201 },
  ],
  [
    'get',
    '/repositories/{repositoryId}/change-requests/{number}',
    'getChangeRequest',
    'Change requests',
    'Get a change request',
    { res: 'ChangeRequest' },
  ],
  [
    'patch',
    '/repositories/{repositoryId}/change-requests/{number}',
    'updateChangeRequest',
    'Change requests',
    'Edit title or description',
    { body: 'ChangeRequestUpdate', res: 'ChangeRequest' },
  ],
  [
    'get',
    '/repositories/{repositoryId}/change-requests/{number}/changes',
    'getChangeRequestChanges',
    'Change requests',
    'What the change request changes, and any overlaps',
    { res: 'ChangeRequestChanges' },
  ],
  [
    'get',
    '/repositories/{repositoryId}/change-requests/{number}/reviews',
    'listReviews',
    'Change requests',
    'List reviews',
    { res: 'ReviewPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/repositories/{repositoryId}/change-requests/{number}/reviews',
    'createReview',
    'Change requests',
    'Approve, request changes or comment',
    { body: 'ReviewCreate', res: 'Review', status: 201 },
  ],
  [
    'get',
    '/repositories/{repositoryId}/change-requests/{number}/comments',
    'listComments',
    'Change requests',
    'List comments',
    { res: 'CommentPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/repositories/{repositoryId}/change-requests/{number}/comments',
    'createComment',
    'Change requests',
    'Comment on a change request or one change',
    { body: 'CommentCreate', res: 'Comment', status: 201 },
  ],
  [
    'post',
    '/repositories/{repositoryId}/change-requests/{number}/accept',
    'acceptChangeRequest',
    'Change requests',
    'Accept an approved change request',
    { body: 'AcceptChangeRequest', res: 'Version' },
  ],
  [
    'post',
    '/repositories/{repositoryId}/change-requests/{number}/close',
    'closeChangeRequest',
    'Change requests',
    'Close without accepting',
    { res: 'ChangeRequest' },
  ],
  [
    'post',
    '/repositories/{repositoryId}/contributions/preview',
    'previewContribution',
    'Change requests',
    'Preview exactly what a contribution to the source would send',
    { body: 'ContributionRequest', res: 'ContributionPreview' },
  ],
  [
    'post',
    '/repositories/{repositoryId}/contributions',
    'createContribution',
    'Change requests',
    'Send a knowledge-only contribution to the source',
    { body: 'ContributionRequest', res: 'ChangeRequest', status: 201 },
  ],

  [
    'get',
    '/library',
    'searchLibrary',
    'Library',
    'Search repositories I can see',
    {
      res: 'LibraryResultPage',
      query: [
        q('q', str()),
        q('objective', str()),
        q('industry', str()),
        q('function', str()),
        q('creator', str()),
        q('useCase', str()),
        q('sharedWithMe', bool),
        q(
          'sort',
          en('best-match', 'rating'),
          'best-match (the default): best match first with q, otherwise by name. rating (change request 046): highest average first, then most reviews; playbooks with no review last.',
        ),
        Q.cursor,
        Q.limit,
      ],
    },
  ],
  [
    'get',
    '/library/filters',
    'listLibraryFilters',
    'Library',
    'The choices for each library filter, each with how many repositories the caller can see',
    { res: 'LibraryFilters' },
  ],
  [
    'get',
    '/creators/{orgSlug}',
    'getCreator',
    'Library',
    'An author and their repositories',
    { res: 'Creator' },
  ],
  [
    'get',
    '/repositories/{repositoryId}/export',
    'exportRepository',
    'Exchange',
    'Export a version as plain-text files',
    { media: 'application/zip', query: [Q.at] },
  ],
  [
    'post',
    '/repositories/{repositoryId}/import',
    'importRepository',
    'Exchange',
    'Import plain-text files into a new draft',
    { upload: true, res: 'ImportResult', status: 201 },
  ],

  [
    'get',
    '/organisations/{orgId}/brain',
    'getBrain',
    'Company Brain',
    'The Company Brain',
    { res: 'Brain' },
  ],
  [
    'get',
    '/organisations/{orgId}/brain/missing',
    'listMissingInformation',
    'Company Brain',
    'Information still missing',
    { res: 'MissingItemPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'get',
    '/organisations/{orgId}/brain/relationships',
    'listRelationships',
    'Company Brain',
    'Relationships between company entries',
    { res: 'RelationshipPage', query: [q('entryId', str()), Q.cursor, Q.limit] },
  ],
  [
    'get',
    '/organisations/{orgId}/industry-knowledge',
    'listIndustryKnowledge',
    'Company Brain',
    'Industry knowledge relevant to the company',
    { res: 'IndustryKnowledgePage', query: [q('typeId', str()), Q.cursor, Q.limit] },
  ],

  [
    'post',
    '/organisations/{orgId}/files',
    'uploadFile',
    'Data',
    'Upload a document',
    { upload: true, res: 'File', status: 201 },
  ],
  [
    'get',
    '/organisations/{orgId}/files',
    'listFiles',
    'Data',
    "List the organisation's documents, newest first",
    {
      res: 'FilePage',
      query: [Q.cursor, Q.limit],
      description:
        "Documents uploaded with uploadFile. A dataset's spreadsheets are reached through the dataset.",
    },
  ],
  ['get', '/files/{fileId}', 'getFile', 'Data', 'Get a file', { res: 'File' }],
  [
    'get',
    '/files/{fileId}/content',
    'downloadFile',
    'Data',
    'Download a file',
    { media: 'application/octet-stream' },
  ],
  [
    'get',
    '/organisations/{orgId}/datasets',
    'listDatasets',
    'Data',
    'List datasets',
    { res: 'DatasetPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/organisations/{orgId}/datasets',
    'createDataset',
    'Data',
    'Upload a spreadsheet as a new dataset',
    { upload: 'DatasetUpload', res: 'DatasetVersion', status: 201 },
  ],
  [
    'post',
    '/organisations/{orgId}/datasets/preview',
    'previewDataset',
    'Data',
    'Read a spreadsheet and suggest its columns, without storing it',
    { upload: true, res: 'DatasetPreview' },
  ],
  ['get', '/datasets/{datasetId}', 'getDataset', 'Data', 'Get a dataset', { res: 'Dataset' }],
  [
    'post',
    '/datasets/{datasetId}/versions',
    'uploadDatasetVersion',
    'Data',
    'Upload a new version of a dataset',
    {
      upload: 'DatasetVersionUpload',
      res: 'DatasetVersion',
      status: 201,
      description:
        'The dataset keeps its name and description; only the file and, optionally, its columns are sent.',
    },
  ],
  [
    'get',
    '/datasets/{datasetId}/versions/{version}',
    'getDatasetVersion',
    'Data',
    'Get a dataset version and its validation result',
    { res: 'DatasetVersion' },
  ],
  [
    'get',
    '/datasets/{datasetId}/versions/{version}/rows',
    'listDatasetRows',
    'Data',
    'Read rows',
    { res: 'DatasetRowPage', query: [Q.cursor, Q.limit] },
  ],

  [
    'get',
    '/connectors',
    'listConnectors',
    'Connections',
    'The app catalogue',
    { res: 'ConnectorPage', query: [q('category', str()), Q.cursor, Q.limit] },
  ],
  [
    'get',
    '/organisations/{orgId}/connections',
    'listConnections',
    'Connections',
    'Connected apps',
    { res: 'ConnectionPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/organisations/{orgId}/connections',
    'createConnection',
    'Connections',
    'Connect an app',
    { body: 'ConnectionCreate', res: 'ConnectionCreated', status: 201 },
  ],
  [
    'get',
    '/connections/{connectionId}',
    'getConnection',
    'Connections',
    'Get a connected app',
    { res: 'Connection' },
  ],
  [
    'patch',
    '/connections/{connectionId}',
    'updateConnection',
    'Connections',
    'Rename or change what automations may do',
    { body: 'ConnectionUpdate', res: 'Connection' },
  ],
  [
    'post',
    '/connections/{connectionId}/test',
    'testConnection',
    'Connections',
    'Check the connection works',
    { res: 'ConnectionTest' },
  ],
  [
    'delete',
    '/connections/{connectionId}',
    'disconnectConnection',
    'Connections',
    'Disconnect and delete stored credentials',
    { status: 204 },
  ],
  [
    'get',
    '/connections/oauth/callback',
    'completeOAuth',
    'Connections',
    'Return point after signing in to an app',
    {
      media: 'text/html',
      resDescription: 'Connected, or why not, as a page',
      description:
        'The browser arrives here from the app. Every ordinary outcome is a page in plain words with a link back to connected apps: connected; the sign-in was cancelled or refused; the sign-in link was used already or has expired; or the person is not signed in to the Hub. Only an address without a state is refused as data (VALIDATION_FAILED). Anything else the app adds to the address is read only where its definition names it as an account value "from callback" (change request 041).',
      errors: ['422', '500'],
      query: [{ ...q('state', str()), required: true }, q('code', str()), q('error', str())],
      security: [],
    },
  ],

  [
    'get',
    '/repositories/{repositoryId}/review-summary',
    'getReviewSummary',
    'Reviews',
    'How the companies that use a playbook rate it',
    {
      res: 'ReviewSummary',
      description:
        'Change request 046. The number of visible reviews, the average, how many gave each number of stars, the caller’s company’s own review (hidden or not) and whether it may write one: only a company with its own fork of the playbook, by a member who may fork.',
    },
  ],
  [
    'get',
    '/repositories/{repositoryId}/reviews',
    'listPlaybookReviews',
    'Reviews',
    'Reviews of a playbook, newest first',
    {
      res: 'PlaybookReviewPage',
      query: [q('rating', int({ minimum: 1, maximum: 5 })), Q.cursor, Q.limit],
      description:
        'Change request 046. Every review anyone who can see the playbook may read, each with the publisher’s reply. Hidden reviews appear only to the company that wrote them and to operators.',
    },
  ],
  [
    'put',
    '/repositories/{repositoryId}/reviews/mine',
    'saveMyReview',
    'Reviews',
    'Write or change your company’s review',
    {
      body: 'ReviewInput',
      res: 'PlaybookReview',
      description:
        'Change request 046. One review per company: this writes it or replaces it, about the release the company’s fork is on. Only a company with its own fork; FORBIDDEN for a viewer or an AI agent. A review of a playbook that is a fork, has no release or is the caller’s own is VALIDATION_FAILED.',
    },
  ],
  [
    'delete',
    '/repositories/{repositoryId}/reviews/mine',
    'deleteMyReview',
    'Reviews',
    'Remove your company’s review',
    { status: 204, description: 'Change request 046. Its reply goes with it.' },
  ],
  [
    'put',
    '/repositories/{repositoryId}/reviews/{reviewId}/reply',
    'replyToReview',
    'Reviews',
    'Reply to a review of your playbook',
    {
      body: 'ReviewReplyInput',
      res: 'PlaybookReview',
      description:
        'Change request 046. The publisher’s one public reply under a review: this writes it or replaces it.',
    },
  ],
  [
    'delete',
    '/repositories/{repositoryId}/reviews/{reviewId}/reply',
    'deleteReviewReply',
    'Reviews',
    'Remove your reply to a review',
    { status: 204, description: 'Change request 046.' },
  ],
  [
    'put',
    '/repositories/{repositoryId}/reviews/{reviewId}/hidden',
    'hideReview',
    'Reviews',
    'Hide a review that breaks the rules',
    {
      body: 'ReviewHideInput',
      res: 'PlaybookReview',
      description:
        'Change request 046. Operators only. The review is left out of every list and count, except for the company that wrote it, which sees the reason.',
    },
  ],
  [
    'delete',
    '/repositories/{repositoryId}/reviews/{reviewId}/hidden',
    'showReview',
    'Reviews',
    'Show a hidden review again',
    { res: 'PlaybookReview', description: 'Change request 046. Operators only.' },
  ],
  [
    'get',
    '/organisations/{orgId}/opportunities',
    'scanOpportunities',
    'Opportunities',
    'Which playbooks fit the company',
    {
      res: 'OpportunitySummaryPage',
      query: [q('fit', en('strong', 'partial', 'low')), Q.cursor, Q.limit],
      description:
        'Change request 043. The latest release of every playbook the company can see in the Library, apart from its own organisation’s, at most 200, best fit first. Read from what the Hub knows about the company (the Company Brain, dataset columns and units, connected apps’ read tools), never dataset rows or calls to apps. Rule-based, with no AI. Nothing is stored, and no publisher or other organisation learns of it.',
    },
  ],
  [
    'get',
    '/organisations/{orgId}/opportunities/{repositoryId}',
    'getOpportunity',
    'Opportunities',
    'How one playbook fits the company',
    {
      res: 'Opportunity',
      description:
        'Change request 043. Each data requirement with the company data that best matches it and why, or what is missing and where companies usually find it.',
    },
  ],
  [
    'post',
    '/organisations/{orgId}/opportunities/{repositoryId}/explanation',
    'explainOpportunity',
    'Opportunities',
    'Ask AI why a playbook fits or not',
    {
      res: 'OpportunityExplanation',
      ai: true,
      description:
        'Change request 043. At most three statements, each citing the playbook’s or the company’s own entries; statements citing nothing usable are dropped. AI_NOT_CONNECTED (503) without a model: the rule-based fit stands on its own.',
    },
  ],
  [
    'get',
    '/repositories/{repositoryId}/adaptation/suggested-links',
    'listSuggestedLinks',
    'Adaptation',
    'Company data that matches each requirement not yet linked',
    {
      res: 'SuggestedLinkPage',
      query: [Q.cursor, Q.limit],
      description:
        'Change request 043. For a fork: each data requirement with no usable link and the company data the opportunity scan matches to it, ready to link with linkRequirement. Inside the forking organisation only.',
    },
  ],
  [
    'get',
    '/repositories/{repositoryId}/adaptation',
    'getAdaptation',
    'Adaptation',
    'What the playbook needs, what is linked and what is missing',
    {
      res: 'Adaptation',
      query: [DRAFT_READ_Q],
      description:
        'Reads the main version, or with draftId a draft with its unsaved changes, so an agent sees which gaps its draft closes. Inside the forking organisation only.',
    },
  ],
  [
    'put',
    '/repositories/{repositoryId}/adaptation/links/{requirementId}',
    'linkRequirement',
    'Adaptation',
    'Link a requirement to company data',
    { description: DRAFT_NOTE, query: [DRAFT_Q], body: 'RequirementLink', res: 'Entry' },
  ],
  [
    'delete',
    '/repositories/{repositoryId}/adaptation/links/{requirementId}',
    'unlinkRequirement',
    'Adaptation',
    'Remove a data link',
    { description: DRAFT_NOTE, query: [DRAFT_Q], status: 204 },
  ],
  [
    'post',
    '/repositories/{repositoryId}/adaptation/proposals',
    'proposeCustomisations',
    'Adaptation',
    'Ask AI to propose customisations as a change request',
    {
      body: 'ProposalRequest',
      res: 'CustomisationProposal',
      status: 201,
      ai: true,
      description:
        'Answers with the change request and the customisations it holds, each with its basis and sources. Nothing reaches the main version until another person approves and someone accepts it. Without AI this is AI_NOT_CONNECTED (503): adapt the fork by hand with linkRequirement and setParameterValue.',
    },
  ],
  [
    'put',
    '/repositories/{repositoryId}/adaptation/parameters/{parameterId}',
    'setParameterValue',
    'Adaptation',
    "Choose the company's value for a playbook parameter",
    {
      body: 'ParameterValueInput',
      res: 'Entry',
      description: `${DRAFT_NOTE} The setting (hub.parameter-value, company-private) replaces the parameter's setting if it has one. A person's value rests on their statement (verified-fact); an agent's is an assumption until a person saves it. A fork that requires review is changed only in drafts (REVIEW_REQUIRED).`,
    },
  ],
  [
    'delete',
    '/repositories/{repositoryId}/adaptation/parameters/{parameterId}',
    'clearParameterValue',
    'Adaptation',
    "Clear the company's setting for a parameter",
    {
      description: `${DRAFT_NOTE} The playbook's suggestion applies again. NOT_FOUND when the parameter has no setting.`,
      query: [DRAFT_Q],
      status: 204,
    },
  ],
  [
    'post',
    '/repositories/{repositoryId}/change-requests/{number}/customisations/{entryId}/decline',
    'declineCustomisation',
    'Adaptation',
    'Decline one customisation proposed by AI',
    {
      res: 'CustomisationDeclined',
      description:
        'Takes one customisation out of an open proposal: the entry goes back to how it was where the change request started, with the record kept there, or a new setting is removed; the proposal is saved. Only the person who asked for the proposal (it is their draft).',
    },
  ],

  [
    'get',
    '/repositories/{repositoryId}/capture-sessions',
    'listCaptureSessions',
    'Authoring',
    'List the capture interviews of a playbook',
    {
      res: 'CaptureSessionSummaryPage',
      query: [Q.cursor, Q.limit],
      description:
        'Newest first, with answer and document counts. Source material stays in its organisation, so readers outside it get none.',
    },
  ],
  [
    'post',
    '/repositories/{repositoryId}/capture-sessions',
    'createCaptureSession',
    'Authoring',
    'Start capturing expertise',
    { res: 'CaptureSession', status: 201 },
  ],
  [
    'get',
    '/capture-sessions/{sessionId}',
    'getCaptureSession',
    'Authoring',
    'Questions, answers and materials',
    { res: 'CaptureSession' },
  ],
  [
    'post',
    '/capture-sessions/{sessionId}/answers',
    'answerCaptureQuestion',
    'Authoring',
    'Answer a question',
    { body: 'CaptureAnswer', res: 'CaptureSession', status: 201 },
  ],
  [
    'post',
    '/capture-sessions/{sessionId}/materials',
    'addCaptureMaterial',
    'Authoring',
    'Add an uploaded document',
    { body: 'CaptureMaterial', res: 'CaptureSession', status: 201 },
  ],
  [
    'post',
    '/capture-sessions/{sessionId}/extract',
    'extractProposals',
    'Authoring',
    'Organise answers and documents into proposed entries',
    {
      res: 'Proposal',
      status: 201,
      ai: true,
      description:
        'Every proposed entry cites the answer or document it came from; entries that cite nothing are marked as suggestions and left out unless accepted. Nothing reaches the repository until the person accepts entries and publishes the draft. Without AI this is AI_NOT_CONNECTED (503): write the entries by hand with writeProposalItem.',
    },
  ],
  [
    'get',
    '/capture-sessions/{sessionId}/proposals',
    'listProposals',
    'Authoring',
    'List the proposals of an interview',
    {
      res: 'ProposalSummaryPage',
      query: [Q.cursor, Q.limit],
      description: 'Newest first, entries written by hand included, with counts.',
    },
  ],
  [
    'get',
    '/capture-sessions/{sessionId}/proposals/{proposalId}',
    'getProposal',
    'Authoring',
    'Get proposed entries',
    { res: 'Proposal' },
  ],
  [
    'patch',
    '/capture-sessions/{sessionId}/proposals/{proposalId}/items/{itemId}',
    'decideProposalItem',
    'Authoring',
    'Accept, edit or reject a proposed entry',
    { body: 'ProposalItemDecision', res: 'Proposal' },
  ],
  [
    'post',
    '/capture-sessions/{sessionId}/proposals/{proposalId}/accept-cited',
    'acceptCitedItems',
    'Authoring',
    'Accept every proposed entry that cites the material',
    {
      res: 'Proposal',
      description:
        'Accepts every pending item that cites the material. Suggestions that cite nothing, and items that need editing first, stay pending.',
    },
  ],
  [
    'post',
    '/capture-sessions/{sessionId}/written-entries',
    'writeProposalItem',
    'Authoring',
    'Add an entry written by hand beside the answers',
    {
      body: 'WrittenEntry',
      res: 'Proposal',
      status: 201,
      description:
        "The path that works with no AI. The entry is checked against its type and kept as accepted in the interview's hand-written list; createDraftFromProposal puts it into the draft.",
    },
  ],
  [
    'post',
    '/capture-sessions/{sessionId}/proposals/{proposalId}/draft',
    'createDraftFromProposal',
    'Authoring',
    'Put accepted entries into a draft',
    {
      res: 'DraftWithEntries',
      status: 201,
      description:
        "Only accepted and edited entries go in, never pending or rejected ones. Uses the interview's draft while it exists, otherwise a new one; the draft reaches the repository only when the person saves and publishes it.",
    },
  ],

  [
    'post',
    '/answers',
    'askQuestion',
    'Answers',
    'Ask a question; every statement in the answer cites its source',
    {
      body: 'AnswerRequest',
      res: 'Answer',
      ai: 'output',
      description:
        'With a model, every statement cites the entries it rests on and statements citing nothing are dropped. Without one, and for an access token without the write scope (asking a model is ai.use), the answer is the matching entries themselves with their links, and the model is not asked: so this never answers 503. AI_OUTPUT_INVALID (502) when the model answers twice in the wrong format.',
    },
  ],
  [
    'get',
    '/answers/{answerId}',
    'getAnswer',
    'Answers',
    'An answer asked earlier, its sources resolved now',
    {
      res: 'Answer',
      description:
        'Only the person who asked it (anyone else gets NOT_FOUND). A source the reader can no longer open shows only its label.',
    },
  ],

  [
    'get',
    '/organisations/{orgId}/automations',
    'listAutomations',
    'Automations',
    'List automations',
    { res: 'AutomationPage', query: [q('state', str()), Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/organisations/{orgId}/automations',
    'createAutomation',
    'Automations',
    'Create a draft automation',
    { body: 'AutomationCreate', res: 'Automation', status: 201 },
  ],
  [
    'post',
    '/organisations/{orgId}/automations/generate',
    'generateAutomation',
    'Automations',
    'Generate a draft automation from a recipe or a description',
    {
      body: 'AutomationGenerate',
      res: 'AutomationGenerated',
      status: 201,
      ai: true,
      description:
        'A recipe with a workflow template whose data requirements are all linked is built directly from the data links, without AI (VALIDATION_FAILED naming each requirement not linked). A description, or a recipe with no template, is proposed by AI: AI_NOT_CONNECTED (503) without a model, AI_OUTPUT_INVALID (502) when the proposal fails the C5 safety rules (details.issues, each with its rule) or the output format. Nothing is saved unless the proposal passes; it arrives as a draft.',
    },
  ],
  [
    'get',
    '/organisations/{orgId}/automations/recommendations',
    'listAutomationRecommendations',
    'Automations',
    'Automations the company data makes possible',
    {
      res: 'AutomationRecommendationPage',
      query: [q('forkRepositoryId', uuid), Q.cursor, Q.limit],
    },
  ],
  [
    'get',
    '/organisations/{orgId}/automations/progress',
    'listAutomationProgress',
    'Automations',
    'How each automation is doing',
    {
      res: 'AutomationProgressPage',
      query: [
        q(
          'days',
          { type: 'integer', enum: [7, 30, 90], default: 30 },
          'The period, in days. Test runs are never counted.',
        ),
        Q.cursor,
        Q.limit,
      ],
      description:
        'Change request 042. Every automation of the organisation: its live runs over the period by outcome, its last run, when its schedule next starts one, and its goal with how far along it is.',
    },
  ],
  [
    'get',
    '/automations/{automationId}',
    'getAutomation',
    'Automations',
    'Get an automation',
    { res: 'Automation' },
  ],
  [
    'patch',
    '/automations/{automationId}',
    'updateAutomation',
    'Automations',
    'Change the name or description (the workflow, test run and approval stand)',
    {
      body: 'AutomationUpdate',
      res: 'Automation',
      description:
        'Change request 039. Saved as a new version of the automation entry. The workflow is not changed, so the automation keeps its state, test run and approval; the person who made the change cannot approve it later. A retired automation answers AUTOMATION_NOT_APPROVED (409).',
    },
  ],
  [
    'get',
    '/automations/{automationId}/progress',
    'getAutomationProgress',
    'Automations',
    'How an automation is doing',
    {
      res: 'AutomationProgress',
      query: [
        q(
          'days',
          { type: 'integer', enum: [7, 30, 90], default: 30 },
          'The period, in days. Test runs are never counted.',
        ),
      ],
      description:
        'Change request 042. What its live runs did over the period (emails, notices, reports, app actions, AI tasks, approvals decided), the commonest failures, each number a top-level step works out (one point per run, a day each beyond 200 runs), and the goal.',
    },
  ],
  [
    'put',
    '/automations/{automationId}/goal',
    'setAutomationGoal',
    'Automations',
    'Set the goal for one of its numbers',
    {
      body: 'AutomationGoalSet',
      res: 'AutomationGoal',
      description:
        'Change request 042. One goal per automation; setting it again replaces it. It is never part of the workflow: the automation keeps its state, test run and approval. VALIDATION_FAILED when the step is not a top-level step of the workflow as it stands.',
    },
  ],
  [
    'delete',
    '/automations/{automationId}/goal',
    'clearAutomationGoal',
    'Automations',
    'Remove the goal',
    { status: 204 },
  ],
  [
    'put',
    '/automations/{automationId}/spec',
    'updateAutomationSpec',
    'Automations',
    'Edit the workflow (returns it to draft)',
    { body: 'SpecUpdate', res: 'Automation' },
  ],
  [
    'get',
    '/automations/{automationId}/explanation',
    'explainAutomation',
    'Automations',
    'Plain-language explanation of each step',
    { res: 'Explanation' },
  ],
  [
    'post',
    '/automations/{automationId}/validate',
    'validateAutomation',
    'Automations',
    'Check the workflow against the safety rules',
    { res: 'ValidationResult' },
  ],
  [
    'post',
    '/automations/{automationId}/test-runs',
    'testRunAutomation',
    'Automations',
    'Run a test with side effects simulated',
    { body: 'RunRequest', res: 'Run', status: 201 },
  ],
  [
    'post',
    '/automations/{automationId}/approve',
    'approveAutomation',
    'Automations',
    'Approve the tested version',
    { res: 'Automation' },
  ],
  [
    'post',
    '/automations/{automationId}/activate',
    'activateAutomation',
    'Automations',
    'Turn on an approved automation',
    { res: 'Automation' },
  ],
  [
    'post',
    '/automations/{automationId}/pause',
    'pauseAutomation',
    'Automations',
    'Pause',
    { res: 'Automation' },
  ],
  [
    'post',
    '/automations/{automationId}/retire',
    'retireAutomation',
    'Automations',
    'Retire permanently',
    { res: 'Automation' },
  ],
  [
    'post',
    '/automations/{automationId}/runs',
    'runAutomation',
    'Automations',
    'Start a live run now (active automations only)',
    { body: 'RunRequest', res: 'Run', status: 201 },
  ],
  [
    'get',
    '/automations/{automationId}/runs',
    'listRuns',
    'Automations',
    'Run history',
    { res: 'RunPage', query: [q('mode', en('live', 'test')), Q.cursor, Q.limit] },
  ],
  [
    'get',
    '/runs/{runId}',
    'getRun',
    'Automations',
    'A run with every step, input, output and decision',
    { res: 'Run' },
  ],
  ['post', '/runs/{runId}/cancel', 'cancelRun', 'Automations', 'Cancel a run', { res: 'Run' }],
  [
    'get',
    '/organisations/{orgId}/approvals',
    'listPendingApprovals',
    'Automations',
    'Approvals waiting for me',
    { res: 'ApprovalPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/approvals/{approvalId}/decision',
    'decideApproval',
    'Automations',
    'Approve or reject a step',
    { body: 'ApprovalDecision', res: 'Approval' },
  ],
  [
    'post',
    '/organisations/{orgId}/automations/pause',
    'pauseOrganisationAutomations',
    'Automations',
    "Turn on the organisation's pause switch: no live run starts, runs under way stop before their next step",
    {
      res: 'AutomationsPause',
      description:
        'Owners and admins only (automation.pause-all). Each automation keeps its own state, so resuming leaves every automation as it was.',
    },
  ],
  [
    'post',
    '/organisations/{orgId}/automations/resume',
    'resumeOrganisationAutomations',
    'Automations',
    "Turn off the organisation's pause switch",
    {
      res: 'AutomationsPause',
      description:
        'Owners and admins only (automation.pause-all). Automations that were switched on run again; paused ones stay paused.',
    },
  ],
  [
    'get',
    '/reports',
    'listReports',
    'Automations',
    "Reports saved by my organisation's automation runs, newest first",
    {
      res: 'ReportPage',
      query: [q('runId', uuid, 'Only the reports of this run.'), Q.cursor, Q.limit],
    },
  ],
  [
    'get',
    '/reports/{reportId}',
    'getReport',
    'Automations',
    'A report with its sections, marked where AI wrote them, and its sources',
    { res: 'Report' },
  ],

  [
    'get',
    '/notifications',
    'listNotifications',
    'Notifications',
    'My inbox',
    { res: 'NotificationPage', query: [q('unread', bool), Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/notifications/{notificationId}/read',
    'markNotificationRead',
    'Notifications',
    'Mark as read',
    { status: 204 },
  ],
  [
    'get',
    '/notification-preferences',
    'getNotificationPreferences',
    'Notifications',
    'My notification settings',
    { res: 'NotificationPreferences' },
  ],
  [
    'put',
    '/notification-preferences',
    'updateNotificationPreferences',
    'Notifications',
    'Change notification settings',
    { body: 'NotificationPreferences', res: 'NotificationPreferences' },
  ],

  [
    'get',
    '/groups/{groupId}/adoption',
    'getPortfolioAdoption',
    'Portfolios',
    'Which members forked which release',
    { res: 'Adoption' },
  ],
  [
    'get',
    '/groups/{groupId}/library',
    'listPortfolioLibrary',
    'Portfolios',
    'Repositories the portfolio shares',
    {
      res: 'RepositoryPage',
      query: [Q.cursor, Q.limit],
      description:
        "The owner organisation's repositories shared with the portfolio, by name, each with its latest release when it has one. For the owner and the portfolio's active members; for anyone else, including a member that left or was removed, the portfolio is NOT_FOUND.",
    },
  ],
  [
    'post',
    '/groups/{groupId}/recommendations',
    'recommendUpdate',
    'Portfolios',
    'Recommend a release to members',
    { body: 'UpdateRecommendation', res: 'UpdateRecommendation', status: 201 },
  ],
  [
    'get',
    '/groups/{groupId}/shared-metrics',
    'listSharedMetrics',
    'Portfolios',
    'Metrics members chose to share',
    { res: 'SharedMetricPage', query: [Q.cursor, Q.limit] },
  ],
  [
    'post',
    '/groups/{groupId}/shared-metrics',
    'shareMetric',
    'Portfolios',
    'Share a metric with the portfolio owner',
    { body: 'SharedMetricCreate', res: 'SharedMetric', status: 201 },
  ],
  [
    'delete',
    '/groups/{groupId}/shared-metrics/{sharedMetricId}',
    'revokeSharedMetric',
    'Portfolios',
    'Stop sharing a metric',
    { status: 204 },
  ],

  [
    'get',
    '/organisations/{orgId}/audit',
    'queryAuditLog',
    'Organisations',
    'Audit log for my organisation',
    { res: 'AuditEventPage', query: [q('action', str()), q('since', dt), Q.cursor, Q.limit] },
  ],

  [
    'get',
    '/operators/publishers',
    'listPublishers',
    'Operators',
    'Publishers',
    { res: 'PublisherPage', query: [q('status', str()), Q.cursor, Q.limit] },
  ],
  [
    'put',
    '/operators/publishers/{orgId}/status',
    'setPublisherStatus',
    'Operators',
    'Verify, feature or suspend a publisher',
    { body: 'PublisherStatus', res: 'Publisher' },
  ],
  [
    'post',
    '/operators/entry-types',
    'publishEntryType',
    'Operators',
    'Publish a new entry type or type version',
    { body: 'EntryType', res: 'EntryType', status: 201 },
  ],
  [
    'put',
    '/operators/entry-types/{typeId}/versions/{version}/status',
    'setEntryTypeStatus',
    'Operators',
    'Deprecate or restore a type version',
    { body: 'TypeStatus', res: 'EntryType' },
  ],
  [
    'post',
    '/operators/units',
    'addUnit',
    'Operators',
    'Add a unit',
    { body: 'UnitCreate', res: 'Unit', status: 201 },
  ],
  [
    'put',
    '/operators/industries/{code}',
    'upsertIndustry',
    'Operators',
    'Add or change an industry',
    { body: 'IndustryUpsert', res: 'Industry' },
  ],
  [
    'post',
    '/operators/connector-definitions',
    'publishConnectorDefinition',
    'Operators',
    'Publish a connector definition',
    { body: 'Connector', res: 'Connector', status: 201 },
  ],
  [
    'get',
    '/operators/usage',
    'getUsage',
    'Operators',
    'AI and automation usage by organisation',
    { res: 'Usage', query: [q('period', str({ pattern: '^\\d{4}-\\d{2}$' }))] },
  ],
  [
    'put',
    '/operators/organisations/{orgId}/limits',
    'setLimits',
    'Operators',
    'Set usage limits for an organisation',
    { body: 'Limits', res: 'Limits' },
  ],
  [
    'get',
    '/operators/audit',
    'queryPlatformAudit',
    'Operators',
    'Platform-level audit log',
    { res: 'AuditEventPage', query: [q('action', str()), q('since', dt), Q.cursor, Q.limit] },
  ],
];

const TAGS = {
  Platform: 'Health, entry types, units and industries.',
  Identity: 'The signed-in person.',
  Organisations: 'Organisations, members, invitations and audit.',
  Portfolios: 'Groups of organisations that share repositories, adoption and shared metrics.',
  Access: 'Access tokens and AI agent accounts.',
  Repositories: 'Repositories, sharing and entries.',
  Drafts: 'Working copies and saving versions.',
  History: 'Versions, compare and contributors.',
  Releases: 'Numbered releases.',
  Forks: 'Forking and updates from source.',
  'Change requests': 'Proposed changes, reviews, comments and contributions.',
  Library: 'Discovery.',
  Exchange: 'Export and import as plain-text files.',
  'Company Brain': 'The company private context.',
  Data: 'Documents and datasets.',
  Connections: 'Connected apps.',
  Adaptation: 'Fitting a forked playbook to the company.',
  Authoring: 'Capturing expertise with AI help.',
  Answers: 'Questions answered with cited sources.',
  Opportunities: 'Which playbooks fit the company, worked out from what the Hub knows about it.',
  Reviews: 'Ratings and reviews of playbooks by the companies that use them.',
  Automations: 'Automations, runs and approvals.',
  Notifications: 'Inbox and preferences.',
  Operators: 'Platform administration by Hub staff.',
};

const paramSchema = (name) => {
  if (['number', 'version'].includes(name)) return int({ minimum: 1 });
  if (
    [
      'orgId',
      'memberId',
      'groupId',
      'memberOrgId',
      'tokenId',
      'agentId',
      'typeId',
      'orgSlug',
      'granteeId',
      'code',
    ].includes(name)
  )
    return str();
  if (name === 'granteeKind') return en('organisation', 'group');
  // Version ids are 64-character hashes, and versions can be named (point 4): change request 018.
  if (name === 'versionId')
    return str({ description: 'A version id, main, a release number or draft:<id>.' });
  return uuid;
};

const paths = {};
for (const [method, path, operationId, tag, summary, o = {}] of ops) {
  const pathParams = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  const op = { operationId, tags: [tag], summary };
  if (o.description) op.description = o.description;
  const parameters = [
    ...pathParams.map((n) => ({ name: n, in: 'path', required: true, schema: paramSchema(n) })),
    ...(o.query ?? []),
  ];
  if (parameters.length) op.parameters = parameters;
  if (o.body)
    op.requestBody = {
      required: !o.bodyOptional,
      content: { 'application/json': { schema: $(o.body) } },
    };
  if (o.upload)
    op.requestBody = {
      required: true,
      content: {
        'multipart/form-data': { schema: $(o.upload === true ? 'Upload' : o.upload) },
      },
    };
  const status = String(o.status ?? 200);
  const responses = {};
  if (o.media) {
    responses[status] = {
      description: o.resDescription ?? 'OK',
      content: { [o.media]: { schema: { type: 'string', format: 'binary' } } },
    };
  } else if (o.res) {
    responses[status] = {
      description: status === '201' ? 'Created' : 'OK',
      content: { 'application/json': { schema: $(o.res) } },
    };
  } else {
    responses[status] = { description: 'Done' };
  }
  for (const r of o.errors ??
    (o.security && o.security.length === 0 ? ['400', '500'] : ['400', '401', '404', '500']))
    responses[r] = { $ref: `#/components/responses/E${r}` };
  if (method !== 'get' && !(o.security && o.security.length === 0)) {
    responses['403'] = { $ref: '#/components/responses/E403' };
    responses['409'] = { $ref: '#/components/responses/E409' };
  }
  if (o.body || o.upload) {
    // The request itself is too large to read (1.10.0): 1 MB of JSON, 26 MB for a file upload.
    responses['413'] = { $ref: '#/components/responses/E413' };
    responses['422'] = { $ref: '#/components/responses/E422' };
  }
  responses['429'] = { $ref: '#/components/responses/E429' };
  if (o.ai) {
    responses['502'] = { $ref: '#/components/responses/E502' };
    // ai: 'output' for an operation with a manual path of its own when no model is connected.
    if (o.ai !== 'output') responses['503'] = { $ref: '#/components/responses/E503' };
  }
  op.responses = responses;
  if (o.security) op.security = o.security;
  paths[path] ??= {};
  if (paths[path][method]) throw new Error(`duplicate ${method} ${path}`);
  paths[path][method] = op;
}

const errorResponse = (description) => ({
  description,
  content: { 'application/json': { schema: $('Error') } },
});

const doc = {
  openapi: '3.1.0',
  info: {
    title: 'The Hub API',
    version: '1.15.0',
    description:
      'C9. Every operation calls the same core service as the screens, with the same permission and review rules. People sign in with a session cookie; programs and AI agents use an access token. Reading something you cannot see returns 404, not 403. Errors always use the Error shape with a code from C10.',
    license: { name: 'Proprietary', url: 'https://hub.local/terms' },
  },
  servers: [{ url: '/api/v1', description: 'Same origin as the web app' }],
  security: [{ bearerToken: [] }, { sessionCookie: [] }],
  tags: Object.entries(TAGS).map(([name, description]) => ({ name, description })),
  paths,
  components: {
    securitySchemes: {
      bearerToken: {
        type: 'http',
        scheme: 'bearer',
        description: 'An access token from Settings, AI tools and access.',
      },
      sessionCookie: { type: 'apiKey', in: 'cookie', name: 'better-auth.session_token' },
    },
    responses: {
      E400: errorResponse('The request is malformed.'),
      E401: errorResponse('Not signed in (UNAUTHENTICATED).'),
      E403: errorResponse(
        'Visible but not allowed (FORBIDDEN, AGENT_NOT_ALLOWED, SELF_APPROVAL_NOT_ALLOWED, EXPORT_DISABLED, TOOL_NOT_PERMITTED).',
      ),
      E404: errorResponse('Not found, or not visible to you (NOT_FOUND).'),
      E409: errorResponse(
        'The current state does not allow this (CONFLICT_STALE, MERGE_CONFLICTS, REVIEW_REQUIRED, AUTOMATION_NOT_APPROVED and others).',
      ),
      E413: errorResponse(
        'The request body, or the file in it, is too large (FILE_TOO_LARGE). The API reads at most 1 MB of JSON and 26 MB for a file upload.',
      ),
      E422: errorResponse('Validation failed (VALIDATION_FAILED with an issue per field).'),
      E429: errorResponse(
        'Rate or usage limit reached (RATE_LIMITED, LIMIT_REACHED, AI_LIMIT_REACHED).',
      ),
      E500: errorResponse('Unexpected error (INTERNAL).'),
      E502: errorResponse(
        'The AI did not give a usable answer, after one retry (AI_OUTPUT_INVALID). Nothing was changed.',
      ),
      E503: errorResponse('AI is not connected (AI_NOT_CONNECTED). Use the manual path.'),
    },
    schemas,
  },
};

// ---------------------------------------------------------------- MCP tools
const tools = [
  [
    'search_library',
    'searchLibrary',
    'read',
    'Search repositories the user can see by text, objective, industry, function, creator or use case.',
  ],
  [
    'get_repository',
    'getRepository',
    'read',
    'Get a repository: what it is for, its owner, latest release and settings.',
  ],
  [
    'list_entries',
    'listEntries',
    'read',
    'List the entries of a repository at a version (default: latest). Also reads the Company Brain.',
  ],
  ['get_entry', 'getEntry', 'read', 'Get one entry with its author.'],
  ['list_versions', 'listVersions', 'read', 'Version history of a repository.'],
  [
    'compare_versions',
    'compareVersions',
    'read',
    'What changed between two versions, in plain language.',
  ],
  ['list_releases', 'listReleases', 'read', 'Numbered releases of a repository.'],
  ['list_entry_types', 'listEntryTypes', 'read', 'Entry types available, with their fields.'],
  [
    'get_entry_type',
    'getEntryType',
    'read',
    'One entry type version with its fields, for writing valid entries.',
  ],
  ['list_units', 'listUnits', 'read', 'Units that quantities may use.'],
  ['list_industries', 'listIndustries', 'read', 'The industry list.'],
  [
    'fork_repository',
    'forkRepository',
    'write',
    "Fork a release into the user's organisation. Requires accepting the licence.",
  ],
  [
    'create_draft',
    'createDraft',
    'write',
    'Start a draft in a repository. Nothing changes for others until a person publishes or accepts it.',
  ],
  [
    'put_draft_entry',
    'putDraftEntry',
    'write',
    'Add or change an entry in a draft. Invalid data is rejected with field-level errors.',
  ],
  ['remove_draft_entry', 'removeDraftEntry', 'write', 'Remove an entry in a draft.'],
  ['save_version', 'saveVersion', 'write', "Save a draft's changes as a version of the draft."],
  [
    'propose_change',
    'createChangeRequest',
    'write',
    'Open a change request from a draft. A person must review and accept it.',
  ],
  ['list_change_requests', 'listChangeRequests', 'read', 'Change requests on a repository.'],
  ['get_change_request', 'getChangeRequest', 'read', 'One change request.'],
  [
    'get_change_request_changes',
    'getChangeRequestChanges',
    'read',
    'What a change request changes, and any overlapping changes.',
  ],
  ['comment_on_change_request', 'createComment', 'write', 'Comment on a change request.'],
  [
    'get_brain',
    'getBrain',
    'read',
    "The user's own Company Brain: its repository id and completeness.",
  ],
  [
    'list_missing_information',
    'listMissingInformation',
    'read',
    'Information the Company Brain is still missing.',
  ],
  [
    'get_fork_source',
    'getForkSource',
    'read',
    'Where a fork came from and whether an update is available.',
  ],
  [
    'preview_update',
    'previewUpdate',
    'read',
    'What an update from source would change in a fork. Applying it needs a person.',
  ],
  [
    'get_adaptation',
    'getAdaptation',
    'read',
    'For a fork: what the playbook needs, what is linked, what is missing.',
  ],
  [
    'link_requirement',
    'linkRequirement',
    'write',
    'Link a playbook data requirement to company data in a fork.',
  ],
  [
    'set_parameter_value',
    'setParameterValue',
    'write',
    "Choose the company's value for a playbook parameter in a fork. Agents write in a draft they own.",
  ],
  [
    'propose_customisations',
    'proposeCustomisations',
    'write',
    'Propose customisations to a fork as a change request for a person to review.',
  ],
  [
    'ask_question',
    'askQuestion',
    'read',
    'Ask a question of a repository or the Company Brain; every statement cites its source.',
  ],
  ['get_answer', 'getAnswer', 'read', 'An answer the user asked earlier, with its sources.'],
  [
    'scan_opportunities',
    'scanOpportunities',
    'read',
    "Which playbooks fit the user's company, from what the Hub knows about its systems and data. Playbooks whose author has turned off outside AI tools are left out, and it is refused when the company has turned them off for its Company Brain.",
  ],
  ['list_automations', 'listAutomations', 'read', "Automations in the user's organisation."],
  ['get_automation', 'getAutomation', 'read', 'One automation with its workflow.'],
  [
    'explain_automation',
    'explainAutomation',
    'read',
    'Plain-language explanation of each step of an automation.',
  ],
  [
    'validate_automation',
    'validateAutomation',
    'read',
    'Check an automation against the safety rules.',
  ],
  [
    'create_automation',
    'createAutomation',
    'write',
    'Create a draft automation. It cannot run until a person tests and approves it.',
  ],
  [
    'update_automation',
    'updateAutomationSpec',
    'write',
    "Edit an automation's workflow. Returns it to draft.",
  ],
  [
    'rename_automation',
    'updateAutomation',
    'write',
    "Change an automation's name or description. Its workflow and approval stand.",
  ],
  [
    'generate_automation',
    'generateAutomation',
    'write',
    'Generate a draft automation from a recipe or description.',
  ],
  [
    'test_run_automation',
    'testRunAutomation',
    'write',
    'Run a test with every side effect simulated.',
  ],
  [
    'get_automation_progress',
    'getAutomationProgress',
    'read',
    'How an automation is doing: what its runs did, why they failed, the numbers it works out over time, and its goal.',
  ],
  ['list_runs', 'listRuns', 'read', 'Run history of an automation.'],
  ['get_run', 'getRun', 'read', 'One run with every step, input, output and decision.'],
  ['list_reports', 'listReports', 'read', "Reports saved by the organisation's automation runs."],
  [
    'get_report',
    'getReport',
    'read',
    'One report with its sections, marked where AI wrote them, and every source it used.',
  ],
].map(([name, operationId, access, description]) => ({ name, operationId, access, description }));

const outputs = {
  'packages/contracts/api/openapi.yaml':
    '# C9 API specification. Built by scripts/contracts/build-api.mjs: edit that, not this.\n' +
    YAML.stringify(doc, { lineWidth: 0, aliasDuplicateObjects: false }),
  'packages/contracts/api/mcp-tools.json': JSON.stringify(
    {
      $comment:
        'C9 MCP tools. Built by scripts/contracts/build-api.mjs. Each tool calls exactly one API operation, with the same permissions. Write tools never publish, accept, approve or activate anything: those need a person.',
      version: '1.0.0',
      tools,
    },
    null,
    2,
  ),
};

const config = (await prettier.resolveConfig(join(root, 'package.json'))) ?? {};
let stale = [];
for (const [rel, raw] of Object.entries(outputs)) {
  const file = join(root, rel);
  const formatted = await prettier.format(raw, { ...config, filepath: file });
  if (checkOnly) {
    let current;
    try {
      current = readFileSync(file, 'utf8');
    } catch {
      current = '';
    }
    if (current !== formatted) stale.push(rel);
  } else {
    writeFileSync(file, formatted);
  }
}
if (checkOnly && stale.length) {
  console.error(`Out of date: ${stale.join(', ')}. Run \`npm run contracts:api\`.`);
  process.exit(1);
}
console.log(
  `${checkOnly ? 'Checked' : 'Built'}: ${ops.length} operations, ${Object.keys(schemas).length} schemas, ${tools.length} MCP tools.`,
);
