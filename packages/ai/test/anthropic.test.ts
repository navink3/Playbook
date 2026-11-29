/**
 * The Anthropic provider with the SDK's request layer stubbed: a fake fetch answers every
 * request, so the real API is never called and no key is needed.
 */
import Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, SourceRef } from '@playbook/contracts';
import {
  ANTHROPIC_TIERS,
  AnthropicProvider,
  SERVER_FALLBACK_BETA,
  costOfUsage,
  createProvider,
  generateStructured,
  isAiConnected,
  notConnectedProvider,
  type OutputSchema,
  type ProviderRequest,
} from '../src/index.js';
import { createHarness, entry, expectPlaybookError, type Harness } from './fixtures.js';

interface Sent {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

type Reply =
  | { text: string; model?: string; stopReason?: string; usage?: Record<string, unknown> }
  | { status: number; type: string };

function sse(reply: Extract<Reply, { text: string }>, requestedModel: string): string {
  const model = reply.model ?? requestedModel;
  const usage = { input_tokens: 1000, output_tokens: 1, ...reply.usage };
  const events: [string, unknown][] = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'msg_test',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage,
        },
      },
    ],
    [
      'content_block_start',
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ],
    [
      'content_block_delta',
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply.text } },
    ],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: reply.stopReason ?? 'end_turn', stop_sequence: null },
        usage: {
          output_tokens: 200,
          ...(reply.usage?.iterations ? { iterations: reply.usage.iterations } : {}),
        },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ];
  return events
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join('');
}

/** A client whose fetch answers from a queue and records what was sent. */
function fakeClient(replies: Reply[]) {
  const sent: Sent[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push({ url, headers: new Headers(init?.headers), body });
    const reply = replies.shift();
    if (!reply) throw new Error('No reply queued');
    if ('status' in reply)
      return new Response(
        JSON.stringify({ type: 'error', error: { type: reply.type, message: 'refused' } }),
        { status: reply.status, headers: { 'content-type': 'application/json' } },
      );
    return new Response(sse(reply, String(body.model)), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  const client = new Anthropic({
    apiKey: 'test-key-not-real',
    baseURL: 'http://fake-anthropic.invalid',
    fetch,
    maxRetries: 0,
  });
  return { client, sent };
}

const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['summary'],
  properties: { summary: { type: 'string', minLength: 5 } },
} as const satisfies OutputSchema;

const request = (overrides: Partial<ProviderRequest> = {}): ProviderRequest => ({
  purpose: 'answers.ask',
  modelTier: 'standard',
  system: 'System prompt.',
  context: '<source id="source-1" kind="entry">\nTitle: A\nContent:\nB\n</source>',
  task: 'Task:\nSummarise.',
  outputSchema: schema,
  ...overrides,
});

describe('AnthropicProvider', () => {
  it('sends the tier model, effort, structured output format and the prompt; returns text, usage and cost', async () => {
    const { client, sent } = fakeClient([{ text: '{"summary":"Margins fell."}' }]);
    const provider = new AnthropicProvider({ client });
    const result = await provider.generateStructured(request());

    expect(sent).toHaveLength(1);
    const [{ url, headers, body }] = sent as [Sent];
    expect(url).toBe('http://fake-anthropic.invalid/v1/messages');
    expect(headers.get('anthropic-beta')).toBe(SERVER_FALLBACK_BETA);
    expect(body).toMatchObject({
      model: 'claude-sonnet-5-5',
      max_tokens: ANTHROPIC_TIERS.standard.maxTokens,
      stream: true,
      system: 'System prompt.',
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema' } },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: request().context },
            { type: 'text', text: 'Task:\nSummarise.' },
          ],
        },
      ],
    });
    expect(body).not.toHaveProperty('thinking');
    expect(body).not.toHaveProperty('temperature');
    const sentSchema = (body.output_config as { format: { schema: Record<string, unknown> } })
      .format.schema;
    expect(sentSchema).toMatchObject({ type: 'object', additionalProperties: false });
    // Constraints the API cannot enforce become hints; our own validation enforces them.
    expect(sentSchema.properties).toEqual({
      summary: { type: 'string', description: '{minLength: 5}' },
    });

    expect(result).toEqual({
      text: '{"summary":"Margins fell."}',
      model: 'claude-sonnet-5-5',
      refused: false,
      usage: {
        inputTokens: 1000,
        outputTokens: 200,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      costUsd: costOfUsage('claude-sonnet-5-5', { inputTokens: 1000, outputTokens: 200 }),
    });
    expect(result.costUsd).toBeCloseTo((1000 * 2 + 200 * 10) / 1_000_000, 12);
  });

  it('uses the model of each tier, and no fallback beta on the routine tier', async () => {
    const { client, sent } = fakeClient([
      { text: '{"summary":"one"}' },
      { text: '{"summary":"two"}' },
    ]);
    const provider = new AnthropicProvider({ client });
    await provider.generateStructured(request({ modelTier: 'routine' }));
    await provider.generateStructured(request({ modelTier: 'complex' }));
    expect(
      sent.map((s) => [s.body.model, (s.body.output_config as { effort: string }).effort]),
    ).toEqual([
      ['claude-haiku-5-5', 'low'],
      ['claude-opus-5-5', 'high'],
    ]);
    expect(sent[0]!.body).not.toHaveProperty('fallbacks');
    expect(sent[0]!.headers.get('anthropic-beta')).toBeNull();
    expect(sent[1]!.body.fallbacks).toBe('default');
  });

  it('sends a correction as the previous answer and the problems', async () => {
    const { client, sent } = fakeClient([{ text: '{"summary":"Fixed answer"}' }]);
    await new AnthropicProvider({ client }).generateStructured(
      request({ correction: { previousOutput: '{"summary":"x"}', feedback: 'Problems found.' } }),
    );
    expect((sent[0]!.body.messages as unknown[]).slice(1)).toEqual([
      { role: 'assistant', content: '{"summary":"x"}' },
      { role: 'user', content: 'Problems found.' },
    ]);
  });

  it('reports a declined answer, and prices each model a fallback used', async () => {
    const { client } = fakeClient([
      { text: '', stopReason: 'refusal' },
      {
        text: '{"summary":"From the fallback"}',
        model: 'claude-opus-4-8',
        usage: {
          iterations: [
            {
              type: 'message',
              model: 'claude-sonnet-5-5',
              input_tokens: 1000,
              output_tokens: 10,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
              cache_creation: null,
            },
            {
              type: 'fallback_message',
              model: 'claude-opus-4-8',
              input_tokens: 1000,
              output_tokens: 190,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
              cache_creation: null,
            },
          ],
        },
      },
    ]);
    const provider = new AnthropicProvider({ client });
    expect((await provider.generateStructured(request())).refused).toBe(true);
    const result = await provider.generateStructured(request());
    expect(result.model).toBe('claude-opus-4-8');
    expect(result.costUsd).toBeCloseTo(
      (1000 * 2 + 10 * 10) / 1_000_000 + (1000 * 5 + 190 * 25) / 1_000_000,
      12,
    );
  });

  it('turns a refused key into AI_NOT_CONNECTED, a rate limit into RATE_LIMITED, and other failures into INTERNAL', async () => {
    const { client } = fakeClient([
      { status: 401, type: 'authentication_error' },
      { status: 429, type: 'rate_limit_error' },
      { status: 500, type: 'api_error' },
    ]);
    const provider = new AnthropicProvider({ client });
    const auth = await expectPlaybookError(
      provider.generateStructured(request()),
      'AI_NOT_CONNECTED',
    );
    expect(auth.message).not.toContain('test-key');
    await expectPlaybookError(provider.generateStructured(request()), 'RATE_LIMITED');
    await expectPlaybookError(provider.generateStructured(request()), 'INTERNAL');
  });

  it('is chosen only when ANTHROPIC_API_KEY is set', () => {
    expect(createProvider({ ANTHROPIC_API_KEY: '' })).toBe(notConnectedProvider);
    expect(createProvider({ ANTHROPIC_API_KEY: '   ' })).toBe(notConnectedProvider);
    expect(createProvider({})).toBe(notConnectedProvider);
    expect(isAiConnected({ ANTHROPIC_API_KEY: '' })).toBe(false);
    const provider = createProvider({ ANTHROPIC_API_KEY: 'sk-test-not-real' });
    expect(provider).toBeInstanceOf(AnthropicProvider);
    expect(provider.connected).toBe(true);
    expect(createProvider({ ANTHROPIC_API_KEY: 'sk-test-not-real' })).toBe(provider);
    expect(() => new AnthropicProvider({ apiKey: '' })).toThrow(
      expect.objectContaining({ code: 'AI_NOT_CONNECTED' }),
    );
  });
});

