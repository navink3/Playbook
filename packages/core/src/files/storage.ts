/**
 * File storage: put, get, delete and list bytes by key. Keys are ids the platform generates, never
 * anything derived from a file name. The local disk driver keeps every file under one root
 * (STORAGE_LOCAL_ROOT) and checks every resolved path, symbolic links included, stays inside it.
 * The S3 driver (s3-storage.ts, STORAGE_DRIVER=s3) keeps them in a bucket.
 */
import { randomUUID } from 'node:crypto';
import { constants, existsSync, readFileSync } from 'node:fs';
import { link, lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { PlaybookError, validationError } from '@playbook/contracts';
import { createS3FileStorage, s3OptionsFromEnvironment } from './s3-storage.js';

/** Where uploaded bytes are kept. Implementations must refuse keys that fail `assertStorageKey`. */
export interface FileStorage {
  /** Stores bytes under a new key. Refuses a key that is already used. */
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** The bytes stored under a key. NOT_FOUND when there are none. */
  get(key: string): Promise<Uint8Array>;
  /** Removes the bytes under a key. Does nothing when there are none. */
  delete(key: string): Promise<void>;
  /** Every key that starts with `prefix`, sorted. */
  list(prefix: string): Promise<string[]>;
}

/**
 * Lower-case letters, digits and hyphens, in up to four segments separated by "/". This rules out
 * "..", absolute paths, backslashes, dots and every other character a path could be crafted from.
 */
const STORAGE_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,127}(?:\/[a-z0-9][a-z0-9-]{0,127}){0,3}$/;

/** A new storage key: a random id. */
export function newStorageKey(): string {
  return randomUUID();
}

/** Throws VALIDATION_FAILED unless the key has the storage key form. */
export function assertStorageKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || !STORAGE_KEY_PATTERN.test(key))
    throw validationError([
      {
        field: '/storageKey',
        code: 'invalid-format',
        message: 'This is not in the right format. A storage key is an id the platform creates.',
      },
    ]);
}

function inside(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== '' && !path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path);
}

function outsideRoot(): PlaybookError {
  return validationError([
    {
      field: '/storageKey',
      code: 'invalid',
      message: 'This is not valid. Files can only be stored inside the storage folder.',
    },
  ]);
}

function errorCode(error: unknown): string | undefined {
  return (error as { code?: unknown } | null)?.code as string | undefined;
}

