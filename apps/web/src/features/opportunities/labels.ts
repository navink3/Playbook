/** Words and paths for the Opportunities screens (change request 043). Safe for client components. */
import type { BadgeTone } from '../../ui';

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
