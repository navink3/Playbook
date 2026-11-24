/**
 * Security review S-08: every response carries headers that stop framing and content sniffing,
 * and HSTS when the Hub is served over HTTPS. The browser test (tests/e2e/identity.spec.ts)
 * checks the same headers on a real page.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import config, { loadWorkspaceSettings, securityHeaders } from '../next.config';

const asMap = (headers: { key: string; value: string }[]) =>
  Object.fromEntries(headers.map((h) => [h.key.toLowerCase(), h.value]));

describe('security review S-08: security headers', () => {
  it('refuses framing and sniffing, limits Referer, and sends HSTS only over HTTPS', () => {
    const local = asMap(securityHeaders('http://localhost:3000'));
    expect(local).toEqual({
      'x-frame-options': 'DENY',
      'content-security-policy': "frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
    });
    expect(asMap(securityHeaders('https://hub.example.com'))).toEqual({
      ...local,
      'strict-transport-security': 'max-age=31536000',
    });
    expect(asMap(securityHeaders(undefined))).toEqual(local);
  });

  it('applies them to every path and does not announce Next.js', async () => {
    expect(config.poweredByHeader).toBe(false);
    const rules = await config.headers!();
    expect(rules).toHaveLength(1);
    expect(rules[0]!.source).toBe('/:path*');
    expect(asMap(rules[0]!.headers)['x-frame-options']).toBe('DENY');
  });
});

describe('review finding 10: the build reads the workspace settings', () => {
  const NAMES = ['APP_URL', 'REVIEW_FINDING_10_ONLY_IN_FILE'] as const;
  const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
  let folder: string | undefined;

  afterEach(() => {
    for (const name of NAMES)
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    if (folder) rmSync(folder, { recursive: true, force: true });
    folder = undefined;
  });

  it('reads the nearest .env above the app, so an https APP_URL there gives the HTTPS header', () => {
    folder = mkdtempSync(join(tmpdir(), 'hub-settings-'));
    const app = join(folder, 'apps', 'web');
    mkdirSync(app, { recursive: true });
    writeFileSync(
      join(folder, '.env'),
      'APP_URL=https://hub.example.com\nREVIEW_FINDING_10_ONLY_IN_FILE=yes\n',
    );
    delete process.env.APP_URL;
    expect(loadWorkspaceSettings(app)).toBe(join(folder, '.env'));
    expect(process.env.REVIEW_FINDING_10_ONLY_IN_FILE).toBe('yes');
    expect(asMap(securityHeaders(process.env.APP_URL))['strict-transport-security']).toBe(
      'max-age=31536000',
    );
  });

  it('never replaces a setting that is already made', () => {
    folder = mkdtempSync(join(tmpdir(), 'hub-settings-'));
    writeFileSync(join(folder, '.env'), 'APP_URL=https://from-the-file.example\n');
    process.env.APP_URL = 'http://localhost:3100';
    loadWorkspaceSettings(folder);
    expect(process.env.APP_URL).toBe('http://localhost:3100');
  });
});
