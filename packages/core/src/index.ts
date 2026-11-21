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

// ------------------------------------------------------------ identity and organisations (WP-07)
export {
  /** The Better Auth instance, for the web route that serves /api/auth. */
  getAuth,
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
  /** Creates an account with email and password and signs the person in. */
  signUp,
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
  /** The SMTP settings in use, from SMTP_HOST, SMTP_PORT and EMAIL_FROM. */
  emailSettings,
  /** Overrides the SMTP settings. */
  configureEmail,
  type EmailMessage,
  type EmailSettings,
} from './email/index.js';
