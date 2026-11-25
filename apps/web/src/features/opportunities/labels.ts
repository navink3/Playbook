/** Words and paths for the Opportunities screens (change request 043). Safe for client components. */
import type { OrgRole } from '@hub/contracts';
import type { BadgeTone } from '../../ui';
import { roleAllows } from '../repository/labels';

export const OPPORTUNITIES_PATH = '/opportunities';

export function opportunityHref(repositoryId: string): string {
  return `${OPPORTUNITIES_PATH}/${encodeURIComponent(repositoryId)}`;
}

export type FitName = 'strong' | 'partial' | 'low';

export const FIT_LABELS: Record<FitName, string> = {
  strong: 'Strong fit',
  partial: 'Partial fit',
  low: 'Low fit',
};

export const FIT_TONES: Record<FitName, BadgeTone> = {
  strong: 'positive',
  partial: 'accent',
  low: 'neutral',
};

export const MATCH_LABELS = {
  met: 'You have it',
  likely: 'You probably have it',
  missing: 'Missing',
} as const;

export const MATCH_TONES: Record<keyof typeof MATCH_LABELS, BadgeTone> = {
  met: 'positive',
  likely: 'caution',
  missing: 'neutral',
};

/** "You have 3 of the 4 things it needs" and, when some are likely, how many more. */
export function needsSentence(needs: { total: number; met: number; likely: number }): string {
  if (needs.total === 0) return 'It lists no data it needs.';
  const have = `You have ${needs.met} of the ${needs.total} ${needs.total === 1 ? 'thing' : 'things'} it needs`;
  return needs.likely > 0 ? `${have}, and probably ${needs.likely} more.` : `${have}.`;
}

/** What to do next with a playbook: adapt the company's copy, or fork it to make one. */
export interface NextStepLink {
  label: 'Adapt your copy' | 'Fork and adapt';
  href: string;
}

/**
 * The next step offered for a playbook, or none: forking only for a role that may fork (a viewer
 * may not; review after the plumbing, progress and scan, finding 8). A copy the company already
 * has can be opened by anyone in it.
 */
export function nextStepOf(
  opportunity: { repository: { id: string }; fork?: { repositoryId: string } },
  role: OrgRole | null,
): NextStepLink | null {
  if (opportunity.fork)
    return {
      label: 'Adapt your copy',
      href: `/repositories/${encodeURIComponent(opportunity.fork.repositoryId)}/adapt`,
    };
  if (!roleAllows(role, 'repoFork') || !roleAllows(role, 'repoCreate')) return null;
  return {
    label: 'Fork and adapt',
    href: `/repositories/${encodeURIComponent(opportunity.repository.id)}/fork`,
  };
}
