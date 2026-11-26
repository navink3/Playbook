// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { findBannedTerms } from '@hub/contracts';
import {
  OWNER_LIMITS,
  SHARING_EXPLANATION,
  adoptionCounts,
  adoptionSummary,
  behindText,
  portfolioAllows,
  releaseChoices,
} from './labels';

vi.mock('./actions', () => ({
  recommendUpdateAction: vi.fn(),
  shareMetricAction: vi.fn(),
  revokeMetricAction: vi.fn(),
}));

const { RecommendUpdateForm, RevokeMetricForm, ShareMetricForm } = await import('./forms');

afterEach(cleanup);

/** Rules for a whole page (title, language, landmarks) do not apply to one form. */
const AXE_RULES = {
  rules: {
    'color-contrast': { enabled: false },
    'document-title': { enabled: false },
    'html-has-lang': { enabled: false },
    region: { enabled: false },
  },
};

describe('portfolio screen helpers', () => {
  it('says how far behind a fork is, and sums up adoption in plain words', () => {
    expect(behindText(0)).toBe('Up to date');
    expect(behindText(1)).toBe('1 release behind');
    expect(behindText(3)).toBe('3 releases behind');
    const members = [
      { forked: true, releasesBehind: 0 },
      { forked: true, releasesBehind: 2 },
      { forked: true, releasesBehind: 1 },
      { forked: false },
      { forked: false },
    ];
    expect(adoptionCounts(members)).toEqual({ forked: 3, upToDate: 1, behind: 2, notForked: 2 });
    expect(adoptionSummary(adoptionCounts(members))).toBe(
      '3 of 5 companies forked it, 1 up to date, 2 behind.',
    );
    expect(adoptionSummary(adoptionCounts([{ forked: false }]))).toBe(
      'None of 1 company has forked it yet.',
    );
    expect(adoptionSummary(adoptionCounts([]))).toBe('No member organisations yet.');
    for (const text of [OWNER_LIMITS, SHARING_EXPLANATION, behindText(2)])
      expect(findBannedTerms(text)).toEqual([]);
  });

  it('offers adoption and recommending to owners, admins and approvers, sharing to owners and admins', () => {
    expect(portfolioAllows('approver', 'viewAdoption')).toBe(true);
    expect(portfolioAllows('approver', 'recommend')).toBe(true);
    expect(portfolioAllows('editor', 'viewAdoption')).toBe(false);
    expect(portfolioAllows('admin', 'share')).toBe(true);
    expect(portfolioAllows('approver', 'share')).toBe(false);
    expect(portfolioAllows('viewer', 'share')).toBe(false);
  });

  it('the forms are labelled, accessible and free of banned words', async () => {
    const user = userEvent.setup();
    render(
      <>
        <RecommendUpdateForm
          groupId="g1"
          repositoryId="r1"
          repositoryName="Cash playbook"
          releases={[{ id: 'rel-2', version: '1.2' }]}
        />
        <ShareMetricForm
          groupId="g1"
          groupName="Fund I"
          options={[
            { brainEntryId: 'e1', name: 'Gross margin', description: '31% as of 31 Oct 2026' },
            { brainEntryId: 'e2', name: 'Headcount', description: '42 as of 31 Oct 2026' },
          ]}
        />
        <RevokeMetricForm groupId="g1" sharedMetricId="m1" label="Gross margin" />
      </>,
    );
    expect(screen.getByRole('combobox', { name: /Release of Cash playbook/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Recommend to members' })).toBeTruthy();
    const label = screen.getByRole('textbox', { name: /Name the owner sees/ }) as HTMLInputElement;
    expect(label.value).toBe('Gross margin');
    // Choosing another metric names it after that metric.
    await user.selectOptions(
      screen.getByRole('combobox', { name: /Metric to share with Fund I/ }),
      'e2',
    );
    expect(label.value).toBe('Headcount');
    expect(screen.getByRole('button', { name: 'Stop sharing Gross margin' })).toBeTruthy();
    expect(findBannedTerms(document.body.textContent ?? '')).toEqual([]);
    const result = await axe.run(document, AXE_RULES);
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it('offers every release to recommend, newest first, not only the latest', () => {
    // A loose end from WP-34: the service took any release, the screen offered the latest only.
    const at = (day: number) => `2026-11-${String(day).padStart(2, '0')}T09:00:00.000Z`;
    const latest = { id: 'r3', version: '1.2', createdAt: at(20) };
    expect(
      releaseChoices({ latestRelease: latest }, [
        { id: 'r1', version: '1.0', createdAt: at(1) },
        latest,
        { id: 'r2', version: '1.1', createdAt: at(10) },
      ]),
    ).toEqual([
      { id: 'r3', version: '1.2' },
      { id: 'r2', version: '1.1' },
      { id: 'r1', version: '1.0' },
    ]);
    // With no list to hand, the latest is still offered.
    expect(releaseChoices({ latestRelease: latest }, [])).toEqual([{ id: 'r3', version: '1.2' }]);
  });
});
