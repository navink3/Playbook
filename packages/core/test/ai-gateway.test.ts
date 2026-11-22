/**
 * The AI gateway (change request 022 C) against real PostgreSQL as hub_app.
 *
 * Core never imports @hub/ai: it calls aiGateway(), which answers AI_NOT_CONNECTED until a
 * gateway is registered. These tests register one from @hub/ai backed by the scripted provider
 * (@hub/ai is a devDependency of @hub/core for that), check the lint rule that refuses @hub/ai
 * imports in packages/core/src, and walk core's import graph to show there is no load-order cycle.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HubError, type Actor, type SourceRef } from '@hub/contracts';
import { withActor } from '@hub/db';
import { ScriptedProvider, createAiGateway, listAiCalls } from '@hub/ai';
import {
  aiGateway,
  asHubError,
  isAuthoringAiConnected,
  notConnectedAiGateway,
  setAiGateway,
  type AiStructuredRequest,
} from '../src/index.js';
import { createHarness, expectHubError, type Harness } from './fixtures.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const answerSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['summary'],
  properties: { summary: { type: 'string', minLength: 5 } },
};

const external: SourceRef = { kind: 'external', title: 'Pricing in distribution, 2026' };

const request = (purpose: string): AiStructuredRequest => ({
  purpose,
  modelTier: 'routine',
  system: 'Summarise the source.',
  sources: [external],
  outputSchema: answerSchema,
});

let h: Harness;
let editor: Actor;

beforeAll(async () => {
  h = await createHarness();
  const orgId = await h.createOrganisation({ name: 'Gateway test' });
  editor = await h.createMember(orgId, 'editor');
});

afterEach(() => setAiGateway(undefined));

afterAll(async () => {
  await h?.close();
});

const callsFor = async (purpose: string) =>
  (await withActor(h.db, editor, (tx) => listAiCalls(tx, editor.orgId))).filter(
    (c) => c.purpose === purpose,
  );

describe('the AI gateway', () => {
  it('without a registered gateway, every AI call is AI_NOT_CONNECTED and nothing is logged', async () => {
    expect(aiGateway()).toBe(notConnectedAiGateway);
    expect(aiGateway().isConnected()).toBe(false);
    expect(await isAuthoringAiConnected()).toBe(false);
    await expectHubError(
      aiGateway().generateStructured(h.db, editor, request('test.no-gateway')),
      'AI_NOT_CONNECTED',
    );
    expect(await callsFor('test.no-gateway')).toEqual([]);

    // Removing a registered gateway goes back to the same answer.
    setAiGateway(createAiGateway({ provider: new ScriptedProvider() }));
    expect(aiGateway()).not.toBe(notConnectedAiGateway);
    setAiGateway(undefined);
    expect(aiGateway()).toBe(notConnectedAiGateway);
  });

  it('the registered gateway logs the call in ai_calls and returns only validated output', async () => {
    const provider = new ScriptedProvider()
      .queue('test.gateway', { output: { summary: 'Margins fall without an owner.' } })
      // Fails its schema twice: never returned.
      .queue('test.gateway-invalid', { output: { summary: 'x' } }, { output: { other: true } });
    setAiGateway(createAiGateway({ provider }));
    expect(aiGateway().isConnected()).toBe(true);
    expect(await isAuthoringAiConnected()).toBe(true);

    const result = await aiGateway().generateStructured<{ summary: string }>(
      h.db,
      editor,
      request('test.gateway'),
    );
    expect(result.output).toEqual({ summary: 'Margins fall without an owner.' });
    expect(result.sources).toEqual([
      { id: 'source-1', source: external, label: expect.any(String) },
    ]);
    const [logged] = await callsFor('test.gateway');
    expect(logged).toMatchObject({
      id: result.aiCallId,
      status: 'succeeded',
      actorId: editor.id,
      sources: [external],
    });
    const [sent] = provider.requestsFor('test.gateway');
    expect(sent!.modelTier).toBe('routine');
    expect(sent!.system).toContain('Summarise the source.');

    await expectHubError(
      aiGateway().generateStructured(h.db, editor, request('test.gateway-invalid')),
      'AI_OUTPUT_INVALID',
    );
    expect((await callsFor('test.gateway-invalid')).map((c) => c.status)).toEqual([
      'output-invalid',
    ]);

    // A call's own readers are used for their kinds, read in the actor's transaction.
    provider.queue('test.gateway-readers', { output: { summary: 'Read by the caller.' } });
    const seen: string[] = [];
    await aiGateway().generateStructured(h.db, editor, {
      ...request('test.gateway-readers'),
      readers: {
        external: async (_tx, actor, source) => {
          seen.push(`${actor.id}:${source.title}`);
          return { label: source.title, text: 'The text the caller read.' };
        },
      },
    });
    expect(seen).toEqual([`${editor.id}:Pricing in distribution, 2026`]);
    expect(provider.requestsFor('test.gateway-readers')[0]!.context).toContain(
      'The text the caller read.',
    );

    // Not connected through the gateway: refused and logged as not-connected.
    setAiGateway(createAiGateway({ provider: new ScriptedProvider({ connected: false }) }));
    await expectHubError(
      aiGateway().generateStructured(h.db, editor, request('test.gateway-offline')),
      'AI_NOT_CONNECTED',
    );
    expect((await callsFor('test.gateway-offline')).map((c) => c.status)).toEqual([
      'not-connected',
    ]);
  });

  it('errors crossing the gateway are HubErrors of the caller’s copy, though the gateway’s code is another copy', async () => {
    // What another loaded copy of @hub/contracts throws (Next.js compiles instrumentation.ts and
    // the routes separately): the same shape, a different class.
    class ForeignHubError extends Error {
      constructor(
        readonly code: string,
        readonly field?: string,
      ) {
        super(`foreign ${code}`);
        this.name = 'HubError';
      }
    }
    const rebuilt = asHubError(new ForeignHubError('NOT_FOUND', '/x'));
    expect(rebuilt).toBeInstanceOf(HubError);
    expect(rebuilt).toMatchObject({ code: 'NOT_FOUND', field: '/x', message: 'foreign NOT_FOUND' });
    const plain = new Error('boom');
    expect(asHubError(plain)).toBe(plain);
    expect(asHubError(new ForeignHubError('NOT_A_CODE'))).toBeInstanceOf(ForeignHubError);

    // Out of the gateway: the caller can tell AI_NOT_CONNECTED from a crash.
    setAiGateway({
      isConnected: () => false,
      generateStructured: async () => {
        throw new ForeignHubError('AI_NOT_CONNECTED');
      },
    });
    const out = await aiGateway()
      .generateStructured(h.db, editor, request('test.foreign'))
      .catch((error: unknown) => error);
    expect(out).toBeInstanceOf(HubError);
    expect(out).toMatchObject({ code: 'AI_NOT_CONNECTED' });

    // Into the gateway: a caller's reader refusing a source is NOT_FOUND, not an internal error.
    const provider = new ScriptedProvider();
    setAiGateway(createAiGateway({ provider }));
    await expectHubError(
      aiGateway().generateStructured(h.db, editor, {
        ...request('test.foreign-reader'),
        readers: {
          external: async () => {
            throw new ForeignHubError('NOT_FOUND');
          },
        },
      }),
      'NOT_FOUND',
    );
    expect(provider.requests).toHaveLength(0);
  });

  it('the lint rule refuses any import of @hub/ai in packages/core/src', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const lint = async (code: string, filePath = 'packages/core/src/authoring/probe.ts') => {
      const [result] = await eslint.lintText(code, { filePath });
      return result!.messages.filter(
        (m) =>
          (m.ruleId === 'no-restricted-imports' || m.ruleId === 'no-restricted-syntax') &&
          m.message.includes('never imports @hub/ai'),
      ).length;
    };
    const imports = [
      "import { createAiGateway } from '@hub/ai';\nexport const x = createAiGateway;\n",
      "import type { AiProvider } from '@hub/ai';\nexport type X = AiProvider;\n",
      "export { createAiGateway } from '@hub/ai';\n",
      "export * from '@hub/ai';\n",
      "export const load = () => import('@hub/ai');\n",
      "import { x } from '@hub/ai/models';\nexport const y = x;\n",
    ];
    for (const code of imports) expect(await lint(code), code).toBe(1);
    // Elsewhere, and for other packages, nothing is refused.
    expect(await lint(imports[0]!, 'apps/web/src/instrumentation.ts')).toBe(0);
    expect(
      await lint("import { HubError } from '@hub/contracts';\nexport const e = HubError;\n"),
    ).toBe(0);
    // And core as it stands has none.
    const results = await eslint.lintFiles(['packages/core/src']);
    expect(
      results.flatMap((r) => r.messages).filter((m) => m.message.includes('never imports @hub/ai')),
    ).toEqual([]);
  });

  it('has no load-order cycle: nothing @hub/core loads reaches @hub/ai', () => {
    const packages = new Map(
      readdirSync(join(ROOT, 'packages')).flatMap((dir) => {
        const file = join(ROOT, 'packages', dir, 'package.json');
        if (!existsSync(file)) return [];
        const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
          name: string;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        return [[manifest.name, { dir: join(ROOT, 'packages', dir), manifest }] as const];
      }),
    );

    // Declared: @hub/ai is a devDependency of @hub/core only, never a dependency of anything core
    // depends on.
    const core = packages.get('@hub/core')!;
    expect(core.manifest.dependencies?.['@hub/ai']).toBeUndefined();
    expect(core.manifest.devDependencies?.['@hub/ai']).toBe('1.0.0');
    const reached = new Set<string>();
    const visitPackage = (name: string) => {
      if (reached.has(name) || !packages.has(name)) return;
      reached.add(name);
      for (const dep of Object.keys(packages.get(name)!.manifest.dependencies ?? {}))
        visitPackage(dep);
    };
    visitPackage('@hub/core');
    expect(reached.has('@hub/ai')).toBe(false);

    // Loaded: every module reachable from core's entry point, through relative imports and
    // workspace packages, static or dynamic, type-only included.
    const seen = new Set<string>();
    const specifiers: string[] = [];
    const resolveLocal = (from: string, spec: string): string | undefined => {
      const base = resolve(dirname(from), spec);
      const candidates = [
        base.replace(/\.js$/, '.ts'),
        base.replace(/\.js$/, '.tsx'),
        base,
        `${base}.ts`,
        join(base, 'index.ts'),
      ];
      return candidates.find((c) => existsSync(c) && c.match(/\.(ts|tsx|mts|js|mjs)$/));
    };
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const info = ts.preProcessFile(readFileSync(file, 'utf8'), true, true);
      for (const { fileName: spec } of info.importedFiles) {
        specifiers.push(spec);
        if (spec.startsWith('.')) {
          const target = resolveLocal(file, spec);
          if (target) visit(target);
        } else if (spec.startsWith('@hub/')) {
          const name = spec.split('/').slice(0, 2).join('/');
          const target = packages.get(name);
          if (target) visit(join(target.dir, 'src', 'index.ts'));
        }
      }
    };
    visit(join(core.dir, 'src', 'index.ts'));
    expect(seen.size).toBeGreaterThan(50);
    expect(specifiers.filter((s) => s === '@hub/ai' || s.startsWith('@hub/ai/'))).toEqual([]);
    expect([...seen].filter((f) => f.startsWith(packages.get('@hub/ai')!.dir))).toEqual([]);
  });
});
