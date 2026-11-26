/**
 * C10 Screen map. Every screen, its route, its owning work package and where it appears in
 * navigation. The app shell (WP-04) builds navigation from this list and hides areas whose
 * owning package has not shipped. Routes are Next.js App Router paths under apps/web/src/app.
 */

/**
 * 1.1.0: the organisation's audit log under Settings (test report defect D-01).
 * 1.2.0: confirming an email address from its link (change request 040).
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

export interface Screen {
  id: string;
  path: string;
  title: string;
  /** Shown in the main navigation under this section. Omitted for screens reached by links. */
  nav?: NavSection;
  owner: `WP-${string}`;
  /** Signed-out screens. Everything else requires sign-in. */
  public?: boolean;
}

export const SCREENS = [
  // identity (WP-07)
  { id: 'sign-in', path: '/sign-in', title: 'Sign in', owner: 'WP-07', public: true },
  { id: 'sign-up', path: '/sign-up', title: 'Create your account', owner: 'WP-07', public: true },
  {
    id: 'reset-password',
    path: '/reset-password',
    title: 'Reset password',
    owner: 'WP-07',
    public: true,
  },
  {
    id: 'verify-email',
    path: '/verify-email',
    title: 'Confirm your email address',
    owner: 'WP-07',
    public: true,
  },
  {
    id: 'accept-invitation',
    path: '/invitations/[token]',
    title: 'Join organisation',
    owner: 'WP-07',
    public: true,
  },
  { id: 'new-organisation', path: '/organisations/new', title: 'New organisation', owner: 'WP-07' },
  {
    id: 'organisation-settings',
    path: '/settings',
    title: 'Organisation',
    nav: 'settings',
    owner: 'WP-07',
  },
  { id: 'members', path: '/settings/members', title: 'People', nav: 'settings', owner: 'WP-07' },
  {
    id: 'groups',
    path: '/settings/portfolios',
    title: 'Portfolios',
    nav: 'settings',
    owner: 'WP-07',
  },
  {
    id: 'tokens',
    path: '/settings/access',
    title: 'AI tools and access',
    nav: 'settings',
    owner: 'WP-21',
  },
  // Owners and admins only (C7 audit.view); the shell leaves it out for everyone else.
  { id: 'audit-log', path: '/settings/audit', title: 'Audit log', nav: 'settings', owner: 'WP-07' },

  // home and inbox
  { id: 'home', path: '/', title: 'Home', nav: 'home', owner: 'WP-04' },
  { id: 'inbox', path: '/inbox', title: 'Inbox', nav: 'home', owner: 'WP-20' },

  // knowledge
  { id: 'library', path: '/library', title: 'Library', nav: 'knowledge', owner: 'WP-19' },
  { id: 'creator', path: '/creators/[orgSlug]', title: 'Author', owner: 'WP-19' },
  {
    id: 'my-repositories',
    path: '/repositories',
    title: 'Repositories',
    nav: 'knowledge',
    owner: 'WP-12',
  },
  { id: 'new-repository', path: '/repositories/new', title: 'New repository', owner: 'WP-12' },
  { id: 'repository', path: '/repositories/[id]', title: 'Repository', owner: 'WP-12' },
  { id: 'entry', path: '/repositories/[id]/entries/[entryId]', title: 'Entry', owner: 'WP-12' },
  { id: 'draft', path: '/repositories/[id]/drafts/[draftId]', title: 'Draft', owner: 'WP-12' },
  {
    id: 'repository-settings',
    path: '/repositories/[id]/settings',
    title: 'Repository settings',
    owner: 'WP-12',
  },
  { id: 'releases', path: '/repositories/[id]/releases', title: 'Releases', owner: 'WP-13' },
  {
    id: 'new-release',
    path: '/repositories/[id]/releases/new',
    title: 'Publish a release',
    owner: 'WP-12',
  },
  { id: 'history', path: '/repositories/[id]/history', title: 'History', owner: 'WP-13' },
  {
    id: 'version',
    path: '/repositories/[id]/versions/[versionId]',
    title: 'Version',
    owner: 'WP-13',
  },
  { id: 'compare', path: '/repositories/[id]/compare', title: 'Compare', owner: 'WP-13' },
  {
    id: 'entry-history',
    path: '/repositories/[id]/entries/[entryId]/history',
    title: 'Entry history',
    owner: 'WP-13',
  },
  { id: 'fork', path: '/repositories/[id]/fork', title: 'Fork', owner: 'WP-18' },
  {
    id: 'repository-reviews',
    path: '/repositories/[id]/reviews',
    title: 'Reviews',
    // Ratings and reviews of a playbook by the companies that use it (change request 046).
    owner: 'WP-19',
  },
  {
    id: 'updates',
    path: '/repositories/[id]/updates',
    title: 'Updates from source',
    owner: 'WP-18',
  },
  {
    id: 'change-requests',
    path: '/repositories/[id]/changes',
    title: 'Change requests',
    owner: 'WP-18',
  },
  {
    id: 'change-request',
    path: '/repositories/[id]/changes/[number]',
    title: 'Change request',
    owner: 'WP-18',
  },
  { id: 'contribute', path: '/repositories/[id]/contribute', title: 'Contribute', owner: 'WP-18' },
  { id: 'adapt', path: '/repositories/[id]/adapt', title: 'Adapt to your company', owner: 'WP-27' },
  {
    id: 'capture',
    path: '/repositories/[id]/capture',
    title: 'Capture your expertise',
    owner: 'WP-24',
  },
  {
    id: 'capture-review',
    path: '/repositories/[id]/capture/[sessionId]',
    title: 'Review what was captured',
    owner: 'WP-24',
  },

  // company
  { id: 'onboarding', path: '/company/setup', title: 'Set up your company', owner: 'WP-22' },
  { id: 'brain', path: '/company', title: 'Company Brain', nav: 'company', owner: 'WP-22' },
  { id: 'brain-entry', path: '/company/entries/[entryId]', title: 'Company entry', owner: 'WP-22' },
  { id: 'data', path: '/data', title: 'Data', nav: 'company', owner: 'WP-22' },
  { id: 'dataset', path: '/data/[datasetId]', title: 'Dataset', owner: 'WP-22' },
  {
    id: 'connections',
    path: '/connections',
    title: 'Connected apps',
    nav: 'company',
    owner: 'WP-22',
  },
  { id: 'connection', path: '/connections/[connectionId]', title: 'Connected app', owner: 'WP-22' },
  // Which playbooks fit the company (change request 043).
  {
    id: 'opportunities',
    path: '/opportunities',
    title: 'Opportunities',
    nav: 'company',
    owner: 'WP-19',
  },
  {
    id: 'opportunity',
    path: '/opportunities/[repositoryId]',
    title: 'Opportunity',
    owner: 'WP-19',
  },

  // automation
  {
    id: 'automations',
    path: '/automations',
    title: 'Automations',
    nav: 'automation',
    owner: 'WP-32',
  },
  // How each automation is doing, and its goal (change request 042).
  {
    id: 'automation-progress',
    path: '/automations/progress',
    title: 'Progress',
    nav: 'automation',
    owner: 'WP-32',
  },
  { id: 'automation', path: '/automations/[automationId]', title: 'Automation', owner: 'WP-32' },
  { id: 'run', path: '/automations/[automationId]/runs/[runId]', title: 'Run', owner: 'WP-32' },
  { id: 'approvals', path: '/approvals', title: 'Approvals', nav: 'automation', owner: 'WP-32' },

  // portfolio
  { id: 'portfolio', path: '/portfolio', title: 'Portfolio', nav: 'portfolio', owner: 'WP-34' },
  { id: 'portfolio-group', path: '/portfolio/[groupId]', title: 'Portfolio', owner: 'WP-34' },

  // operators
  {
    id: 'operators',
    path: '/operators',
    title: 'Operator console',
    nav: 'operators',
    owner: 'WP-35',
  },
] as const satisfies readonly Screen[];

export type ScreenId = (typeof SCREENS)[number]['id'];
