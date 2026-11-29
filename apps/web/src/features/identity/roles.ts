/** Screen words for the five permission roles and what each may do. Safe for client components. */
import { ORG_ROLES, type OrgRole } from '@playbook/contracts';

export const ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  approver: 'Approver',
  editor: 'Editor',
  viewer: 'Viewer',
};

export const ROLE_DESCRIPTIONS: Record<OrgRole, string> = {
  owner: 'Everything, including deleting the organisation.',
  admin: 'Everything except deleting the organisation or changing owners.',
  approver: 'Editor, plus reviewing changes, publishing releases and approving automations.',
  editor: 'Writes repositories, Company Brain entries and automations, and proposes changes.',
  viewer: 'Reads everything in the organisation, asks questions and comments.',
};

export const ROLES: readonly OrgRole[] = ORG_ROLES;

/** Whether the role manages people and portfolios (member.* and group.* in the permission matrix). */
export function managesPeople(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin';
}

/** The roles someone with this role may give: only owners may make owners. */
export function assignableRoles(role: OrgRole): OrgRole[] {
  return ROLES.filter((r) => r !== 'owner' || role === 'owner');
}
