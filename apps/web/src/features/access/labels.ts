/** Screen words for access tokens and AI agents. Safe for client components. */
import { TOKEN_SCOPES, type TokenScope } from '@playbook/contracts';

export const SCOPE_LABELS: Record<TokenScope, string> = {
  read: 'Read',
  write: 'Write',
  automations: 'Automations',
  admin: 'Admin',
};

export const SCOPE_DESCRIPTIONS: Record<TokenScope, string> = {
  read: 'See what you can see: repositories, the Company Brain, data and connected apps.',
  write: 'Write drafts, propose changes and upload data.',
  automations: 'Build automations and run their tests.',
  admin: 'Manage people, settings, sharing and access tokens.',
};

/** Scopes in the order the contract lists them. */
export const SCOPES: readonly TokenScope[] = TOKEN_SCOPES;

/** How long a new token lasts. */
export const EXPIRY_OPTIONS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: 'One year' },
  { value: 'never', label: 'Until it is revoked' },
] as const;
export const DEFAULT_EXPIRY = '90';

/** The highest role an AI agent can be given. */
export const CEILING_OPTIONS = [
  { value: 'editor', label: 'Editor: writes drafts and proposes changes' },
  { value: 'viewer', label: 'Viewer: reads and asks questions only' },
];
