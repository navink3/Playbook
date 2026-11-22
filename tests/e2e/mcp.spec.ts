/**
 * WP-23 browser test: a person finds "Connect Claude Code" on Settings, AI tools and access, with
 * the exact command for this app's own address, creates a token there, and the MCP server at
 * /mcp answers a Claude Code style session with it (initialize, tools/list, a tool call).
 */
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect as baseExpect, test, type APIRequestContext, type Page } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 60_000 });

const run = randomBytes(4).toString('hex');
const PASSWORD = 'a long browser test password';
const ORGANISATION = `Wrenfield Analytics ${run}`;

async function axeViolations(page: Page) {
  const require = createRequire(import.meta.url);
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const browser = globalThis as unknown as {
      axe: { run: (context: unknown) => Promise<unknown> };
      document: unknown;
    };
    const result = (await browser.axe.run(browser.document)) as {
      violations: { id: string; nodes: { target: string[] }[] }[];
    };
    return result.violations.map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
    );
  });
}

async function signUpWithOrganisation(page: Page) {
  await page.goto('/sign-up');
  await page.getByLabel('Your name').fill('Mina Maker');
  await page.getByLabel('Work email address').fill(`wp23-e2e-${run}@example.test`);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/organisations\/new$/);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Organisation name').fill(ORGANISATION);
  await expect(page.getByLabel('Organisation name')).toHaveValue(ORGANISATION);
  await page.getByRole('button', { name: 'Create organisation' }).click();
  await expect(page).toHaveURL(/\/settings$/);
}

let rpcId = 0;

/** One JSON-RPC message to /mcp, as Claude Code sends it over streamable HTTP. */
async function mcp(
  request: APIRequestContext,
  secret: string,
  method: string,
  params: Record<string, unknown> = {},
) {
  const response = await request.post('/mcp', {
    headers: {
      authorization: `Bearer ${secret}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
    },
    data: { jsonrpc: '2.0', id: (rpcId += 1), method, params },
    maxRedirects: 0,
  });
  const text = await response.text();
  const data = (response.headers()['content-type'] ?? '').includes('text/event-stream')
    ? text
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('')
    : text;
  return { status: response.status(), body: JSON.parse(data || '{}') as Record<string, unknown> };
}

test('Connect Claude Code: the command for this address, a token, and a working MCP session', async ({
  page,
  baseURL,
}) => {
  await signUpWithOrganisation(page);
  await page.goto('/settings/access');
  await expect(page.getByRole('heading', { name: 'Connect Claude Code' })).toBeVisible();
  const address = `${baseURL}/mcp`;
  await expect(
    page.getByText(
      `claude mcp add --transport http hub ${address} --header "Authorization: Bearer YOUR_TOKEN"`,
    ),
  ).toBeVisible();

  // A token that may read and write, made on the same screen.
  await page.getByRole('textbox', { name: /^Name/ }).first().fill('Claude Code on my laptop');
  await page.getByRole('radio', { name: 'You', exact: true }).check();
  for (const scope of ['Read', 'Write'])
    await page.getByRole('checkbox', { name: new RegExp(`^${scope}`) }).check();
  await page.getByRole('button', { name: 'Create token' }).click();
  await expect(page.getByText('Copy your new token now. You will not see it again.')).toBeVisible();
  const secret = await page.getByRole('textbox', { name: 'Claude Code on my laptop' }).inputValue();
  expect(secret).toMatch(/^hub_/);
  expect(await axeViolations(page)).toEqual([]);

  // The MCP server answers as Claude Code connects: introduce, list the tools, call one.
  const request = page.request;
  const init = await mcp(request, secret, 'initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'claude-code', version: '2.0.0' },
  });
  expect(init.status).toBe(200);
  expect(init.body.result).toMatchObject({ serverInfo: { name: 'the-hub' } });
  const list = await mcp(request, secret, 'tools/list');
  const names = (list.body.result as { tools: { name: string }[] }).tools.map((t) => t.name);
  expect(names).toEqual(
    expect.arrayContaining(['search_library', 'create_draft', 'propose_change', 'get_brain']),
  );
  const units = await mcp(request, secret, 'tools/call', {
    name: 'list_units',
    arguments: { limit: 3 },
  });
  const result = units.body.result as { content: { text: string }[]; isError?: boolean };
  expect(result.isError ?? false).toBe(false);
  expect((JSON.parse(result.content[0]!.text) as { items: unknown[] }).items).toHaveLength(3);
  // Without the token there is nothing.
  const refused = await request.post('/mcp', {
    headers: { 'content-type': 'application/json' },
    data: { jsonrpc: '2.0', id: 0, method: 'tools/list' },
    maxRedirects: 0,
  });
  expect(refused.status()).toBe(401);
});

// A program such as Claude Code sends no session cookie. The screens' sign-in redirect
// (apps/web/src/proxy.ts) still covers /mcp until its matcher leaves /mcp out, as it leaves out
// /api: change request 025. Until then this test is expected to fail, and is marked so.
test('a program with no session reaches /mcp with its token alone', async ({
  playwright,
  baseURL,
}) => {
  test.fixme(true, 'Needs change request 025 (the sign-in redirect leaves /mcp out).');
  const request = await playwright.request.newContext({ baseURL: baseURL! });
  const response = await request.post('/mcp', {
    headers: { 'content-type': 'application/json', authorization: 'Bearer hub_unknown' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    maxRedirects: 0,
  });
  expect(response.status()).toBe(401);
  await request.dispose();
});
