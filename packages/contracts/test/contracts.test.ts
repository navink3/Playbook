import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { API_FILES } from '../src/data.js';
import {
  ACTIONS,
  AGENT_FORBIDDEN,
  AGENT_TOKEN_SCOPES,
  PERMISSION_MATRIX,
  PRINCIPALS,
  TOKEN_SCOPES,
  decisionFor,
  scopeFor,
} from '../src/permissions.js';
import { AUTOMATION_STATES, AUTOMATION_TRANSITIONS } from '../src/automation.js';
import { ERROR_CODES, PlaybookError, ISSUE_CODES, validationError } from '../src/errors.js';
import { EVENTS } from '../src/events.js';
import { SCREEN_AREAS, SCREENS } from '../src/screens.js';
import { STATUS_LABELS, STEP_KIND_LABELS, TERMS, findBannedTerms } from '../src/vocabulary.js';
import { COMPOSITE_ACTIONS } from '../src/permissions.js';
import { STEP_KINDS } from '../src/automation.js';
import { compareReleaseVersions, parseReleaseVersion } from '../src/versioning.js';

describe('permission matrix', () => {
  it('has a valid decision for every principal and every action', () => {
    expect(ACTIONS.length).toBeGreaterThan(50);
    for (const action of ACTIONS) {
      const cells = PERMISSION_MATRIX[action].trim().split(/\s+/);
      expect(cells, action).toHaveLength(PRINCIPALS.length);
      for (const p of PRINCIPALS)
        expect(['A', 'D', 'O', 'N'], `${action}/${p}`).toContain(decisionFor(action, p));
    }
  });

  it('agents are denied every forbidden action', () => {
    for (const action of AGENT_FORBIDDEN) expect(decisionFor(action, 'agent'), action).toBe('D');
  });

  it('operators get operator actions only, and only operators get them', () => {
    for (const action of ACTIONS) {
      if (action.startsWith('operator.')) {
        for (const p of PRINCIPALS)
          expect(decisionFor(action, p), `${action}/${p}`).toBe(p === 'operator' ? 'A' : 'D');
      } else {
        expect(decisionFor(action, 'operator'), action).toBe('D');
      }
    }
  });

  it('readers never edit, approve or manage anything', () => {
    const readerAllowed = ACTIONS.filter((a) => decisionFor(a, 'reader') === 'A');
    expect(readerAllowed.sort()).toEqual(
      [
        'answer.ask',
        'notification.manage-own',
        'repo.export',
        'repo.fork',
        'repo.view',
        'repo.watch',
        // A company reviews a playbook it has forked; repo.create at home too.
        'review.write',
      ].sort(),
    );
  });

  it('nobody may approve their own change or automation', () => {
    for (const p of PRINCIPALS) {
      expect(decisionFor('cr.review', p)).not.toBe('A');
      expect(decisionFor('automation.approve', p)).not.toBe('A');
    }
  });

  it('forking needs rights in the receiving organisation, so a viewer cannot fork', () => {
    expect(COMPOSITE_ACTIONS['repo.fork']).toEqual(['repo.create']);
    for (const [action, needs] of Object.entries(COMPOSITE_ACTIONS)) {
      expect(ACTIONS).toContain(action);
      for (const n of needs) expect(ACTIONS).toContain(n);
    }
    expect(decisionFor('repo.create', 'viewer')).toBe('D');
  });

  it('every action has a token scope, and agent tokens cannot hold admin', () => {
    for (const a of ACTIONS) expect(TOKEN_SCOPES).toContain(scopeFor(a));
    expect(AGENT_TOKEN_SCOPES).not.toContain('admin');
  });
});

describe('API and MCP tools', () => {
  const doc = parse(readFileSync(API_FILES.openapi, 'utf8')) as {
    paths: Record<string, Record<string, { operationId: string }>>;
  };
  const operationIds = Object.values(doc.paths).flatMap((p) =>
    Object.values(p).map((o) => o.operationId),
  );
  const tools = (
    JSON.parse(readFileSync(API_FILES.mcpTools, 'utf8')) as {
      tools: { name: string; operationId: string; access: string }[];
    }
  ).tools;

  it('operation ids are unique', () => {
    expect(new Set(operationIds).size).toBe(operationIds.length);
  });

  it('every MCP tool maps to an existing API operation', () => {
    for (const t of tools) expect(operationIds, t.name).toContain(t.operationId);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
  });

  it('no MCP tool publishes, accepts, approves, activates, releases or applies updates', () => {
    const humanOnly = [
      'publishDraft',
      'acceptChangeRequest',
      'createReview',
      'approveAutomation',
      'activateAutomation',
      'runAutomation',
      'decideApproval',
      'createRelease',
      'applyUpdate',
      'setVisibility',
      'addShare',
      'createContribution',
      'pauseOrganisationAutomations',
      'resumeOrganisationAutomations',
    ];
    for (const t of tools) expect(humanOnly, t.name).not.toContain(t.operationId);
  });
});

