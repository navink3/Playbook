import { describe, expect, it } from 'vitest';
import { NAV_SECTIONS, SCREENS } from '@playbook/contracts';
import { activeNavItemId, buildNavigation, matchScreen } from './navigation';
import { ENABLED_AREAS } from './enabled-areas';

describe('navigation', () => {
  it('shows only screens whose area is enabled', () => {
    const groups = buildNavigation(['home']);
    expect(groups.map((g) => g.section)).toEqual(['home']);
    expect(groups[0]?.items.map((i) => i.title)).toEqual(['Home']);
  });

  it('follows the list of enabled areas', () => {
    const items = buildNavigation().flatMap((g) => g.items.map((i) => i.id));
    const expected = SCREENS.filter((s) => 'nav' in s && ENABLED_AREAS.includes(s.area)).map(
      (s) => s.id,
    );
    expect(items.sort()).toEqual(expected.sort());
  });

  it('groups screens by section, in section order, leaving out empty sections', () => {
    const everything = [...new Set(SCREENS.map((s) => s.area))];
    const groups = buildNavigation(everything);
    expect(groups.map((g) => g.section)).toEqual([...NAV_SECTIONS]);
    expect(groups.find((g) => g.section === 'settings')?.items.map((i) => i.title)).toEqual([
      'Organisation',
      'People',
      'Portfolios',
      'AI tools and access',
      'Audit log',
    ]);
    expect(buildNavigation(['identity']).map((g) => g.section)).toEqual(['settings']);
  });

  it('leaves out hidden sections, such as Operators for people outside an operator organisation', () => {
    const everything = [...new Set(SCREENS.map((s) => s.area))];
    expect(buildNavigation(everything).map((g) => g.section)).toContain('operators');
    const groups = buildNavigation(everything, SCREENS, ['operators']);
    expect(groups.map((g) => g.section)).toEqual(NAV_SECTIONS.filter((s) => s !== 'operators'));
    expect(groups.flatMap((g) => g.items.map((i) => i.id))).not.toContain('operators');
  });

  it('matches paths to screens, preferring fixed paths', () => {
    expect(matchScreen('/')?.id).toBe('home');
    expect(matchScreen('/repositories/new')?.id).toBe('new-repository');
    expect(matchScreen('/repositories/abc')?.id).toBe('repository');
    expect(matchScreen('/repositories/abc/entries/def/history')?.id).toBe('entry-history');
    expect(matchScreen('/sign-in?next=/')?.public).toBe(true);
    expect(matchScreen('/nowhere/at/all')).toBeUndefined();
  });

  it('marks the closest navigation item as current', () => {
    const groups = buildNavigation([...new Set(SCREENS.map((s) => s.area))]);
    expect(activeNavItemId(groups, '/')).toBe('home');
    expect(activeNavItemId(groups, '/settings/members')).toBe('members');
    expect(activeNavItemId(groups, '/settings')).toBe('organisation-settings');
    expect(activeNavItemId(groups, '/automations/123/runs/4')).toBe('automations');
    expect(activeNavItemId(groups, '/repositories/123')).toBe('my-repositories');
  });
});
