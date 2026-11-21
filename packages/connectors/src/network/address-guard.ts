/**
 * Outgoing requests to apps (C6 rule 3: a declared web request to the connector's own host). The
 * runtime refuses private, loopback, link-local and other non-public addresses, checked on the
 * literal host, on what the host resolves to before the call, and again on the address actually
 * connected to (see transport.ts), so a name that changes its answer cannot slip through.
 */
import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { HubError } from '@hub/contracts';

/** Resolves a host name to every address it has. */
export type AddressLookup = (hostname: string) => Promise<{ address: string; family: number }[]>;

export const defaultLookup: AddressLookup = (hostname) =>
  dnsLookup(hostname, { all: true, verbatim: true });

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(network, prefix, 'ipv6');

/** The IPv4 address inside an IPv4-mapped, IPv4-compatible or NAT64 IPv6 address, if any. */
function embeddedIpv4(address: string): string | undefined {
  const lower = address.toLowerCase();
  const dotted = /^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted) return dotted[1];
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const high = parseInt(hex[1]!, 16);
    const low = parseInt(hex[2]!, 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return undefined;
}

/** Whether an IP address is not on the public internet: private, loopback, link-local and so on. */
export function isNonPublicAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(bare);
  if (family === 4) return blocked.check(bare, 'ipv4');
  if (family === 6) {
    const v4 = embeddedIpv4(bare);
    if (v4) return blocked.check(v4, 'ipv4');
    return blocked.check(bare, 'ipv6');
  }
  return true;
}

export function addressRefused(): HubError {
  return new HubError('CONNECTION_FAILED', {
    message: "This app's address is not allowed. The Hub only calls apps on the public internet.",
  });
}

export interface OutgoingUrlPolicy {
  /** Allow loopback and private addresses, and plain http. Only for the built-in test app. */
  allowLocal: boolean;
  lookup: AddressLookup;
}

/**
 * Throws CONNECTION_FAILED unless the URL is https on a public host. Host names are resolved and
 * every address they resolve to must be public.
 */
export async function checkOutgoingUrl(url: URL, policy: OutgoingUrlPolicy): Promise<void> {
  if (url.username || url.password) throw addressRefused();
  if (policy.allowLocal) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw addressRefused();
    return;
  }
  if (url.protocol !== 'https:') throw addressRefused();
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isNonPublicAddress(host)) throw addressRefused();
    return;
  }
  if (host === 'localhost' || host.endsWith('.localhost') || !host.includes('.'))
    throw addressRefused();
  let addresses: { address: string }[];
  try {
    addresses = await policy.lookup(host);
  } catch {
    throw new HubError('CONNECTION_FAILED');
  }
  if (addresses.length === 0 || addresses.some((a) => isNonPublicAddress(a.address)))
    throw addressRefused();
}
