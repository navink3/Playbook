/**
 * Security review S-03 and S-18: the local database, mailbox and file store are published on this Mac's
 * loopback address only, never the network; their images are pinned to exact versions; and Node
 * is held to the major version the Hub is tested on. Reads docker-compose.yml and package.json.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = resolve(import.meta.dirname, '../..');
const compose = parse(readFileSync(resolve(root, 'docker-compose.yml'), 'utf8')) as {
  services: Record<string, { image: string; ports?: string[] }>;
};

describe('local services', () => {
  it('S-03: PostgreSQL, Mailpit and RustFS listen on the loopback address only', () => {
    const ports = Object.values(compose.services).flatMap((service) => service.ports ?? []);
    expect(ports.sort()).toEqual([
      '127.0.0.1:1025:1025',
      '127.0.0.1:5432:5432',
      '127.0.0.1:8025:8025',
      '127.0.0.1:9000:9000',
    ]);
  });

  it('S-18: each image is pinned to an exact version, and Node to 24.x', () => {
    expect(compose.services.postgres?.image).toMatch(/^postgres:17\.\d+$/);
    expect(compose.services.mailpit?.image).toMatch(/^axllent\/mailpit:v\d+\.\d+\.\d+$/);
    expect(compose.services.rustfs?.image).toMatch(/^rustfs\/rustfs:\d+\.\d+\.\d+$/);
    for (const service of Object.values(compose.services))
      expect(service.image).not.toMatch(/:latest$|^[^:]+$/);
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      engines: { node: string };
    };
    expect(pkg.engines.node).toBe('24.x');
  });
});
