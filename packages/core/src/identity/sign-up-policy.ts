/**
 * Who may create an account (the owner's decision after the review of Wave 9). By default anyone
 * who reaches the Hub may, as the plan says: any organisation can publish and consume. A hosted
 * copy for design partners can set SIGN_UP=invited, and then only two kinds of address may:
 *
 * - one with an invitation waiting, from any organisation (not expired, not yet accepted);
 * - one listed in SIGN_UP_ALLOWED: whole addresses or "@domain" entries, separated by commas,
 *   for the first person of a new company, who has nobody to invite them.
 *
 * People who already have accounts are not affected, and nor is accepting an invitation.
 */
import { and, eq, gt, sql } from 'drizzle-orm';
import { schema } from '@hub/db';
import { identity } from './auth.js';
import { setting } from './environment.js';

export const SIGN_UP_MODES = ['open', 'invited'] as const;
export type SignUpMode = (typeof SIGN_UP_MODES)[number];

/** What a person sees when sign-up is by invitation and their address has none. */
export const SIGN_UP_BY_INVITATION =
  'Accounts here are by invitation. Ask the person who invited you to send the invitation to this email address, then use the link in it.';

/** SIGN_UP: "open" (the default) or "invited". Anything else is refused, naming the setting. */
export function signUpMode(raw: string = setting('SIGN_UP', 'open')): SignUpMode {
  const mode = raw.trim().toLowerCase() || 'open';
  if (!(SIGN_UP_MODES as readonly string[]).includes(mode))
    throw new Error(`SIGN_UP must be "open" or "invited", not "${raw}".`);
  return mode as SignUpMode;
}

/** Whether SIGN_UP_ALLOWED lists the address, or its domain as "@domain". */
export function isListedForSignUp(email: string, list: string): boolean {
  const address = email.trim().toLowerCase();
  const domain = address.slice(address.lastIndexOf('@'));
  return list
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => (entry.startsWith('@') ? entry === domain : entry === address));
}

/** Whether an invitation from any organisation is waiting for the address. */
async function hasWaitingInvitation(email: string): Promise<boolean> {
  const i = schema.invitation;
  const rows = await identity()
    .authDb.select({ id: i.id })
    .from(i)
    .where(
      and(
        sql`lower(${i.email}) = ${email.trim().toLowerCase()}`,
        eq(i.status, 'pending'),
        gt(i.expiresAt, new Date().toISOString()),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Whether this address may create an account under the SIGN_UP setting. */
export async function mayCreateAccount(email: string): Promise<boolean> {
  if (signUpMode() === 'open') return true;
  if (isListedForSignUp(email, setting('SIGN_UP_ALLOWED', ''))) return true;
  return hasWaitingInvitation(email);
}
