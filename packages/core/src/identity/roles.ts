/** Screen words for the five permission roles, used in emails. The web app has the same labels. */
import type { OrgRole } from '@playbook/contracts';

export const ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  approver: 'Approver',
  editor: 'Editor',
  viewer: 'Viewer',
};

/** "an Editor", "an Owner": the role with its article. */
export function roleWithArticle(role: OrgRole): string {
  const label = ROLE_LABELS[role];
  return /^[AEIOU]/.test(label) ? `an ${label}` : `a ${label}`;
}
