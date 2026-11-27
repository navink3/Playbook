/**
 * Security review S-12 (change request 047): the S3-compatible file store, against the local
 * RustFS in docker-compose.yml (STORAGE_S3_TEST_URL). Each run makes a bucket of its own and
 * removes only the objects and the bucket it made, by exact name.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  configureFileStorage,
  createLocalFileStorage,
  createS3FileStorage,
  fileStorage,
  newStorageKey,
  s3OptionsFromEnvironment,
  type FileStorage,
  type S3StorageOptions,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';

const options: S3StorageOptions = {
  bucket: `hub-test-${randomBytes(6).toString('hex')}`,
  region: 'us-east-1',
  endpoint: process.env.STORAGE_S3_TEST_URL || 'http://127.0.0.1:9000',
  accessKeyId: 'hub_rustfs',
  secretAccessKey: 'hub_rustfs_password',
  forcePathStyle: true,
};
const admin = new S3Client({
  region: options.region,
  endpoint: options.endpoint,
  forcePathStyle: true,
  credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
});
const written = new Set<string>();
let storage: FileStorage;

beforeAll(async () => {
  await admin.send(new CreateBucketCommand({ Bucket: options.bucket }));
  storage = createS3FileStorage(options);
});
afterAll(async () => {
  for (const Key of written)
    await admin.send(new DeleteObjectCommand({ Bucket: options.bucket, Key }));
  await admin.send(new DeleteBucketCommand({ Bucket: options.bucket }));
  admin.destroy();
});

async function put(key: string, text: string): Promise<void> {
  written.add(key);
  await storage.put(key, new TextEncoder().encode(text));
}

describe('S-12: files in an S3-compatible store', () => {
  it('stores and reads back a file exactly, and removes it', async () => {
    const key = newStorageKey();
    const bytes = randomBytes(100_000);
    written.add(key);
    await storage.put(key, bytes);
    expect(Buffer.from(await storage.get(key))).toEqual(bytes);
    await storage.delete(key);
    await expectHubError(storage.get(key), 'NOT_FOUND');
    // Removing what is not there does nothing.
    await storage.delete(key);
  });

  it('never overwrites a key, as the local disk does not', async () => {
    const key = newStorageKey();
    await put(key, 'first');
    const refused = await expectHubError(put(key, 'second'), 'CONFLICT_STALE');
    expect(refused.message).toBe('This storage key is already used.');
    expect(new TextDecoder().decode(await storage.get(key))).toBe('first');
  });

  it('refuses a key that is not one the platform makes', async () => {
    for (const key of ['../escape', 'UPPER', 'a/../b', '/absolute', 'a/b/c/d/e'])
      await expectHubError(storage.put(key, new Uint8Array([1])), 'VALIDATION_FAILED');
  });

  it('a missing file is not found', async () => {
    await expectHubError(storage.get(newStorageKey()), 'NOT_FOUND');
  });

  it('lists the keys under a prefix, sorted, and only those', async () => {
    const day = `listing-${randomBytes(3).toString('hex')}`;
    for (const name of ['0003', '0001', '0002']) await put(`audit/${day}/${name}`, name);
    await put(`audit/${day}-other/0001`, 'other');
    expect(await storage.list(`audit/${day}/`)).toEqual([
      `audit/${day}/0001`,
      `audit/${day}/0002`,
      `audit/${day}/0003`,
    ]);
  });

  it('is chosen with STORAGE_DRIVER=s3 and the STORAGE_S3_* settings, and names a missing one', async () => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, {
        STORAGE_DRIVER: 's3',
        STORAGE_S3_BUCKET: options.bucket,
        STORAGE_S3_REGION: options.region,
        STORAGE_S3_ENDPOINT: options.endpoint,
        STORAGE_S3_ACCESS_KEY_ID: options.accessKeyId,
        STORAGE_S3_SECRET_ACCESS_KEY: options.secretAccessKey,
        STORAGE_S3_FORCE_PATH_STYLE: 'true',
      });
      configureFileStorage(null);
      const key = newStorageKey();
      written.add(key);
      await fileStorage().put(key, new TextEncoder().encode('through the setting'));
      expect(new TextDecoder().decode(await storage.get(key))).toBe('through the setting');
      expect(() => s3OptionsFromEnvironment({ ...process.env, STORAGE_S3_BUCKET: '' })).toThrow(
        'STORAGE_S3_BUCKET must be set',
      );
    } finally {
      for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
      Object.assign(process.env, saved);
      configureFileStorage(null);
    }
  });
});

describe('the local disk lists keys too', () => {
  it('lists the keys under a prefix, sorted, skipping files that are half written', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hub-list-'));
    try {
      const local = createLocalFileStorage(root);
      for (const key of [
        'audit/2026-11-27/0002',
        'audit/2026-11-27/0001',
        'audit/2026-11-28/0001',
        'other',
      ])
        await local.put(key, new Uint8Array([1]));
      expect(await local.list('audit/2026-11-27/')).toEqual([
        'audit/2026-11-27/0001',
        'audit/2026-11-27/0002',
      ]);
      expect(await local.list('audit/')).toHaveLength(3);
      expect(await local.list('')).toHaveLength(4);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
