/**
 * Security review S-08: every response carries headers that stop framing and content sniffing,
 * and HSTS when the Hub is served over HTTPS. The browser test (tests/e2e/identity.spec.ts)
 * checks the same headers on a real page.
 */
import { describe, expect, it } from 'vitest';
import config, { securityHeaders } from '../next.config';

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
