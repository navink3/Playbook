/**
 * Plain words for the portfolio screens, kept apart from the components so they can be tested and
 * checked for banned terms. Safe for client components.
 */
import { decisionFor, type Action, type OrgRole } from '@playbook/contracts';

/** The permission actions the portfolio screens offer, by role. */
export const PORTFOLIO_ACTIONS = {
  viewAdoption: 'portfolio.view-adoption',
  recommend: 'portfolio.recommend-update',
  share: 'metrics.share',
} as const satisfies Record<string, Action>;

/** Whether the role may take a portfolio action in its own organisation (matrix). */
export function portfolioAllows(role: OrgRole, action: keyof typeof PORTFOLIO_ACTIONS): boolean {
  return decisionFor(PORTFOLIO_ACTIONS[action], role) === 'A';
}

/** How far a member's fork is behind the newest release, in words. */
export function behindText(releasesBehind: number | undefined): string {
  if (releasesBehind === undefined) return 'Not known';
  if (releasesBehind === 0) return 'Up to date';
  return releasesBehind === 1 ? '1 release behind' : `${releasesBehind} releases behind`;
}

export interface AdoptionCounts {
  forked: number;
  upToDate: number;
  behind: number;
  notForked: number;
}

/** How many members forked, are up to date, are behind and have not forked. */
export function adoptionCounts(
  members: readonly { forked: boolean; releasesBehind?: number }[],
): AdoptionCounts {
  const forked = members.filter((m) => m.forked);
  const upToDate = forked.filter((m) => m.releasesBehind === 0).length;
  return {
    forked: forked.length,
    upToDate,
    behind: forked.length - upToDate,
    notForked: members.length - forked.length,
  };
}

/** One line summarising a repository's adoption across the portfolio. */
export function adoptionSummary(counts: AdoptionCounts): string {
  const total = counts.forked + counts.notForked;
  if (total === 0) return 'No member organisations yet.';
  const companies = (n: number) => (n === 1 ? '1 company' : `${n} companies`);
  if (counts.forked === 0) return `None of ${companies(total)} has forked it yet.`;
  const parts = [`${counts.forked} of ${companies(total)} forked it`];
  parts.push(`${counts.upToDate} up to date`);
  if (counts.behind > 0) parts.push(`${counts.behind} behind`);
  return `${parts.join(', ')}.`;
}

/** The sentence that says what a portfolio owner can and cannot see. */
export const OWNER_LIMITS =
  'You see which release each member is on and the metrics they choose to share with you. You never see their forks, Company Brain, data or runs.';

/** The sentence that says what sharing a metric does. */
export const SHARING_EXPLANATION =
  'The value is copied when you share it, and you can stop sharing at any time. Nothing else in your Company Brain is shared.';

/** The releases a portfolio owner may recommend, newest first; the latest at least. */
export function releaseChoices(
  adoption: { latestRelease: { id: string; version: string; createdAt: string } },
  releases: readonly { id: string; version: string; createdAt: string }[],
): { id: string; version: string }[] {
  const all = releases.some((r) => r.id === adoption.latestRelease.id)
    ? [...releases]
    : [adoption.latestRelease, ...releases];
  return all
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .map((r) => ({ id: r.id, version: r.version }));
}
