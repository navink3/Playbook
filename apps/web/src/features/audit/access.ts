/** Who may read an organisation's audit log: audit.view (owners and admins). */
import { decisionFor, type OrgRole } from '@playbook/contracts';

/** Whether someone with this role may read the organisation's audit log. */
export function mayReadAuditLog(role: OrgRole): boolean {
  return decisionFor('audit.view', role) === 'A';
}
