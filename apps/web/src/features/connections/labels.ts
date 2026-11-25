/**
 * Screen words for connected apps. Safe for client components: no services, no contract data
 * files.
 */
import type { ConnectorCategory, ConnectorDefinition, RiskClass } from '@hub/contracts';

/** App categories, in screen words. */
export const CATEGORY_LABELS: Record<ConnectorCategory, string> = {
  accounting: 'Accounting',
  erp: 'Business management',
  crm: 'Customers and sales',
  hr: 'People and HR',
  banking: 'Banking',
  inventory: 'Stock and inventory',
  ecommerce: 'Online selling',
  communication: 'Messages and email',
  documents: 'Documents and files',
  data: 'Data',
  other: 'Other',
};

/** What a tool can do, by its risk class (C6), in screen words. */
export const RISK_LABELS: Record<RiskClass, { label: string; description: string }> = {
  read: { label: 'Reads information', description: 'It only reads from the app.' },
  write: { label: 'Makes changes', description: 'It adds or changes records in the app.' },
  consequential: {
    label: 'Has real consequences',
    description: 'It does something that cannot simply be undone, such as a payment or an email.',
  },
};

/** How an app is connected, in screen words. */
export function signInLabel(definition: ConnectorDefinition): string {
  const kind = definition.auth?.kind ?? 'none';
  if (kind === 'oauth2') return `You sign in to ${definition.name} and allow access.`;
  if (kind === 'api-key') return `You give an access key from ${definition.name}.`;
  return 'It needs no sign-in.';
}

/** The apps in the order the catalogue shows them: available first, then by name. */
export function catalogueOrder(definitions: readonly ConnectorDefinition[]): ConnectorDefinition[] {
  return [...definitions].sort(
    (a, b) =>
      (a.status === 'available' ? 0 : 1) - (b.status === 'available' ? 0 : 1) ||
      a.name.localeCompare(b.name, 'en-GB'),
  );
}

/** The access-key values a connect form sends, as fields named credential:<key>. */
export function credentialsFrom(form: FormData): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [name, value] of form.entries())
    if (name.startsWith('credential:') && typeof value === 'string')
      out[name.slice('credential:'.length)] = value;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The account details a connect form sends for an app people sign in to, named account:<key>. */
export function accountFrom(form: FormData): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [name, value] of form.entries())
    if (name.startsWith('account:') && typeof value === 'string')
      out[name.slice('account:'.length)] = value;
  return Object.keys(out).length > 0 ? out : undefined;
}