/** A storage driver that keeps files on local disk under `root`. */
export function createLocalFileStorage(root: string): FileStorage {
  const base = resolve(root);
  let realBase: Promise<string> | undefined;
  const rootPath = () => (realBase ??= mkdir(base, { recursive: true }).then(() => realpath(base)));

  /** The absolute path for a key, after checking it and its folder stay under the root. */
  async function pathFor(key: string, createFolder: boolean): Promise<string> {
    assertStorageKey(key);
    const rootReal = await rootPath();
    const target = resolve(rootReal, ...key.split('/'));
    if (!inside(rootReal, target)) throw outsideRoot();
    const segments = key.split('/');
    let folder = rootReal;
    for (const segment of segments.slice(0, -1)) {
      folder = join(folder, segment);
      if (createFolder)
        await mkdir(folder).catch((e: unknown) => {
          if (errorCode(e) !== 'EEXIST') throw e;
        });
      // A folder on the way that is a symbolic link could point anywhere: refuse it.
      const info = await lstat(folder).catch(() => null);
      if (!info) throw new PlaybookError('NOT_FOUND');
      if (!info.isDirectory() || info.isSymbolicLink()) throw outsideRoot();
    }
    const folderReal = await realpath(folder);
    if (folderReal !== rootReal && !inside(rootReal, folderReal)) throw outsideRoot();
    return join(folderReal, segments[segments.length - 1]!);
  }

  return {
    async put(key, bytes) {
      const target = await pathFor(key, true);
      // Write beside the target, then move it into place; never follow or replace a link or file.
      const temporary = `${target}.${randomUUID()}-partial`;
      const handle = await open(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        // link() fails if anything (file or link) already has the name, atomically.
        await link(temporary, target);
      } catch (error) {
        if (errorCode(error) === 'EEXIST')
          throw new PlaybookError('CONFLICT_STALE', {
            message: 'This storage key is already used.',
          });
        throw error;
      } finally {
        await unlink(temporary).catch(() => undefined);
      }
    },

    async get(key) {
      const target = await pathFor(key, false);
      let handle;
      try {
        handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      } catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT') throw new PlaybookError('NOT_FOUND');
        if (code === 'ELOOP') throw outsideRoot();
        throw error;
      }
      try {
        return new Uint8Array(await handle.readFile());
      } finally {
        await handle.close();
      }
    },

    async delete(key) {
      let target: string;
      try {
        target = await pathFor(key, false);
      } catch (error) {
        if (error instanceof PlaybookError && error.code === 'NOT_FOUND') return;
        throw error;
      }
      await unlink(target).catch((error: unknown) => {
        if (errorCode(error) !== 'ENOENT') throw error;
      });
    },

    async list(prefix) {
      const rootReal = await rootPath();
      const keys: string[] = [];
      // Keys have at most four segments; links are never followed, half-written files skipped.
      async function walk(folder: string, segments: string[]): Promise<void> {
        if (segments.length > 4) return;
        for (const item of await readdir(folder, { withFileTypes: true })) {
          const parts = [...segments, item.name];
          const key = parts.join('/');
          if (item.isDirectory()) {
            if (key.startsWith(prefix) || prefix.startsWith(`${key}/`))
              await walk(join(folder, item.name), parts);
          } else if (item.isFile() && STORAGE_KEY_PATTERN.test(key) && key.startsWith(prefix)) {
            keys.push(key);
          }
        }
      }
      await walk(rootReal, []);
      return keys.sort();
    },
  };
}

let configured: FileStorage | undefined;

/**
 * Sets the storage every file and dataset service uses (tests point it at a temporary folder).
 * Pass null to go back to the storage named by STORAGE_DRIVER and STORAGE_LOCAL_ROOT.
 */
export function configureFileStorage(storage: FileStorage | null): void {
  configured = storage ?? undefined;
}

/**
 * The storage in use: the configured one, or the one STORAGE_DRIVER names: `local` (the disk at
 * STORAGE_LOCAL_ROOT, the default) or `s3` (a bucket, with the STORAGE_S3_* settings).
 */
export function fileStorage(): FileStorage {
  if (configured) return configured;
  const driver = process.env.STORAGE_DRIVER?.trim() || 'local';
  if (driver === 'local')
    configured = createLocalFileStorage(resolveStorageRoot(process.env.STORAGE_LOCAL_ROOT));
  else if (driver === 's3') configured = createS3FileStorage(s3OptionsFromEnvironment());
  else
    throw new PlaybookError('INTERNAL', {
      message: 'Something went wrong on our side. Nothing was changed.',
      cause: { reason: `Storage driver "${driver}" is not available: use local or s3.` },
    });
  return configured;
}

/** Whether a folder holds the root package.json of the npm workspace (Playbook's own folder). */
function isWorkspaceRoot(folder: string): boolean {
  const file = join(folder, 'package.json');
  if (!existsSync(file)) return false;
  try {
    return Array.isArray(
      (JSON.parse(readFileSync(file, 'utf8')) as { workspaces?: unknown }).workspaces,
    );
  } catch {
    return false;
  }
}

/**
 * The storage root as an absolute path. A relative STORAGE_LOCAL_ROOT (./storage by default) is
 * taken from Playbook's own folder, not from wherever a program was started, so the web app
 * (started in apps/web) and the worker (apps/worker) keep files in the same place.
 */
export function resolveStorageRoot(
  value: string | undefined,
  from: string = process.cwd(),
): string {
  const root = value?.trim() || './storage';
  if (isAbsolute(root)) return root;
  for (let folder = resolve(from); ; folder = dirname(folder)) {
    if (isWorkspaceRoot(folder)) return resolve(folder, root);
    if (dirname(folder) === folder) return resolve(from, root);
  }
}
