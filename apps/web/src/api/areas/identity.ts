/**
 * Identity (Identity, Organisations, Portfolios) to core/identity. Organisation changes and member
 * reads go through the permission services; the person's own details and their organisations are
 * read for the person behind the session or token.
 */
import { PlaybookError } from '@playbook/contracts';
import {
  changeMemberRole,
  createGroup,
  createOrganization,
  getGroup,
  getOrganization,
  inviteGroupMember,
  inviteMember,
  listGroups,
  listInvitations,
  listMembers,
  listMyOrganizations,
  removeGroupMember,
  removeMember,
  respondToGroupInvitation,
  updateOrganization,
  type MyOrganisation,
} from '@playbook/core';
import { operations, type ApiContext } from '../types';
import { paged } from '../wire';

/** The person behind the caller: the session's person, the token's holder or the agent's person. */
function personId(context: ApiContext): string {
  const { caller } = context;
  if (caller.kind === 'session') return caller.person.userId;
  if (caller.kind === 'token') return caller.token.userId;
  throw new PlaybookError('UNAUTHENTICATED');
}

/**
 * The person's organisations. A token works in one organisation only, so through a token this is
 * that organisation alone.
 */
async function myOrganisations(context: ApiContext): Promise<MyOrganisation[]> {
  const all = await listMyOrganizations({ kind: 'user', id: personId(context) });
  return context.caller.kind === 'token' ? all.filter((o) => o.id === context.actor.orgId) : all;
}

export const identityOperations = operations({
  getMe: {
    caller: 'person',
    scope: 'read',
    async handle(context) {
      const organisations = await myOrganisations(context);
      if (context.caller.kind === 'session') {
        const { person } = context.caller;
        return { id: person.userId, name: person.name, email: person.email, organisations };
      }
      const id = personId(context);
      const members = await listMembers(
        context.db,
        context.actor,
        { organizationId: context.actor.orgId },
        context.options,
      );
      const me = members.find((m) => m.userId === id);
      if (!me) throw new PlaybookError('NOT_FOUND');
      return {
        id,
        name: me.name,
        email: me.email,
        organisations,
        ...(context.caller.kind === 'token' && context.caller.token.holderKind === 'agent'
          ? { agentId: context.actor.id }
          : {}),
      };
    },
  },

  listMyOrganisations: {
    caller: 'person',
    scope: 'read',
    handle: async (context) => paged(await myOrganisations(context), context.query),
  },

  createOrganisation: {
    caller: 'person',
    scope: 'admin',
    handle: async (context) => {
      if (context.caller.kind === 'token' && context.caller.token.holderKind === 'agent')
        throw new PlaybookError('AGENT_NOT_ALLOWED');
      return createOrganization(context.db, { kind: 'user', id: personId(context) }, context.body);
    },
  },

  getOrganisation: {
    handle: ({ db, actor, path, options }) =>
      getOrganization(db, actor, { organizationId: path.orgId }, options),
  },

  updateOrganisation: {
    handle: ({ db, actor, path, body, options }) =>
      updateOrganization(db, actor, { ...body, organizationId: path.orgId }, options),
  },

  listMembers: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(await listMembers(db, actor, { organizationId: path.orgId }, options), query),
  },

  listInvitations: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(await listInvitations(db, actor, { organizationId: path.orgId }, options), query),
  },

  inviteMember: {
    handle: ({ db, actor, path, body, options }) =>
      inviteMember(db, actor, { ...body, organizationId: path.orgId }, options),
  },

  changeMemberRole: {
    handle: ({ db, actor, path, body, options }) =>
      changeMemberRole(
        db,
        actor,
        { ...body, organizationId: path.orgId, memberId: path.memberId },
        options,
      ),
  },

  removeMember: {
    handle: ({ db, actor, path, options }) =>
      removeMember(db, actor, { organizationId: path.orgId, memberId: path.memberId }, options),
  },

  listGroups: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(await listGroups(db, actor, { organizationId: path.orgId }, options), query),
  },

  createGroup: {
    handle: ({ db, actor, path, body, options }) =>
      createGroup(db, actor, { ...body, organizationId: path.orgId }, options),
  },

  getGroup: {
    handle: ({ db, actor, path, options }) =>
      getGroup(db, actor, { groupId: path.groupId }, options),
  },

  inviteGroupMember: {
    handle: ({ db, actor, path, body, options }) =>
      inviteGroupMember(db, actor, { ...body, groupId: path.groupId }, options),
  },

  removeGroupMember: {
    handle: ({ db, actor, path, options }) =>
      removeGroupMember(
        db,
        actor,
        { groupId: path.groupId, memberOrgId: path.memberOrgId },
        options,
      ),
  },

  respondToGroupInvitation: {
    handle: ({ db, actor, path, body, options }) =>
      respondToGroupInvitation(db, actor, { ...body, groupId: path.groupId }, options),
  },
});
