/**
 * Screen map. Every screen, its route, its product area and where it appears in navigation. The app
 * shell builds navigation from this list, showing the screens of enabled areas. Routes are Next.js
 * App Router paths under apps/web/src/app.
 */

/**
 * 1.1.0: the organisation's audit log under Settings. 1.2.0: confirming an email address from its
 * link.
 */
export const CONTRACT_VERSION_SCREENS = '1.5.0';

export const NAV_SECTIONS = [
  'home',
  'knowledge',
  'company',
  'automation',
  'portfolio',
  'settings',
  'operators',
] as const;
export type NavSection = (typeof NAV_SECTIONS)[number];

export const SCREEN_AREAS = [
  'home',
  'identity',
  'access',
  'repositories',
  'history',
  'collaboration',
  'authoring',
  'adaptation',
  'library',
  'notifications',
  'company',
  'automations',
  'portfolio',
  'operators',
] as const;
/** The product area a screen belongs to. */
export type ScreenArea = (typeof SCREEN_AREAS)[number];

export interface Screen {
  id: string;
  path: string;
  title: string;
  /** Shown in the main navigation under this section. Omitted for screens reached by links. */
  nav?: NavSection;
  area: ScreenArea;
  /** Signed-out screens. Everything else requires sign-in. */
  public?: boolean;
}

