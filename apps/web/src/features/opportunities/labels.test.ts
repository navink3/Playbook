/** Change request 043: the Opportunities screens say how much of what a playbook needs a company has. */
import { describe, expect, it } from 'vitest';
import { findBannedTerms } from '@hub/contracts';
import { FIT_LABELS, MATCH_LABELS, needsSentence, nextStepOf } from './labels';

describe('opportunity wording', () => {
  it('says how many of the things a playbook needs the company has', () => {
    expect(needsSentence({ total: 4, met: 3, likely: 0 })).toBe(
      'You have 3 of the 4 things it needs.',
    );
    expect(needsSentence({ total: 2, met: 1, likely: 1 })).toBe(
      'You have 1 of the 2 things it needs, and probably 1 more.',
    );
    expect(needsSentence({ total: 1, met: 0, likely: 0 })).toBe(
      'You have 0 of the 1 thing it needs.',
    );
    expect(needsSentence({ total: 0, met: 0, likely: 0 })).toBe('It lists no data it needs.');
  });

  it('uses no banned word', () => {
    const text = [...Object.values(FIT_LABELS), ...Object.values(MATCH_LABELS)].join(' ');
    expect(findBannedTerms(text)).toEqual([]);
  });

  it('offers forking only to people who may fork; a copy the company has, to anyone in it', () => {
    // Review after the plumbing, progress and scan, finding 8.
    const playbook = { repository: { id: 'p1' } };
    for (const role of ['owner', 'admin', 'approver', 'editor'] as const)
      expect(nextStepOf(playbook, role)).toEqual({
        label: 'Fork and adapt',
        href: '/repositories/p1/fork',
      });
    expect(nextStepOf(playbook, 'viewer')).toBeNull();
    expect(nextStepOf({ ...playbook, fork: { repositoryId: 'f1' } }, 'viewer')).toEqual({
      label: 'Adapt your copy',
      href: '/repositories/f1/adapt',
    });
  });
});
