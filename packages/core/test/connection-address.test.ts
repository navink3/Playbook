/**
 * Reading the connection's own address (review after Wave 9, left for later): with
 * TRUSTED_PROXY_HOPS at 0, the server start-up hook gives every request the address of the
 * connection it arrived on, and a value a visitor sends under the same name is never believed.
 * The server listens on 127.0.0.1 only, on a port the system picks.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CONNECTION_ADDRESS_HEADER,
  clientAddress,
  connectionAddressesRead,
  readConnectionAddresses,
} from '../src/index.js';

const servers: http.Server[] = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise((done) => s.close(done))));
});

/** A server answering with the address core works out for each request, by TRUSTED_PROXY_HOPS. */
async function addressServer(hops: number): Promise<string> {
  const server = http.createServer((request, response) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers))
      if (typeof value === 'string') headers.set(name, value);
    response.end(JSON.stringify({ address: clientAddress(headers, hops) }));
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

async function addressSeen(url: string, headers: Record<string, string> = {}) {
  const response = await fetch(url, { headers });
  return ((await response.json()) as { address: string | null }).address;
}

describe('the connection’s own address', () => {
  it('without the start-up hook, nothing a visitor sends is believed', async () => {
    expect(connectionAddressesRead()).toBe(false);
    const url = await addressServer(0);
    expect(await addressSeen(url, { [CONNECTION_ADDRESS_HEADER]: '203.0.113.9' })).toBeNull();
  });

  it('with it, each request has its connection’s address, whatever the visitor sent', async () => {
    readConnectionAddresses();
    readConnectionAddresses(); // a second call changes nothing
    expect(connectionAddressesRead()).toBe(true);
    const url = await addressServer(0);
    expect(await addressSeen(url)).toBe('127.0.0.1');
    expect(
      await addressSeen(url, {
        [CONNECTION_ADDRESS_HEADER]: '203.0.113.9',
        'x-forwarded-for': '198.51.100.7',
      }),
    ).toBe('127.0.0.1');
  });

  it('behind a trusted proxy, the address it forwards is used instead', async () => {
    const url = await addressServer(1);
    expect(
      await addressSeen(url, {
        [CONNECTION_ADDRESS_HEADER]: '203.0.113.9',
        'x-forwarded-for': '10.0.0.1, 198.51.100.7',
      }),
    ).toBe('198.51.100.7');
  });
});
