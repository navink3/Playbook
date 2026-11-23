/**
 * Organisations: create one, read and update its profile, list the person's own, and switch the
 * organisation a session works in. Organisation rows are written by Better Auth (hub_auth);
 * organization_settings by the organisation itself (hub_app, row-level security).
 */
import { asc, eq, sql } from 'drizzle-orm';
import { HubError, validationError, type Actor } from '@hub/contracts';
import { schema, withActor, type Database, type Transaction } from '@hub/db';
import type { AccessResource } from '../access/index.js';
import { recordAudit } from '../audit/index.js';
import { organisationPauseOf } from '../runs/checks.js';
import { defineService, inputSchema } from '../service/index.js';
import { identity, organizationStore } from './auth.js';
import { platformStatusOf } from './platform.js';
import type { MyOrganisation, Organisation, PersonRef, SignedInPerson } from './types.js';

/** An organisation as the resource of org.* and member.* actions. */
export interface OrganisationResource extends AccessResource {
  kind: 'organization';
}

/** Loads an organisation the actor can see (C7 organisation directory), or null. */
export async function loadOrganisation(
  tx: Transaction,
  organizationId: string,
): Promise<OrganisationResource | null> {
  const [row] = await tx
    .select({ id: schema.organization.id })
    .from(schema.organization)
    .where(eq(schema.organization.id, organizationId))
    .limit(1);
  return row ? { kind: 'organization', id: row.id, orgId: row.id } : null;
}

/** Whether the transaction's actor is verifiably acting in the organisation (a member, or its agent). */
async function actingIn(tx: Transaction, organizationId: string): Promise<boolean> {
  const result = await tx.execute<{ member: boolean }>(
    sql`SELECT public.rls_is_member(${organizationId}) AS member`,
  );
  return result.rows[0]?.member === true;
}

/**
 * Reads an organisation's profile through the actor's transaction. The automation pause switch
 * (C9 Organisation.automationsPaused, change request 032) is given to the organisation's own
 * members only, never to outsiders who see it as a directory entry.
 */
export async function readOrganisation(
  tx: Transaction,
  organizationId: string,
): Promise<Organisation | null> {
  const [row] = await tx
    .select({
      id: schema.organization.id,
      name: schema.organization.name,
      slug: schema.organization.slug,
      logo: schema.organization.logo,
      createdAt: schema.organization.createdAt,
      industryCode: schema.organizationSettings.industryCode,
      publisherBio: schema.organizationSettings.publisherBio,
    })
    .from(schema.organization)
    .leftJoin(
      schema.organizationSettings,
      eq(schema.organizationSettings.orgId, schema.organization.id),
    )
    .where(eq(schema.organization.id, organizationId))
    .limit(1);
  if (!row) return null;
  const platform = await platformStatusOf(tx, organizationId);
  const automationsPaused = (await actingIn(tx, organizationId))
    ? await organisationPauseOf(tx, organizationId)
    : undefined;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    ...(row.logo ? { logo: row.logo } : {}),
    ...(row.industryCode ? { industryCode: row.industryCode } : {}),
    publisherStatus: platform.publisherStatus,
    ...(row.publisherBio ? { publisherBio: row.publisherBio } : {}),
    createdAt: new Date(row.createdAt).toISOString(),
    ...(automationsPaused ? { automationsPaused } : {}),
  };
}

async function checkIndustry(tx: Transaction, code: string | undefined): Promise<void> {
  if (!code) return;
  const [row] = await tx
    .select({ code: schema.industries.code })
    .from(schema.industries)
    .where(eq(schema.industries.code, code))
    .limit(1);
  if (!row)
    throw validationError([
      {
        field: '/industryCode',
        code: 'not-an-option',
        message: 'Choose an industry from the list.',
      },
    ]);
}

