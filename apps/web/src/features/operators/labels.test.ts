import { describe, expect, it } from 'vitest';
import { findBannedTerms } from '@hub/contracts';
import type { AuditEvent, Publisher } from '@hub/core';
import {
  AUDIT_FILTERS,
  INDUSTRY_STATUS_LABELS,
  PUBLISHER_STATUS_EXPLANATIONS,
  PUBLISHER_STATUS_LABELS,
  REPOSITORY_KIND_LABELS,
  RESULT_LABELS,
  SECTIONS,
  SECTION_DESCRIPTIONS,
  SECTION_LABELS,
  SHARING_CLASS_LABELS,
  TYPE_STATUS_LABELS,
  actionLabel,
  auditSummary,
  consoleHref,
  formatUsd,
  monthLabel,
  numberFrom,
  publicRepositoriesText,
  sectionOf,
} from './labels';

function event(action: string, details: Record<string, unknown>, extra: Partial<AuditEvent> = {}) {
  return {
    id: 1,
    actor: { kind: 'user', id: 'u', orgId: 'o' },
    action,
    resourceKind: 'organisation',
    result: 'allowed',
    details,
    at: '2026-11-23T10:00:00.000Z',
    ...extra,
  } as AuditEvent;
}

const publisher = (status: Publisher['status'], publicRepositories?: number) =>
  ({ status, ...(publicRepositories !== undefined ? { publicRepositories } : {}) }) as Publisher;

describe('operator console words', () => {
  it('reads the section from the address and writes addresses back', () => {
    expect(sectionOf(undefined)).toBe('publishers');
    expect(sectionOf('usage')).toBe('usage');
    expect(sectionOf('nonsense')).toBe('publishers');
    expect(consoleHref('publishers')).toBe('/operators');
    expect(consoleHref('usage', { org: 'a b', period: undefined })).toBe(
      '/operators?section=usage&org=a+b',
    );
  });

  it('says what each audit row did in plain words', () => {
    expect(actionLabel('operator.curate-publishers')).toBe('Publisher status changed');
    expect(actionLabel('something.else')).toBe('Platform action');
    expect(
      auditSummary(
        event('operator.curate-publishers', { status: 'suspended', previous: 'verified' }),
      ),
    ).toBe('Verified to Suspended');
    expect(
      auditSummary(
        event(
          'operator.manage-types',
          { change: 'status', status: 'deprecated' },
          { resourceKind: 'entry-type', resourceId: 'acme.tier@2' },
        ),
      ),
    ).toBe('acme.tier@2 retired');
    expect(
      auditSummary(event('operator.manage-types', {}, { resourceKind: 'unit', resourceId: 'BTC' })),
    ).toBe('Unit BTC added');
    expect(
      auditSummary(
        event(
          'operator.manage-industries',
          { status: 'deprecated' },
          { resourceKind: 'industry', resourceId: 'retail.cafes' },
        ),
      ),
    ).toBe('retail.cafes retired');
    expect(AUDIT_FILTERS).toContain('operator.manage-industries');
    // The owner's grant-operator command (change request 035).
    expect(actionLabel('operator.grant')).toBe('Operator organisation changed');
    expect(auditSummary(event('operator.grant', { isOperator: true }))).toBe('Made an operator');
    expect(auditSummary(event('operator.grant', { isOperator: false }))).toBe(
      'No longer an operator',
    );
    expect(auditSummary(event('token.use', { prefix: 'hub_abcdefgh' }))).toBe(
      'Key beginning hub_abcdefgh matches no key',
    );
  });

  it('counts, money, months and typed numbers', () => {
    expect(publicRepositoriesText(publisher('verified', 0))).toBe('None');
    expect(publicRepositoriesText(publisher('none', 1))).toBe('1 public repository');
    expect(publicRepositoriesText(publisher('featured', 3))).toBe('3 public repositories');
    expect(publicRepositoriesText(publisher('suspended'))).toBe('Hidden while suspended');
    expect(formatUsd(12.5)).toBe('US$12.50');
    expect(formatUsd(0.0042)).toBe('US$0.0042');
    expect(monthLabel('2026-11')).toBe('November 2026');
    expect(numberFrom('')).toBeUndefined();
    expect(numberFrom(' 1,250.5 ')).toBe(1250.5);
    expect(numberFrom('lots')).toBe('lots');
  });

  it('uses no banned word anywhere', () => {
    const strings = [
      ...SECTIONS.map((s) => SECTION_LABELS[s]),
      ...SECTIONS.map((s) => SECTION_DESCRIPTIONS[s]),
      ...Object.values(PUBLISHER_STATUS_LABELS),
      ...Object.values(PUBLISHER_STATUS_EXPLANATIONS),
      ...Object.values(TYPE_STATUS_LABELS),
      ...Object.values(SHARING_CLASS_LABELS),
      ...Object.values(REPOSITORY_KIND_LABELS),
      ...Object.values(INDUSTRY_STATUS_LABELS),
      ...Object.values(RESULT_LABELS),
      ...AUDIT_FILTERS.map(actionLabel),
    ];
    expect(strings.flatMap((s) => findBannedTerms(s))).toEqual([]);
  });
});
