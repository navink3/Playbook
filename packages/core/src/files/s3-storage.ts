/**
 * The S3-compatible file store: AWS S3 or any store that speaks its protocol (MinIO, R2, B2 and
 * others). Same rules as the local disk: keys are checked with assertStorageKey, and a key is never
 * overwritten (If-None-Match: *).
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { PlaybookError } from '@playbook/contracts';
import { assertStorageKey, type FileStorage } from './storage.js';

export interface S3StorageOptions {
  bucket: string;
  region: string;
  /** For S3-compatible stores (MinIO and others); leave out for AWS itself. */
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Bucket in the path rather than the host name (MinIO needs it). */
  forcePathStyle?: boolean;
}

function storeError(error: unknown, action: string): PlaybookError {
  return new PlaybookError('INTERNAL', {
    message: 'Something went wrong on our side. Nothing was changed.',
    cause: {
      reason: `The file store refused to ${action}.`,
      ...(error instanceof S3ServiceException
        ? { code: error.name, status: error.$metadata.httpStatusCode }
        : {}),
    },
  });
}

const statusOf = (error: unknown): number | undefined =>
  error instanceof S3ServiceException ? error.$metadata.httpStatusCode : undefined;

/** A storage driver that keeps files in an S3-compatible bucket. */
export function createS3FileStorage(options: S3StorageOptions): FileStorage {
  const client = new S3Client({
    region: options.region,
    ...(options.endpoint ? { endpoint: options.endpoint } : {}),
    forcePathStyle: options.forcePathStyle ?? false,
    credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
  });
  const Bucket = options.bucket;

  return {
    async put(key, bytes) {
      assertStorageKey(key);
      try {
        await client.send(
          new PutObjectCommand({ Bucket, Key: key, Body: bytes, IfNoneMatch: '*' }),
        );
      } catch (error) {
        // 412: something is already stored under the key; 409: another put of it is under way.
        const status = statusOf(error);
        if (status === 412 || status === 409)
          throw new PlaybookError('CONFLICT_STALE', {
            message: 'This storage key is already used.',
          });
        throw storeError(error, 'store a file');
      }
    },

    async get(key) {
      assertStorageKey(key);
      try {
        const object = await client.send(new GetObjectCommand({ Bucket, Key: key }));
        if (!object.Body) throw new PlaybookError('NOT_FOUND');
        return await object.Body.transformToByteArray();
      } catch (error) {
        if (error instanceof PlaybookError) throw error;
        if (statusOf(error) === 404) throw new PlaybookError('NOT_FOUND');
        throw storeError(error, 'read a file');
      }
    },

    async delete(key) {
      assertStorageKey(key);
      try {
        await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
      } catch (error) {
        if (statusOf(error) === 404) return;
        throw storeError(error, 'remove a file');
      }
    },

    async list(prefix) {
      const keys: string[] = [];
      let ContinuationToken: string | undefined;
      try {
        do {
          const page = await client.send(
            new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken }),
          );
          for (const object of page.Contents ?? []) if (object.Key) keys.push(object.Key);
          ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (ContinuationToken);
      } catch (error) {
        throw storeError(error, 'list files');
      }
      return keys.sort();
    },
  };
}

/** The S3 settings from the environment, or an error naming the first one missing. */
export function s3OptionsFromEnvironment(env: NodeJS.ProcessEnv = process.env): S3StorageOptions {
  const need = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`STORAGE_DRIVER is s3, so ${name} must be set.`);
    return value;
  };
  const endpoint = env.STORAGE_S3_ENDPOINT?.trim();
  return {
    bucket: need('STORAGE_S3_BUCKET'),
    region: need('STORAGE_S3_REGION'),
    ...(endpoint ? { endpoint } : {}),
    accessKeyId: need('STORAGE_S3_ACCESS_KEY_ID'),
    secretAccessKey: need('STORAGE_S3_SECRET_ACCESS_KEY'),
    forcePathStyle: env.STORAGE_S3_FORCE_PATH_STYLE?.trim() === 'true',
  };
}
