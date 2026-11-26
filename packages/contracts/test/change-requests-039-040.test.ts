/**
 * Change requests 039 and 040: changing an automation's name and description (C9 1.11.0), and
 * the screen that confirms an email address (C10 screens 1.2.0).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { API_FILES } from '../src/data.js';
import { CONTRACT_VERSION_SCREENS, SCREENS } from '../src/screens.js';

interface OpenApi {
  info: { version: string };
  paths: Record<string, Record<string, { operationId: string; requestBody?: unknown }>>;
  components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
}

const doc = parse(readFileSync(API_FILES.openapi, 'utf8')) as OpenApi;
const tools = (
  JSON.parse(readFileSync(API_FILES.mcpTools, 'utf8')) as {
    tools: { name: string; operationId: string; access: string }[];
  }
).tools;

describe('change requests 039 and 040: contracts', () => {
  it('C9 1.11.0: an automation’s name and description change through updateAutomation', () => {
    expect(['1.11.0', '1.12.0', '1.13.0', '1.14.0', '1.14.1', '1.15.0']).toContain(
      doc.info.version,
    );
    const update = doc.paths['/automations/{automationId}']?.patch;
    expect(update?.operationId).toBe('updateAutomation');
    expect(Object.keys(doc.components.schemas.AutomationUpdate!.properties!).sort()).toEqual([
      'description',
      'message',
      'name',
    ]);
    expect(doc.components.schemas.Automation!.properties).toHaveProperty('description');
    expect(tools.find((t) => t.name === 'rename_automation')).toEqual(
      expect.objectContaining({ operationId: 'updateAutomation', access: 'write' }),
    );
  });

  it('C10 screens 1.2.0: confirming an email address is a signed-out screen', () => {
    expect(['1.2.0', '1.3.0', '1.4.0', '1.5.0']).toContain(CONTRACT_VERSION_SCREENS);
    expect(SCREENS.find((s) => s.id === 'verify-email')).toMatchObject({
      path: '/verify-email',
      title: 'Confirm your email address',
      public: true,
    });
  });
});
