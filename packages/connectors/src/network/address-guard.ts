/**
 * Outgoing requests to apps (a declared web request to the connector's own host). The runtime
 * refuses private, loopback, link-local and other non-public addresses, checked on the literal
 * host, on what the host resolves to before the call, and again on the address actually connected
 * to (see transport.ts), so a name that changes its answer cannot slip through.
 */
import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { PlaybookError } from '@playbook/contracts';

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
  // Local-use NAT64 (RFC 8215): translated to an address on the operator's own network.
  ['64:ff9b:1::', 48],
  // Teredo (RFC 4380) carries an IPv4 server and client address; never an app's own host.
  ['2001::', 32],
  ['2001:2::', 48],
  // ORCHID and ORCHIDv2: identifiers, not routable addresses.
  ['2001:10::', 28],
  ['2001:20::', 28],
  ['2001:db8::', 32],
  ['3fff::', 20],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(network, prefix, 'ipv6');

/** The 16 bytes of an IPv6 address in any of its written forms, or undefined. */
function ipv6Bytes(address: string): number[] | undefined {
  let text = address.toLowerCase();
  const tail: number[] = [];
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    if (isIP(dotted[2]!) !== 4) return undefined;
    tail.push(...dotted[2]!.split('.').map(Number));
    text = dotted[1]!.endsWith('::') ? dotted[1]! : dotted[1]!.slice(0, -1);
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  const total = 8 - tail.length / 2;
  const missing = total - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return undefined;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  const bytes: number[] = [];
  for (const group of all) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return undefined;
    const value = parseInt(group, 16);
    bytes.push(value >> 8, value & 255);
  }
  bytes.push(...tail);
  return bytes.length === 16 ? bytes : undefined;
}

const v4 = (b: readonly number[]) => b.join('.');
const zero = (b: readonly number[]) => b.every((x) => x === 0);

/**
 * The IPv4 address an IPv6 address carries, if it carries one that decides where it goes:
 * IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96), IPv4-translated (::ffff:0:0:0/96),
 * well-known NAT64 (64:ff9b::/96) and 6to4 (2002::/16), in any written form.
 */
function embeddedIpv4(address: string): string | undefined {
  const b = ipv6Bytes(address);
  if (!b) return undefined;
  const last = b.slice(12, 16);
  if (zero(b.slice(0, 10)) && b[10] === 0xff && b[11] === 0xff) return v4(last);
  if (zero(b.slice(0, 12))) return v4(last);
  if (zero(b.slice(0, 8)) && b[8] === 0xff && b[9] === 0xff && zero(b.slice(10, 12)))
    return v4(last);
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zero(b.slice(4, 12)))
    return v4(last);
  if (b[0] === 0x20 && b[1] === 0x02) return v4(b.slice(2, 6));
  return undefined;
}

/** Whether an IP address is not on the public internet: private, loopback, link-local and so on. */
export function isNonPublicAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(bare);
  if (family === 4) return blocked.check(bare, 'ipv4');
  if (family === 6) {
    if (blocked.check(bare, 'ipv6')) return true;
    const carried = embeddedIpv4(bare);
    if (carried) return blocked.check(carried, 'ipv4');
    // An address this check cannot read is treated as not public.
    return ipv6Bytes(bare) === undefined;
  }
  return true;
}

export function addressRefused(): PlaybookError {
  return new PlaybookError('CONNECTION_FAILED', {
    message: "This app's address is not allowed. Playbook only calls apps on the public internet.",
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
    throw new PlaybookError('CONNECTION_FAILED');
  }
  if (addresses.length === 0 || addresses.some((a) => isNonPublicAddress(a.address)))
    throw addressRefused();
}