export const SCREENS = [
  // identity
  { id: 'sign-in', path: '/sign-in', title: 'Sign in', area: 'identity', public: true },
  { id: 'sign-up', path: '/sign-up', title: 'Create your account', area: 'identity', public: true },
  {
    id: 'reset-password',
    path: '/reset-password',
    title: 'Reset password',
    area: 'identity',
    public: true,
  },
  {
    id: 'verify-email',
    path: '/verify-email',
    title: 'Confirm your email address',
    area: 'identity',
    public: true,
  },
  {
    id: 'accept-invitation',
    path: '/invitations/[token]',
    title: 'Join organisation',
    area: 'identity',
    public: true,
  },
  {
    id: 'new-organisation',
    path: '/organisations/new',
    title: 'New organisation',
    area: 'identity',
  },
  {
    id: 'organisation-settings',
    path: '/settings',
    title: 'Organisation',
    nav: 'settings',
    area: 'identity',
  },
  { id: 'members', path: '/settings/members', title: 'People', nav: 'settings', area: 'identity' },
  {
    id: 'groups',
    path: '/settings/portfolios',
    title: 'Portfolios',
    nav: 'settings',
    area: 'identity',
  },
  {
    id: 'tokens',
    path: '/settings/access',
    title: 'AI tools and access',
    nav: 'settings',
    area: 'access',
  },
  // Owners and admins only (audit.view); the shell leaves it out for everyone else.
  {
    id: 'audit-log',
    path: '/settings/audit',
    title: 'Audit log',
    nav: 'settings',
    area: 'identity',
  },

  // home and inbox
  { id: 'home', path: '/', title: 'Home', nav: 'home', area: 'home' },
  { id: 'inbox', path: '/inbox', title: 'Inbox', nav: 'home', area: 'notifications' },

  // knowledge
  { id: 'library', path: '/library', title: 'Library', nav: 'knowledge', area: 'library' },
  { id: 'creator', path: '/creators/[orgSlug]', title: 'Author', area: 'library' },
  {
    id: 'my-repositories',
    path: '/repositories',
    title: 'Repositories',
    nav: 'knowledge',
    area: 'repositories',
  },
  {
    id: 'new-repository',
    path: '/repositories/new',
    title: 'New repository',
    area: 'repositories',
  },
  { id: 'repository', path: '/repositories/[id]', title: 'Repository', area: 'repositories' },
  {
    id: 'entry',
    path: '/repositories/[id]/entries/[entryId]',
    title: 'Entry',
    area: 'repositories',
  },
  {
    id: 'draft',
    path: '/repositories/[id]/drafts/[draftId]',
    title: 'Draft',
    area: 'repositories',
  },
  {
    id: 'repository-settings',
    path: '/repositories/[id]/settings',
    title: 'Repository settings',
    area: 'repositories',
  },
  { id: 'releases', path: '/repositories/[id]/releases', title: 'Releases', area: 'history' },
  {
    id: 'new-release',
    path: '/repositories/[id]/releases/new',
    title: 'Publish a release',
    area: 'repositories',
  },
  { id: 'history', path: '/repositories/[id]/history', title: 'History', area: 'history' },
  {
    id: 'version',
    path: '/repositories/[id]/versions/[versionId]',
    title: 'Version',
    area: 'history',
  },
  { id: 'compare', path: '/repositories/[id]/compare', title: 'Compare', area: 'history' },
  {
    id: 'entry-history',
    path: '/repositories/[id]/entries/[entryId]/history',
    title: 'Entry history',
    area: 'history',
  },
  { id: 'fork', path: '/repositories/[id]/fork', title: 'Fork', area: 'collaboration' },
  {
    id: 'repository-reviews',
    path: '/repositories/[id]/reviews',
    title: 'Reviews',
    // Ratings and reviews of a playbook by the companies that use it.
    area: 'library',
  },
  {
    id: 'updates',
    path: '/repositories/[id]/updates',
    title: 'Updates from source',
    area: 'collaboration',
  },
  {
    id: 'change-requests',
    path: '/repositories/[id]/changes',
    title: 'Change requests',
    area: 'collaboration',
  },
  {
    id: 'change-request',
    path: '/repositories/[id]/changes/[number]',
    title: 'Change request',
    area: 'collaboration',
  },
  {
    id: 'contribute',
    path: '/repositories/[id]/contribute',
    title: 'Contribute',
    area: 'collaboration',
  },
  {
    id: 'adapt',
    path: '/repositories/[id]/adapt',
    title: 'Adapt to your company',
    area: 'adaptation',
  },
  {
    id: 'capture',
    path: '/repositories/[id]/capture',
    title: 'Capture your expertise',
    area: 'authoring',
  },
  {
    id: 'capture-review',
    path: '/repositories/[id]/capture/[sessionId]',
    title: 'Review what was captured',
    area: 'authoring',
  },

  // company
  { id: 'onboarding', path: '/company/setup', title: 'Set up your company', area: 'company' },
  { id: 'brain', path: '/company', title: 'Company Brain', nav: 'company', area: 'company' },
  {
    id: 'brain-entry',
    path: '/company/entries/[entryId]',
    title: 'Company entry',
    area: 'company',
  },
  { id: 'data', path: '/data', title: 'Data', nav: 'company', area: 'company' },
  { id: 'dataset', path: '/data/[datasetId]', title: 'Dataset', area: 'company' },
  {
    id: 'connections',
    path: '/connections',
    title: 'Connected apps',
    nav: 'company',
    area: 'company',
  },
  {
    id: 'connection',
    path: '/connections/[connectionId]',
    title: 'Connected app',
    area: 'company',
  },
  // Which playbooks fit the company.
  {
    id: 'opportunities',
    path: '/opportunities',
    title: 'Opportunities',
    nav: 'company',
    area: 'library',
  },
  {
    id: 'opportunity',
    path: '/opportunities/[repositoryId]',
    title: 'Opportunity',
    area: 'library',
  },

  // automation
  {
    id: 'automations',
    path: '/automations',
    title: 'Automations',
    nav: 'automation',
    area: 'automations',
  },
  // How each automation is doing, and its goal.
  {
    id: 'automation-progress',
    path: '/automations/progress',
    title: 'Progress',
    nav: 'automation',
    area: 'automations',
  },
  {
    id: 'automation',
    path: '/automations/[automationId]',
    title: 'Automation',
    area: 'automations',
  },
  {
    id: 'run',
    path: '/automations/[automationId]/runs/[runId]',
    title: 'Run',
    area: 'automations',
  },
  {
    id: 'approvals',
    path: '/approvals',
    title: 'Approvals',
    nav: 'automation',
    area: 'automations',
  },

  // portfolio
  { id: 'portfolio', path: '/portfolio', title: 'Portfolio', nav: 'portfolio', area: 'portfolio' },
  { id: 'portfolio-group', path: '/portfolio/[groupId]', title: 'Portfolio', area: 'portfolio' },

  // operators
  {
    id: 'operators',
    path: '/operators',
    title: 'Operator console',
    nav: 'operators',
    area: 'operators',
  },
] as const satisfies readonly Screen[];

export type ScreenId = (typeof SCREENS)[number]['id'];
