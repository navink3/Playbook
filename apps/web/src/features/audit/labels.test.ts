/** The audit log screen shows every action in plain words, and only to owners and admins. */
import { describe, expect, it } from 'vitest';
import { ACTIONS, ORG_ROLES, findBannedTerms } from '@playbook/contracts';
import { buildNavigation, ROLE_RESTRICTED_SCREENS } from '../../ui/shell/navigation';
import { mayReadAuditLog } from './access';
import { ACTION_LABELS, AUDIT_FILTERS, RESULT_LABELS, actionLabel } from './labels';

describe('the audit log in plain words', () => {
  it('names every permission action, and every filter, without internal words', () => {
    for (const action of ACTIONS) expect(ACTION_LABELS[action], action).toBeTruthy();
    for (const action of AUDIT_FILTERS) expect(ACTION_LABELS[action], action).toBeTruthy();
    const texts = [...Object.values(ACTION_LABELS), ...Object.values(RESULT_LABELS)];
    for (const text of texts) expect(findBannedTerms(text), text).toEqual([]);
    expect(actionLabel('something.new')).toBe('Something else');
    expect(actionLabel('repo.view')).toBe('Viewed a repository');
  });

  it('only owners and admins may read it, and the navigation leaves it out for others', () => {
    expect(ORG_ROLES.filter(mayReadAuditLog)).toEqual(['owner', 'admin']);
    const items = (hidden: readonly string[]) =>
      buildNavigation(['identity'], undefined, [], hidden).flatMap((g) => g.items.map((i) => i.id));
    expect(items([])).toContain('audit-log');
    expect(items(ROLE_RESTRICTED_SCREENS)).not.toContain('audit-log');
    expect(items(ROLE_RESTRICTED_SCREENS)).toContain('members');
  });
});