describe('generateStructured with the Anthropic provider', () => {
  let h: Harness;
  let actor: Actor;
  let source: SourceRef;

  beforeAll(async () => {
    h = await createHarness();
    const orgId = await h.createOrganisation();
    actor = await h.createMember(orgId, 'editor');
    const repository = await h.createRepository(orgId, actor.id);
    const e = entry({ title: 'Price for value' });
    source = {
      kind: 'entry',
      repositoryId: repository,
      entryId: e.id,
      commitId: await h.createVersion(repository, orgId, actor, [e]),
    };
  });

  afterAll(async () => {
    await h?.close();
  });

  it('logs the provider, the model that answered, tokens and cost', async () => {
    const { client, sent } = fakeClient([
      { text: '{"summary":"no"}' },
      { text: '{"summary":"Prices follow value."}' },
    ]);
    const result = await generateStructured<{ summary: string }>(
      h.db,
      actor,
      {
        purpose: 'answers.ask',
        system: 'Answer from the sources.',
        sources: [source],
        outputSchema: schema,
        modelTier: 'complex',
      },
      { provider: new AnthropicProvider({ client }) },
    );
    expect(result.output).toEqual({ summary: 'Prices follow value.' });
    expect(result.attempts).toBe(2);
    expect(sent).toHaveLength(2);
    expect(
      String((sent[0]!.body.messages as { content: { text: string }[] }[])[0]!.content[0]!.text),
    ).toContain('Price for value');
    const [row] = await h.aiCalls(actor.orgId);
    const cost = 2 * costOfUsage('claude-opus-5-5', { inputTokens: 1000, outputTokens: 200 });
    expect(row).toMatchObject({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      input_tokens: 2000,
      output_tokens: 400,
      cost_usd: cost.toFixed(6),
      status: 'succeeded',
      sources: [source],
    });
  });
});