describe('vocabulary, errors and screens', () => {
  it('no screen text uses a banned term', () => {
    const texts = [
      ...Object.values(TERMS).flatMap((t) => [t.label, t.plural, t.explanation]),
      ...Object.values(ERROR_CODES).map((e) => e.message),
      ...Object.values(ISSUE_CODES),
      ...Object.values(EVENTS).map((e) => e.title),
      ...SCREENS.map((s) => s.title),
      ...Object.values(STEP_KIND_LABELS),
      ...JSON.stringify(STATUS_LABELS)
        .match(/"[^"]*"/g)!
        .filter((s) => s.includes(' ') || /^"[A-Z]/.test(s)),
    ];
    for (const text of texts) expect(findBannedTerms(text), text).toEqual([]);
  });

  it('banned terms are detected', () => {
    expect(findBannedTerms('Merge the branch')).toEqual(['branch', 'merge']);
    expect(findBannedTerms('Open a pull  request')).toEqual(['pull request']);
    expect(findBannedTerms('Show the JSON')).toEqual(['JSON']);
  });

  it('business words are not banned', () => {
    for (const text of [
      'Head of Finance',
      'Upstream suppliers',
      'Checkout conversion',
      'Downstream impact',
    ])
      expect(findBannedTerms(text), text).toEqual([]);
  });

  it('every automation step kind has a screen label', () => {
    expect(Object.keys(STEP_KIND_LABELS).sort()).toEqual([...STEP_KINDS].sort());
  });

  it('screen ids and paths are unique and every screen has an area', () => {
    expect(new Set(SCREENS.map((s) => s.id)).size).toBe(SCREENS.length);
    expect(new Set(SCREENS.map((s) => s.path)).size).toBe(SCREENS.length);
    for (const s of SCREENS) expect(SCREEN_AREAS).toContain(s.area);
  });

  it('PlaybookError carries code, status, field and issues', () => {
    const e = validationError([
      { field: '/unit', code: 'unknown-unit', message: ISSUE_CODES['unknown-unit'] },
    ]);
    expect(e).toBeInstanceOf(PlaybookError);
    expect(e.status).toBe(422);
    expect(e.toJSON()).toEqual({
      code: 'VALIDATION_FAILED',
      message: ERROR_CODES.VALIDATION_FAILED.message,
      field: '/unit',
      details: {
        issues: [{ field: '/unit', code: 'unknown-unit', message: 'This unit is not recognised.' }],
      },
    });
  });
});

describe('release numbers and automation spec lifecycle', () => {
  it('release numbers parse and compare', () => {
    expect(parseReleaseVersion('1.2')).toEqual([1, 2, 0]);
    expect(parseReleaseVersion('v1.2')).toBeNull();
    expect(parseReleaseVersion('01.2')).toBeNull();
    expect(compareReleaseVersions('1.10', '1.9')).toBeGreaterThan(0);
    expect(compareReleaseVersions('1.1', '1.1.0')).toBe(0);
  });

  it('retired is final and every other state can be reached from draft', () => {
    expect(AUTOMATION_TRANSITIONS.retired).toEqual([]);
    const reached = new Set(['draft']);
    for (let i = 0; i < AUTOMATION_STATES.length; i++)
      for (const s of [...reached])
        for (const n of AUTOMATION_TRANSITIONS[s as keyof typeof AUTOMATION_TRANSITIONS])
          reached.add(n);
    expect([...reached].sort()).toEqual([...AUTOMATION_STATES].sort());
    for (const s of AUTOMATION_STATES)
      if (s !== 'retired' && s !== 'draft') expect(AUTOMATION_TRANSITIONS[s]).toContain('draft');
  });
});
