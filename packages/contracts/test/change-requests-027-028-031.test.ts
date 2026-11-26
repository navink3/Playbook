/**
 * The contract parts of change requests 027, 028 and 031 (approved 23 November 2026): C5 1.1.0,
 * C7 1.1.0, C9 1.8.0 and its events 1.2.0. Each test fails without the change it names.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  CONTRACT_VERSION_AUTOMATION,
  PAUSED_REASONS,
  SPEC_HASH_RULE,
  type AnyStepExecutor,
  type StepExecutor,
  type StepRunRecord,
  type StepServices,
} from '../src/automation.js';
import { API_FILES } from '../src/data.js';
import { CONTRACT_VERSION_EVENTS, EVENTS } from '../src/events.js';
import {
  AGENT_FORBIDDEN,
  CONTRACT_VERSION_PERMISSIONS,
  PERMISSION_RULES,
  PRINCIPALS,
  decisionFor,
  scopeFor,
} from '../src/permissions.js';

interface OpenApi {
  info: { version: string };
  paths: Record<string, Record<string, { operationId: string; parameters?: { name: string }[] }>>;
  components: { schemas: Record<string, { properties?: Record<string, { enum?: string[] }> }> };
}

const doc = parse(readFileSync(API_FILES.openapi, 'utf8')) as OpenApi;
const tools = (
  JSON.parse(readFileSync(API_FILES.mcpTools, 'utf8')) as {
    tools: { name: string; operationId: string; access: string }[];
  }
).tools;

function operation(id: string) {
  for (const [path, methods] of Object.entries(doc.paths))
    for (const [method, o] of Object.entries(methods))
      if (o.operationId === id) return { method, path, o };
  return undefined;
}

describe('change requests 027, 028 and 031: contracts', () => {
  it('C7 1.1.0: the pause switch is for owners and admins; reports are read with report.view', () => {
    expect(['1.1.0', '1.2.0']).toContain(CONTRACT_VERSION_PERMISSIONS);
    expect(PRINCIPALS.map((p) => decisionFor('automation.pause-all', p))).toEqual([
      'A',
      'A',
      'D',
      'D',
      'D',
      'D',
      'D',
      'D',
    ]);
    expect(AGENT_FORBIDDEN).toContain('automation.pause-all');
    for (const p of PRINCIPALS)
      expect(decisionFor('report.view', p), p).toBe(decisionFor('run.view', p));
    expect(scopeFor('report.view')).toBe('read');
    // 031 D: automation versions go to main under automation.edit; 028 C: who reads and writes reports.
    expect(PERMISSION_RULES.some((r) => r.startsWith('automation-versions:'))).toBe(true);
    expect(PERMISSION_RULES.some((r) => r.startsWith('reports:'))).toBe(true);
  });

  it('C5 1.1.0: paused reasons, the simulated record, the spec hash rule and AnyStepExecutor', () => {
    expect(CONTRACT_VERSION_AUTOMATION).toBe('1.1.0');
    expect([...PAUSED_REASONS]).toEqual([
      'by-person',
      'actor-not-allowed',
      'no-activator',
      'organisation-paused',
    ]);
    const record: StepRunRecord = {
      stepId: 'tell',
      attempt: 1,
      status: 'simulated',
      simulated: { description: 'Test run: would tell the owners. Nothing was sent.' },
    };
    expect(record.simulated?.description).toContain('would tell');
    expect(SPEC_HASH_RULE).toMatch(/^spec-hash: "sha256:"/);
    // Executors of different kinds can be listed together (a type error without AnyStepExecutor).
    const calculate: StepExecutor<'calculate'> = {
      kind: 'calculate',
      execute: async () => ({ status: 'succeeded', output: 1 }),
    };
    const notify: StepExecutor<'notify'> = {
      kind: 'notify',
      execute: async () => ({ status: 'simulated', output: null, description: 'Would tell.' }),
    };
    const executors: AnyStepExecutor[] = [calculate, notify];
    expect(executors.map((e) => e.kind)).toEqual(['calculate', 'notify']);
  });

  it('C5 1.1.0: step services give sources with what they read, and email takes roles', async () => {
    // A type error without change request 028 B: reads return { value, sources }, tool calls
    // { output, sources }, sendEmail takes roles, and entrySource exists.
    const services: Pick<StepServices, 'readBinding' | 'callTool' | 'sendEmail' | 'entrySource'> = {
      readBinding: async () => ({ value: 3, sources: [{ kind: 'external', title: 'Three' }] }),
      callTool: async () => ({ output: { id: 'r1' }, sources: [] }),
      sendEmail: async (to) => {
        expect(to).toEqual({ roles: ['approver'], addresses: [] });
      },
      entrySource: () => null,
    };
    expect(await services.readBinding({ kind: 'constant', value: 3 })).toEqual({
      value: 3,
      sources: [{ kind: 'external', title: 'Three' }],
    });
    expect((await services.callTool('c', 't', {})).output).toEqual({ id: 'r1' });
    await services.sendEmail({ roles: ['approver'], addresses: [] }, 'Subject', 'Body');
    expect(services.entrySource('e')).toBeNull();
  });

  it('C9 events 1.2.0: failures reach run recipients; a step message has its own event', () => {
    expect(['1.2.0', '1.3.0']).toContain(CONTRACT_VERSION_EVENTS);
    expect(EVENTS['automation.run-failed'].audience).toBe('run-recipients');
    expect(EVENTS['automation.message']).toEqual({
      audience: 'named-recipients',
      emailByDefault: false,
      automationTrigger: false,
      title: '{automationName}: {message}',
    });
  });

  it('C9 1.8.0: the pause switch, why an automation is paused, and reading reports', () => {
    // 1.8.0 or later: 1.9.0 (change requests 034 A and 037) and 1.10.0 (change request 038)
    // keep everything checked here.
    expect([
      '1.8.0',
      '1.9.0',
      '1.10.0',
      '1.11.0',
      '1.12.0',
      '1.13.0',
      '1.14.0',
      '1.14.1',
      '1.15.0',
    ]).toContain(doc.info.version);
    expect(operation('pauseOrganisationAutomations')).toMatchObject({
      method: 'post',
      path: '/organisations/{orgId}/automations/pause',
    });
    expect(operation('resumeOrganisationAutomations')).toMatchObject({
      method: 'post',
      path: '/organisations/{orgId}/automations/resume',
    });
    expect(operation('listReports')).toMatchObject({ method: 'get', path: '/reports' });
    expect(operation('listReports')!.o.parameters!.map((p) => p.name)).toEqual([
      'runId',
      'cursor',
      'limit',
    ]);
    expect(operation('getReport')).toMatchObject({ method: 'get', path: '/reports/{reportId}' });
    const schemas = doc.components.schemas;
    expect(schemas.Automation!.properties!.pausedReason!.enum).toEqual([...PAUSED_REASONS]);
    expect(Object.keys(schemas.Organisation!.properties!)).toContain('automationsPaused');
    expect(Object.keys(schemas.ReportSummary!.properties!).sort()).toEqual(
      ['id', 'runId', 'title', 'sectionCount', 'sourceCount', 'createdAt'].sort(),
    );
    expect(Object.keys(schemas.Report!.properties!).sort()).toEqual(
      [
        'id',
        'orgId',
        'runId',
        'automationId',
        'title',
        'sections',
        'sources',
        'resolvedSources',
        'createdAt',
      ].sort(),
    );
    expect(tools.filter((t) => ['list_reports', 'get_report'].includes(t.name))).toEqual([
      expect.objectContaining({ name: 'list_reports', operationId: 'listReports', access: 'read' }),
      expect.objectContaining({ name: 'get_report', operationId: 'getReport', access: 'read' }),
    ]);
    // The pause switch is for people only: no MCP tool reaches it.
    expect(tools.some((t) => t.operationId.endsWith('OrganisationAutomations'))).toBe(false);
  });
});
