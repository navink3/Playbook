/**
 * Fixtures for the identity tests. People sign up through Better Auth on the test database's
 * hub_auth connection; everything under test then runs through the identity services as hub_app.
 * Mailpit is shared, so every address is unique and emails are found by recipient.
 */
import { randomBytes } from 'node:crypto';
import type { Actor, OrgRole } from '@playbook/contracts';
import { closeIdentity, configureIdentity, type Identity } from '../src/identity/auth.js';
import { acceptInvitation, inviteMember } from '../src/identity/invitations.js';
import { createOrganization } from '../src/identity/organizations.js';
import { createHarness, type Harness } from './fixtures.js';

export const MAILPIT_URL = `http://${process.env.SMTP_HOST || 'localhost'}:8025`;
export const TEST_APP_URL = 'http://localhost:3000';

export interface Person {
  userId: string;
  name: string;
  email: string;
  sessionToken: string;
  /** The Cookie header for the person's session. */
  cookie: string;
}

export interface IdentityHarness extends Harness {
  identity: Identity;
  /** A unique email address for this run. */
  uniqueEmail(label?: string): string;
  /** Signs a new person up through Better Auth. */
  signUpPerson(name?: string): Promise<Person>;
  /** A new organisation owned by a new person; returns the owner as an actor. */
  createOwnedOrganisation(name?: string): Promise<{ orgId: string; owner: Actor; person: Person }>;
  /** A new person who joined the organisation with the role, through an accepted invitation. */
  joinAs(orgId: string, inviter: Actor, role: OrgRole): Promise<{ actor: Actor; person: Person }>;
}

const run = randomBytes(4).toString('hex');
let counter = 0;

export async function createIdentityHarness(
  options: { emailVerification?: 'required' | 'off' } = {},
): Promise<IdentityHarness> {
  const base = await createHarness();
  const identity = configureIdentity({
    authUrl: base.tdb.authUrl,
    appUrl: TEST_APP_URL,
    secret: randomBytes(32).toString('base64'),
    ...(options.emailVerification ? { emailVerification: options.emailVerification } : {}),
  });

  const harness: IdentityHarness = {
    ...base,
    identity,

    uniqueEmail(label = 'person') {
      counter += 1;
      return `wp07-${label}-${run}-${counter}-${randomBytes(3).toString('hex')}@example.test`;
    },

    async signUpPerson(name = 'Test Person') {
      const email = harness.uniqueEmail();
      const result = await identity.auth.api.signUpEmail({
        body: { name, email, password: 'a long test password' },
        returnHeaders: true,
      });
      const cookie = (result.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      return {
        userId: result.response.user.id,
        name,
        email,
        sessionToken: result.response.token ?? '',
        cookie,
      };
    },

    async createOwnedOrganisation(name = 'Organisation') {
      const person = await harness.signUpPerson(`${name} owner`);
      const organisation = await createOrganization(
        base.db,
        { kind: 'user', id: person.userId },
        { name, slug: `org-${randomBytes(6).toString('hex')}` },
      );
      return {
        orgId: organisation.id,
        owner: { kind: 'user', id: person.userId, orgId: organisation.id },
        person,
      };
    },

    async joinAs(orgId, inviter, role) {
      const person = await harness.signUpPerson(`Person (${role})`);
      // The invitation is created for the person's own address, then accepted.
      const invitation = await inviteMember(base.db, inviter, {
        organizationId: orgId,
        email: person.email,
        role,
      });
      await acceptInvitation(
        base.db,
        { kind: 'user', id: person.userId },
        { invitationId: invitation.id },
      );
      return { actor: { kind: 'user', id: person.userId, orgId }, person };
    },

    async close() {
      await closeIdentity();
      await base.close();
    },
  };
  return harness;
}

interface MailpitSummary {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

/** The newest email sent to the address, waiting up to ten seconds for it to arrive. */
export async function emailTo(
  address: string,
): Promise<{ subject: string; text: string; html: string }> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const search = await fetch(
      `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
    );
    const found = (await search.json()) as { messages: MailpitSummary[] };
    const message = found.messages.find((m) =>
      m.To.some((t) => t.Address.toLowerCase() === address.toLowerCase()),
    );
    if (message) {
      const full = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${message.ID}`)).json()) as {
        Subject: string;
        Text: string;
        HTML: string;
      };
      return { subject: full.Subject, text: full.Text, html: full.HTML };
    }
    if (Date.now() > deadline) throw new Error(`No email arrived for ${address}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
