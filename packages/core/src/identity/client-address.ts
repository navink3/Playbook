/**
 * The visitor's network address, worked out in one place (security review S-01) for core's
 * sign-in limits, the REST API and the MCP endpoint, and handed to Better Auth.
 *
 * TRUSTED_PROXY_HOPS says how many web servers in front of the Hub add the address they saw to
 * the end of X-Forwarded-For (Caddy, nginx with $proxy_add_x_forwarded_for, a load balancer).
 * With N hops, the visitor is the N-th address from the right: everything to its left was
 * written by the visitor and is never trusted.
 *
 * With 0 (the default) no forwarding header is trusted at all, and the visitor is the
 * connection's own address. Next.js gives the application no way to read that (it only puts it
 * into X-Forwarded-For when the visitor did not send one, so the two cannot be told apart), so the
 * server reads it itself: readConnectionAddresses(), called once at start-up (instrumentation.ts),
 * writes each request's connection address into CONNECTION_ADDRESS_HEADER before Next.js sees the
 * request, replacing whatever a visitor sent under that name. Without the hook (a test, another
 * runtime) the header is never trusted and every visitor counts as the one shared, unknown
 * address. A hosted copy behind an HTTPS server sets TRUSTED_PROXY_HOPS=1, as there the
 * connection is always the proxy's (docs/operations/hosting.md).
 *
 * An address that cannot be worked out is null, and every limit counts null as one shared
 * address (UNKNOWN_ADDRESS), never as "no limit".
 */
import http from 'node:http';
import { isIP } from 'node:net';
import { setting } from './environment.js';

/** The header core sets, with the address worked out here, on everything it hands Better Auth. */
export const CLIENT_ADDRESS_HEADER = 'x-hub-client-address';
/** The header the start-up hook sets to each request's connection address. */
export const CONNECTION_ADDRESS_HEADER = 'x-hub-connection-address';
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

// Shared through globalThis: the start-up code and the request handlers may load separate copies
// of this module (as the AI gateway's registry is).
const HOOKED = Symbol.for('hub.core.connection-addresses');
type Hooked = { [HOOKED]?: boolean };

/**
 * Makes each request's connection address readable (TRUSTED_PROXY_HOPS 0): every Node.js HTTP
 * server in this process sets CONNECTION_ADDRESS_HEADER on a request, to the address of the
 * connection it arrived on, before anything else handles it. A value a visitor sent under that
 * name is replaced, or removed when the address is not known. Safe to call more than once.
 */
export function readConnectionAddresses(): void {
  const holder = globalThis as Hooked;
  if (holder[HOOKED]) return;
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (this: http.Server, event: string, ...args: unknown[]) {
    if (event === 'request') {
      const request = args[0] as http.IncomingMessage;
      const address = request.socket?.remoteAddress;
      if (address) request.headers[CONNECTION_ADDRESS_HEADER] = address;
      else delete request.headers[CONNECTION_ADDRESS_HEADER];
    }
    return Reflect.apply(emit, this, [event, ...args]) as boolean;
  } as typeof emit;
  holder[HOOKED] = true;
}

/** Whether readConnectionAddresses() has run in this process. */
export function connectionAddressesRead(): boolean {
  return (globalThis as Hooked)[HOOKED] === true;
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
  if (hops === 0)
    return connectionAddressesRead()
      ? normalise(headers.get(CONNECTION_ADDRESS_HEADER) ?? '')
      : null;
  const chain = (headers.get('x-forwarded-for') ?? '').split(',');
  if (chain.length < hops) return null;
  return normalise(chain[chain.length - hops]);
}

/** The key a limit counts an address under: the address, or the one shared unknown address. */
export function addressKey(address: string | null): string {
  return address ?? UNKNOWN_ADDRESS;
}
