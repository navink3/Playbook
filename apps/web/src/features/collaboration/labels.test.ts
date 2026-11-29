import { describe, expect, it } from 'vitest';
import { findBannedTerms } from '@playbook/contracts';
import { decisionsFrom, resolutionsFrom } from './form-data';
import {
  DECISION_LABELS,
  FORM_NAMES,
  REVIEW_CHOICES,
  REVIEW_LABELS,
  approvalSentence,
  collaborationPaths,
  decisionsSentence,
  editableOverlap,
  editedText,
  mayClose,
  mayReview,
  openedBy,
  readyToAccept,
} from './labels';
import { activeTab } from '../repository/repository-tabs';

function form(entries: [string, string][]): FormData {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

describe('collaboration screen rules', () => {
  it('reads a decision for each answered change and nothing for the rest', () => {
    const data = form([
      [FORM_NAMES.decision('principle-1'), 'accept'],
      [FORM_NAMES.decision('rule-1'), 'decline'],
      [FORM_NAMES.decision('metric-1'), 'maybe'],
      ['repositoryId', 'x'],
    ]);
    expect(decisionsFrom(data)).toEqual([
      { entryId: 'principle-1', decision: 'accept' },
      { entryId: 'rule-1', decision: 'decline' },
    ]);
  });

  it('reads overlap choices, hand-written values, and leaves out declined changes and empty edits', () => {
    const data = form([
      [FORM_NAMES.conflictEntry('p/statement'), 'p'],
      [FORM_NAMES.resolution('p/statement'), 'edited'],
      [FORM_NAMES.edited('p/statement'), 'Our own words\r\nover two lines'],
      [FORM_NAMES.conflictEntry('r/then'), 'r'],
      [FORM_NAMES.resolution('r/then'), 'theirs'],
      [FORM_NAMES.conflictEntry('m'), 'm'],
      [FORM_NAMES.resolution('m'), 'theirs'],
      [FORM_NAMES.conflictEntry('q/name'), 'q'],
      [FORM_NAMES.resolution('q/name'), 'edited'],
      [FORM_NAMES.edited('q/name'), '   '],
      [FORM_NAMES.resolution('z'), 'something else'],
    ]);
    expect(resolutionsFrom(data, new Set(['m']))).toEqual([
      { conflictId: 'p/statement', choice: 'edited', value: 'Our own words\nover two lines' },
      { conflictId: 'r/then', choice: 'theirs' },
    ]);
    expect(resolutionsFrom(data).map((r) => r.conflictId)).toEqual(['p/statement', 'r/then', 'm']);
    expect(editedText('  ')).toBeUndefined();
  });

  it('offers a hand-written version only for a single text field', () => {
    const field = { kind: 'field' as const, ours: 'a', theirs: 'b' };
    expect(editableOverlap(field, 'text', false)).toBe(true);
    expect(editableOverlap(field, 'richText', false)).toBe(true);
    expect(editableOverlap({ ...field, ours: undefined }, 'richText', false)).toBe(true);
    expect(editableOverlap(field, 'text', true)).toBe(false);
    expect(editableOverlap(field, 'quantity', false)).toBe(false);
    expect(editableOverlap({ ...field, theirs: ['x'] }, 'text', false)).toBe(false);
    expect(
      editableOverlap({ kind: 'delete-modify', ours: undefined, theirs: {} }, 'text', false),
    ).toBe(false);
  });

  it('says where a change request stands with its reviewers', () => {
    const waiting = { approvals: 0, requiredApprovals: 1, changesRequestedBy: [] };
    expect(approvalSentence(waiting)).toBe(
      'Needs 1 approval more before it can be accepted (0 of 1).',
    );
    expect(readyToAccept(waiting)).toBe(false);
    const approved = { approvals: 2, requiredApprovals: 2, changesRequestedBy: [] };
    expect(approvalSentence(approved)).toBe(
      'Approved: 2 of 2 approvals needed. It can be accepted.',
    );
    expect(readyToAccept(approved)).toBe(true);
    const blocked = { approvals: 2, requiredApprovals: 1, changesRequestedBy: ['u'] };
    expect(readyToAccept(blocked)).toBe(false);
    expect(approvalSentence(blocked)).toMatch(/asked for changes/);
  });

  it('follows the permission matrix for reviewing and closing, and knows who opened a request', () => {
    expect(mayReview('owner')).toBe(true);
    expect(mayReview('approver')).toBe(true);
    expect(mayReview('editor')).toBe(false);
    expect(mayReview(null)).toBe(false);
    expect(mayClose('admin', false)).toBe(true);
    expect(mayClose('editor', false)).toBe(false);
    expect(mayClose('editor', true)).toBe(true);
    expect(mayClose(null, true)).toBe(true);
    expect(mayClose('viewer', true)).toBe(false);
    const agent = { kind: 'agent' as const, id: 'agent-1', orgId: 'o', onBehalfOf: 'ada' };
    expect(openedBy(agent, 'ada')).toBe(true);
    expect(openedBy({ kind: 'user', id: 'rhea', orgId: 'o' }, 'ada')).toBe(false);
  });

  it('counts decisions in words', () => {
    expect(
      decisionsSentence([
        { entryId: 'a', decision: 'accept' },
        { entryId: 'b', decision: 'accept' },
        { entryId: 'c', decision: 'decline' },
      ]),
    ).toBe('Took 2 of 3 changes; kept your version for 1.');
    expect(decisionsSentence([{ entryId: 'a', decision: 'accept' }])).toBe('Took 1 of 1 change.');
  });

  it('puts the collaboration screens under their tabs', () => {
    const base = '/repositories/r';
    expect(activeTab(base, collaborationPaths.changes('r'))).toBe('changes');
    expect(activeTab(base, collaborationPaths.changeRequest('r', 4))).toBe('changes');
    expect(activeTab(base, collaborationPaths.updates('r'))).toBe('updates');
    expect(activeTab(base, collaborationPaths.contribute('r'))).toBe('contribute');
    expect(activeTab(base, collaborationPaths.fork('r'))).toBe('contents');
  });

  it('uses no banned word in its labels', () => {
    const words = [
      ...Object.values(REVIEW_LABELS),
      ...REVIEW_CHOICES.map((c) => c.label),
      ...Object.values(DECISION_LABELS),
    ];
    for (const word of words) expect(findBannedTerms(word)).toEqual([]);
  });
});
