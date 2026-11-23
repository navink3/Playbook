/**
 * WP-33: automation generation through the API (C9 generateAutomation and
 * listAutomationRecommendations), sent through handleApiRequest as the route sends it, against
 * real PostgreSQL as hub_app. AI comes through the gateway with the scripted provider.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AutomationSpec } from '@hub/contracts';
import { API_FILES } from '@hub/contracts/data';
import { ScriptedProvider, createAiGateway } from '@hub/ai';
import { GENERATION_PURPOSE, setAiGateway } from '@hub/core';
import {
  AUTOMATION_GENERATION_MCP_TOOLS,
  automationGenerationOperations,
} from './areas/automation-generation';
import { operationById } from './openapi';
import { createApiHarness, type ApiHarness, type Organisation } from './testing/harness';
import { responseIssues } from './validation';

let h: ApiHarness;
let a: Organisation;
let b: Organisation;

beforeAll(async () => {
  h = await createApiHarness();
  a = await h.organisation({ name: 'Harbourline Logistics' });
  b = await h.organisation({ name: 'Copperfield Bakeries' });
});
afterEach(() => setAiGateway(undefined));
afterAll(async () => {
  setAiGateway(undefined);
  await h.close();
});

function spec(steps: AutomationSpec['steps']): AutomationSpec {
  return { specVersion: 1, name: 'Weekly totals', trigger: { kind: 'manual' }, inputs: [], steps };
}

const totals = spec([
  { id: 'total', kind: 'calculate', label: 'Work out the total', config: { expression: '1 + 2' } },
  {
    id: 'tell',
    kind: 'notify',
    label: 'Tell the owners',
    config: { recipients: { roles: ['owner'] }, message: 'The totals are ready.' },
  },
]);

const outsideEmail = spec([
  {
    id: 'mail',
    kind: 'email',
    label: 'Email the bank',
    config: { to: { addresses: ['manager@bank.example'] }, subject: 'Totals', body: 'Attached.' },
  },
]);

function model(...specs: AutomationSpec[]): void {
  const provider = new ScriptedProvider();
  for (const s of specs)
    provider.queue(GENERATION_PURPOSE, { output: { name: s.name, spec: s, assumptions: [] } });
  setAiGateway(createAiGateway({ provider }));
}

const generate = (orgId: string, token: string, body: Record<string, unknown>) =>
  h.call('POST', `/organisations/${orgId}/automations/generate`, { token, body });

async function automationCount(orgId: string, token: string): Promise<number> {
  const listed = await h.call('GET', `/organisations/${orgId}/automations?limit=100`, { token });
  return (listed.body as { items: unknown[] }).items.length;
}

describe('WP-33: automation generation through the API', () => {
  it('a proposal arrives as a draft; invalid AI output is 502 with every problem and nothing is saved', async () => {
    const editor = await h.token(a.editor);
    const description = { from: 'description', description: 'Add up the week and tell us.' };

    model(totals);
    const made = await generate(a.id, editor, description);
    expect(made.status).toBe(201);
    expect(responseIssues(operationById('generateAutomation'), 201, made.body)).toEqual([]);
    expect(made.body).toMatchObject({
      automation: { state: 'draft', generated: true, name: 'Weekly totals' },
      aiUsed: true,
      assumptions: [],
    });

    const before = await automationCount(a.id, editor);
    model(outsideEmail);
    const refused = await generate(a.id, editor, description);
    expect(refused).toMatchObject({
      status: 502,
      body: {
        code: 'AI_OUTPUT_INVALID',
        details: { issues: [expect.objectContaining({ rule: 'consequential-covered' })] },
      },
    });
    // C9 documents the 502 (1.9.0, change request 037), so programs can rely on its shape.
    expect(responseIssues(operationById('generateAutomation'), 502, refused.body)).toEqual([]);
    expect(await automationCount(a.id, editor)).toBe(before);
  });

  it('change request 037: C9 documents 502 and 503, aiCallId and the recommendation fields, and the fork filter', async () => {
    const operation = operationById('generateAutomation');
    expect([...operation.responses.keys()]).toEqual(expect.arrayContaining([201, 502, 503]));
    const editor = await h.token(a.editor);
    const description = { from: 'description', description: 'Add up the week and tell us.' };

    // Without a model: 503, in the documented shape.
    setAiGateway(undefined);
    const unconnected = await generate(a.id, editor, description);
    expect(unconnected).toMatchObject({ status: 503, body: { code: 'AI_NOT_CONNECTED' } });
    expect(responseIssues(operation, 503, unconnected.body)).toEqual([]);

    // With one: the AI call that proposed it, declared in C9.
    model(totals);
    const made = await generate(a.id, editor, description);
    expect(made.status).toBe(201);
    const aiCallId = (made.body as { aiCallId?: string }).aiCallId;
    expect(aiCallId).toEqual(expect.any(String));
    expect(responseIssues(operation, 201, made.body)).toEqual([]);
    expect(
      responseIssues(operation, 201, { ...(made.body as object), aiCallId: 'not an id' }),
    ).not.toEqual([]);

    // Recommendations: the fields the service works out are declared, so the mapping gives them.
    const recommendations = operationById('listAutomationRecommendations');
    const item = {
      title: 'Chase overdue invoices',
      forkRepositoryId: randomUUID(),
      forkName: 'Credit control',
      recipeEntryId: randomUUID(),
      ready: false,
      missing: ['Payment terms'],
      missingRequirementIds: [randomUUID()],
      parametersNotSet: [randomUUID()],
      hasTemplate: true,
    };
    expect(responseIssues(recommendations, 200, { items: [item] })).toEqual([]);
    expect(
      responseIssues(recommendations, 200, { items: [{ ...item, hasTemplate: 'yes' }] }),
    ).not.toEqual([]);
    expect(
      responseIssues(recommendations, 200, {
        items: [{ ...item, missingRequirementIds: ['Payment terms'] }],
      }),
    ).not.toEqual([]);

    // The fork filter is a declared query parameter: checked, and passed to the service.
    const path = `/organisations/${a.id}/automations/recommendations`;
    expect(
      await h.call('GET', `${path}?forkRepositoryId=not-an-id`, { token: editor }),
    ).toMatchObject({
      status: 422,
      body: { code: 'VALIDATION_FAILED', details: { issues: [{ field: '/forkRepositoryId' }] } },
    });
    expect(
      await h.call('GET', `${path}?forkRepositoryId=${randomUUID()}`, { token: editor }),
    ).toMatchObject({ status: 200, body: { items: [] } });
  });

  it('another organisation gets NOT_FOUND from both operations; without AI a description is 503', async () => {
    const bEditor = await h.token(b.editor);
    const aEditor = await h.token(a.editor);
    const repository = await h.call('POST', '/repositories', {
      token: aEditor,
      body: { name: 'Harbourline automations', slug: `harbourline-automations-${Date.now()}` },
    });
    const repositoryId = (repository.body as { id: string }).id;

    model(totals);
    const body = { from: 'description', description: 'Add up the week.' };
    expect(await generate(a.id, bEditor, body)).toMatchObject({
      status: 404,
      body: { code: 'NOT_FOUND' },
    });
    expect(
      await generate(b.id, bEditor, { ...body, forkRepositoryId: repositoryId }),
    ).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    const theirs = await h.call('GET', `/organisations/${a.id}/automations/recommendations`, {
      token: bEditor,
    });
    expect(theirs).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });

    setAiGateway(undefined);
    expect(await generate(b.id, bEditor, body)).toMatchObject({
      status: 503,
      body: { code: 'AI_NOT_CONNECTED' },
    });
    // A recipe needs the playbook and the recipe, each named at its field.
    expect(await generate(b.id, bEditor, { from: 'recipe' })).toMatchObject({
      status: 422,
      body: {
        code: 'VALIDATION_FAILED',
        details: {
          issues: [
            expect.objectContaining({ field: '/forkRepositoryId' }),
            expect.objectContaining({ field: '/recipeEntryId' }),
          ],
        },
      },
    });
  });

  it('a read token lists recommendations but cannot generate; a viewer cannot generate', async () => {
    const readOnly = await h.token(b.editor, ['read']);
    const listed = await h.call('GET', `/organisations/${b.id}/automations/recommendations`, {
      token: readOnly,
    });
    expect(listed).toMatchObject({ status: 200, body: { items: [] } });
    expect(
      responseIssues(operationById('listAutomationRecommendations'), 200, listed.body),
    ).toEqual([]);
    model(totals);
    const body = { from: 'description', description: 'Add up the week.' };
    expect((await generate(b.id, readOnly, body)).status).toBe(403);
    const viewer = await h.token(b.viewer);
    expect((await generate(b.id, viewer, body)).status).toBe(403);
  });

  it('the MCP tool C9 lists for automation generation calls the mapped operation', () => {
    const { tools } = JSON.parse(readFileSync(API_FILES.mcpTools, 'utf8')) as {
      tools: { name: string; operationId: string; access: string }[];
    };
    const operations = new Set(Object.keys(automationGenerationOperations));
    const listed = tools.filter((t) => operations.has(t.operationId));
    expect(Object.fromEntries(listed.map((t) => [t.name, t.operationId]))).toEqual(
      AUTOMATION_GENERATION_MCP_TOOLS,
    );
    expect(listed.map((t) => [t.name, t.access])).toEqual([['generate_automation', 'write']]);
  });
});
