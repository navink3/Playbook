/**
 * The visitor's network address, worked out in one place (security review S-01) for core's
 * sign-in limits, the REST API and the MCP endpoint, and handed to Better Auth.
 *
 * TRUSTED_PROXY_HOPS says how many web servers in front of the Hub add the address they saw to
 * the end of X-Forwarded-For (Caddy, nginx with $proxy_add_x_forwarded_for, a load balancer).
 * With N hops, the visitor is the N-th address from the right: everything to its left was
 * written by the visitor and is never trusted.
 *
 * With 0 (the default) no forwarding header is trusted at all. The Hub then has to use the
 * connection's own address, but Next.js gives the application no way to read it: it only puts
 * it into X-Forwarded-For when the visitor did not send one, so the two cannot be told apart.
 * Every visitor therefore counts as the one shared, unknown address. That is right on a laptop
 * (everyone is 127.0.0.1) and safe anywhere; a hosted copy sets TRUSTED_PROXY_HOPS=1 behind its
 * HTTPS server (docs/operations/hosting.md).
 *
 * An address that cannot be worked out is null, and every limit counts null as one shared
 * address (UNKNOWN_ADDRESS), never as "no limit".
 */
import { isIP } from 'node:net';
import { setting } from './environment.js';

/** The header core sets, with the address worked out here, on everything it hands Better Auth. */
export const CLIENT_ADDRESS_HEADER = 'x-hub-client-address';
/** The key limits use for requests whose address is not known: one shared allowance. */
export const UNKNOWN_ADDRESS = 'unknown';

let override: number | undefined;

function parseHops(raw: string): number {
  const hops = Number(raw);
  if (!Number.isInteger(hops) || hops < 0 || hops > 10)
    throw new Error(
      `TRUSTED_PROXY_HOPS must be a whole number from 0 to 10 (the web servers in front of the Hub), not "${raw}".`,
    );
  return hops;
}

/** How many proxies in front of the Hub add to X-Forwarded-For (TRUSTED_PROXY_HOPS, default 0). */
export function trustedProxyHops(): number {
  return override ?? parseHops(setting('TRUSTED_PROXY_HOPS', '0'));
}

/** Sets the number of trusted proxy hops, or goes back to the setting with undefined. For tests. */
export function setTrustedProxyHops(hops: number | undefined): void {
  override = hops === undefined ? undefined : parseHops(String(hops));
}

/** An address without an IPv4-mapped IPv6 prefix, or null when it is not an IP address. */
function normalise(value: string | undefined): string | null {
  const trimmed = value?.trim().replace(/^\[(.*)\]$/, '$1');
  if (!trimmed) return null;
  const plain = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(trimmed)?.[1] ?? trimmed;
  return isIP(plain) ? plain.toLowerCase() : null;
}

/**
 * The visitor's address from a request's headers, by the rule above, or null when it cannot be
 * known. Never the value a visitor wrote themselves.
 */
export function clientAddress(
  headers: { get(name: string): string | null },
  hops: number = trustedProxyHops(),
): string | null {
  if (hops === 0) return null;
  const chain = (headers.get('x-forwarded-for') ?? '').split(',');
  if (chain.length < hops) return null;
  return normalise(chain[chain.length - hops]);
}

/** The key a limit counts an address under: the address, or the one shared unknown address. */
export function addressKey(address: string | null): string {
  return address ?? UNKNOWN_ADDRESS;
}