const organizationId = { type: 'string', format: 'uuid' } as const;
const name = { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' } as const;
const slug = { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,62}$' } as const;

// ------------------------------------------------------------ create

export interface CreateOrganisationInput {
  name: string;
  slug: string;
  industryCode?: string;
}

const parseCreate = inputSchema<CreateOrganisationInput>({
  type: 'object',
  required: ['name', 'slug'],
  properties: { name, slug, industryCode: { type: 'string', minLength: 1, maxLength: 100 } },
  additionalProperties: false,
});

/** Suggests an organisation address from its name, such as "Acme Ltd" to "acme-ltd". */
export function suggestSlug(fromName: string): string {
  const base = fromName
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
  return base.length >= 2 ? base : `organisation-${base}`.replace(/-+$/g, '');
}

/**
 * Creates an organisation. Any signed-in person may; they become its owner. C7 has no matrix row
 * for this (the person is not yet in the organisation), so it is recorded as org.create in the
 * new organisation's audit log, after the settings row is written as its first member.
 */
export async function createOrganization(
  db: Database,
  person: PersonRef,
  raw: unknown,
): Promise<Organisation> {
  const input = parseCreate(raw);
  if (person.kind !== 'user') throw new HubError('AGENT_NOT_ALLOWED');
  const store = await organizationStore();
  if (await store.findOrganizationBySlug(input.slug))
    throw validationError([
      {
        field: '/slug',
        code: 'not-unique',
        message: 'Another organisation already uses this address.',
      },
    ]);

  let created: { id: string };
  try {
    created = await store.createOrganization({
      organization: { name: input.name.trim(), slug: input.slug, createdAt: new Date() },
    });
  } catch (error) {
    if (await store.findOrganizationBySlug(input.slug))
      throw validationError([
        {
          field: '/slug',
          code: 'not-unique',
          message: 'Another organisation already uses this address.',
        },
      ]);
    throw new HubError('INTERNAL', { cause: error });
  }

  try {
    await store.createMember({ organizationId: created.id, userId: person.id, role: 'owner' });
    const actor: Actor = { kind: 'user', id: person.id, orgId: created.id };
    return await withActor(db, actor, async (tx) => {
      // An unknown industry fails here, and the organisation is removed again below.
      await checkIndustry(tx, input.industryCode);
      await tx.insert(schema.organizationSettings).values({
        orgId: created.id,
        industryCode: input.industryCode ?? null,
      });
      await recordAudit(tx, {
        actor,
        action: 'org.create',
        resourceKind: 'organization',
        resourceId: created.id,
        result: 'allowed',
        details: { role: 'owner' },
      });
      const organisation = await readOrganisation(tx, created.id);
      if (!organisation) throw new HubError('INTERNAL');
      return organisation;
    });
  } catch (error) {
    // Nothing half-made is left behind: the organisation goes, and its member row with it.
    await store.deleteOrganization(created.id).catch(() => undefined);
    throw error instanceof HubError ? error : new HubError('INTERNAL', { cause: error });
  }
}

// ------------------------------------------------------------ view and update

/** An organisation's profile (org.view). */
export const getOrganization = defineService<
  { organizationId: string },
  OrganisationResource,
  Organisation
>({
  action: 'org.view',
  input: {
    type: 'object',
    required: ['organizationId'],
    properties: { organizationId },
    additionalProperties: false,
  },
  load: (tx, input) => loadOrganisation(tx, input.organizationId),
  act: async ({ tx, resource }) => {
    const organisation = await readOrganisation(tx, resource.id);
    if (!organisation) throw new HubError('NOT_FOUND');
    return organisation;
  },
});

export interface UpdateOrganisationInput {
  organizationId: string;
  name?: string;
  logo?: string;
  industryCode?: string;
  publisherBio?: string;
}

/** Updates an organisation's name, logo, industry or publisher biography (org.update). */
export const updateOrganization = defineService<
  UpdateOrganisationInput,
  OrganisationResource,
  Organisation
>({
  action: 'org.update',
  input: {
    type: 'object',
    required: ['organizationId'],
    properties: {
      organizationId,
      name,
      logo: { type: 'string', maxLength: 2000 },
      industryCode: { type: 'string', maxLength: 100 },
      publisherBio: { type: 'string', maxLength: 2000 },
    },
    additionalProperties: false,
  },
  load: (tx, input) => loadOrganisation(tx, input.organizationId),
  act: async ({ tx, input, resource }) => {
    // An empty string clears the industry or biography.
    const industryCode = input.industryCode === undefined ? undefined : input.industryCode || null;
    const publisherBio =
      input.publisherBio === undefined ? undefined : input.publisherBio.trim() || null;
    await checkIndustry(tx, industryCode ?? undefined);

    const settings = {
      ...(industryCode !== undefined ? { industryCode } : {}),
      ...(publisherBio !== undefined ? { publisherBio } : {}),
    };
    if (Object.keys(settings).length > 0)
      await tx
        .insert(schema.organizationSettings)
        .values({ orgId: resource.id, ...settings })
        .onConflictDoUpdate({
          target: schema.organizationSettings.orgId,
          set: { ...settings, updatedAt: new Date().toISOString() },
        });

    const profile = {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.logo !== undefined ? { logo: input.logo || null } : {}),
    };
    if (Object.keys(profile).length > 0)
      await (await organizationStore()).updateOrganization(resource.id, profile);

    const organisation = await readOrganisation(tx, resource.id);
    if (!organisation) throw new HubError('NOT_FOUND');
    return organisation;
  },
  auditDetails: (_output, { input }) => ({
    changed: Object.keys(input).filter((key) => key !== 'organizationId'),
  }),
});

// ------------------------------------------------------------ the person's organisations

/** The organisations a person belongs to, with their role in each, by name. */
export async function listMyOrganizations(person: PersonRef): Promise<MyOrganisation[]> {
  const rows = await identity()
    .authDb.select({
      id: schema.organization.id,
      name: schema.organization.name,
      slug: schema.organization.slug,
      role: schema.member.role,
    })
    .from(schema.member)
    .innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
    .where(eq(schema.member.userId, person.id))
    .orderBy(asc(schema.organization.name));
  return rows;
}

const viewForSwitch = defineService<
  { organizationId: string; sessionToken: string },
  OrganisationResource,
  { organizationId: string }
>({
  action: 'org.view',
  input: {
    type: 'object',
    required: ['organizationId', 'sessionToken'],
    properties: { organizationId, sessionToken: { type: 'string', minLength: 1 } },
    additionalProperties: false,
  },
  load: (tx, input) => loadOrganisation(tx, input.organizationId),
  act: async ({ input, resource }) => {
    const context = await identity().auth.$context;
    await context.internalAdapter.updateSession(input.sessionToken, {
      activeOrganizationId: resource.id,
    });
    return { organizationId: resource.id };
  },
  auditDetails: () => ({ operation: 'switch-organisation' }),
});

const parseSwitch = inputSchema<{ organizationId: string }>({
  type: 'object',
  required: ['organizationId'],
  properties: { organizationId },
  additionalProperties: false,
});

/**
 * Makes another organisation the one the session works in. Allowed only for organisations the
 * person is a member of; any other is NOT_FOUND.
 */
export async function switchOrganization(
  db: Database,
  session: Pick<SignedInPerson, 'userId' | 'sessionToken'>,
  raw: unknown,
): Promise<{ organizationId: string }> {
  const input = parseSwitch(raw);
  const actor: Actor = { kind: 'user', id: session.userId, orgId: input.organizationId };
  return viewForSwitch(db, actor, {
    organizationId: input.organizationId,
    sessionToken: session.sessionToken,
  });
}
