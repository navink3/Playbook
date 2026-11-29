import { describe, expect, it } from 'vitest';
import { ACTIONS, LICENCES, findBannedTerms } from '@playbook/contracts';
import { describeValue, overlapPlace } from './describe-value';
import {
  LICENCE_OPTIONS,
  actionNamed,
  editsAnyDraft,
  kindLabel,
  listFromText,
  releaseNumberProblem,
  roleAllows,
  suggestReleaseNumber,
  type ActionName,
} from './labels';
import { activeTab } from './repository-tabs';

describe('repository screen helpers', () => {
  it('names every permission action in camel case and finds it again', () => {
    for (const action of ACTIONS) {
      const name = action.replace(/[.-](\w)/g, (_, c: string) => c.toUpperCase()) as ActionName;
      expect(actionNamed(name)).toBe(action);
    }
  });

  it('offers actions by role from the matrix, with own-only counted as allowed', () => {
    expect(roleAllows('editor', 'repoCreate')).toBe(true);
    expect(roleAllows('viewer', 'repoCreate')).toBe(false);
    expect(roleAllows('editor', 'repoChangeVisibility')).toBe(false);
    expect(roleAllows('admin', 'repoChangeVisibility')).toBe(true);
    expect(roleAllows('editor', 'draftEdit')).toBe(true);
    expect(editsAnyDraft('editor')).toBe(false);
    expect(editsAnyDraft('admin')).toBe(true);
    expect(roleAllows('approver', 'releaseCreate')).toBe(true);
    expect(roleAllows('editor', 'releaseCreate')).toBe(false);
    // Outside the organisation a person reads only.
    expect(roleAllows(null, 'repoView')).toBe(true);
    expect(roleAllows(null, 'draftCreate')).toBe(false);
  });

  it('suggests the next release number and explains a wrong one', () => {
    expect(suggestReleaseNumber(null)).toBe('1.0');
    expect(suggestReleaseNumber('1.0')).toBe('1.1');
    expect(suggestReleaseNumber('1.2.3')).toBe('1.3');
    expect(releaseNumberProblem('', null)).toBe('This is required.');
    expect(releaseNumberProblem('one', null)).toMatch(/such as 1.0/);
    expect(releaseNumberProblem('1.0', '1.0')).toMatch(/higher than the last release, 1.0/);
    expect(releaseNumberProblem('1.0.0', '1.0')).toMatch(/higher/);
    expect(releaseNumberProblem('1.1', '1.0')).toBeNull();
  });

  it('labels every licence and kind in plain words', () => {
    expect(LICENCE_OPTIONS.map((l) => l.value).sort()).toEqual([...LICENCES].sort());
    for (const option of LICENCE_OPTIONS)
      expect(findBannedTerms(`${option.label} ${option.description}`)).toEqual([]);
    expect(kindLabel('knowledge')).toBe('Playbook');
    expect(kindLabel('brain')).toBe('Company Brain');
  });

  it('splits lists typed one per line or with commas', () => {
    expect(listFromText('Finance, Operations\n\nFinance\n  Sales ')).toEqual([
      'Finance',
      'Operations',
      'Sales',
    ]);
  });

  it('shows values of overlapping changes as text', () => {
    expect(describeValue('Fix the cash cycle')).toBe('Fix the cash cycle');
    expect(describeValue({ value: 30, unit: 'day' })).toBe('30 day');
    expect(describeValue(['a', 'b'])).toBe('• a\n• b');
    expect(describeValue(undefined)).toBe('Nothing');
    expect(describeValue(true)).toBe('Yes');
    expect(
      overlapPlace({ kind: 'field', fieldPath: '/statement' }, 'Cash first', {
        fields: [{ key: 'statement', label: 'Statement', kind: 'richText' }],
      } as never),
    ).toBe('Cash first: Statement');
    expect(overlapPlace({ kind: 'delete-modify' }, 'Cash first', undefined)).toMatch(/removed/);
  });

  it('marks the tab a path belongs to', () => {
    const base = '/repositories/abc';
    expect(activeTab(base, base)).toBe('contents');
    expect(activeTab(base, `${base}/entries/e1`)).toBe('contents');
    expect(activeTab(base, `${base}/drafts/d1`)).toBe('contents');
    expect(activeTab(base, `${base}/entries/e1/history`)).toBe('history');
    expect(activeTab(base, `${base}/versions/v1`)).toBe('history');
    expect(activeTab(base, `${base}/compare`)).toBe('history');
    expect(activeTab(base, `${base}/releases/new`)).toBe('releases');
    expect(activeTab(base, `${base}/settings`)).toBe('settings');
  });
});
