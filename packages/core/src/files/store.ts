/**
 * Storing an upload: the bytes go to file storage under a new key and a `files` row records the
 * organisation, uploader, time, size and checksum. Shared by documents and datasets.
 */
import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { PlaybookError, type Actor } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { DetectedFile } from './detect.js';
import type { FileTextStatus } from './limits.js';
import { fileStorage, newStorageKey } from './storage.js';

type FileRow = typeof schema.files.$inferSelect;

/** A stored file, as services return it. The storage key is never returned. */
export interface FileRecord {
  id: string;
  orgId: string;
  /** The repository the file is attached to; null for Company Brain material and datasets. */
  repositoryId: string | null;
  name: string;
  mediaType: string;
  sizeBytes: number;
  /** SHA-256 of the bytes, in hex. */
  sha256: string;
  textStatus: FileTextStatus;
  /** The person who uploaded it (for an agent, the person it acted for). */
  uploadedBy: string;
  createdAt: string;
}

/** The person an actor stands for: itself, or for an agent the person it acts for. */
export function personOf(actor: Actor): string {
  if (actor.kind === 'user') return actor.id;
  if (actor.kind === 'agent' && actor.onBehalfOf) return actor.onBehalfOf;
  throw new PlaybookError('FORBIDDEN');
}

export function toFileRecord(row: FileRow): FileRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    repositoryId: row.repositoryId,
    name: row.name,
    mediaType: row.mediaType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    textStatus: row.textStatus as FileTextStatus,
    uploadedBy: row.uploadedBy,
    createdAt: row.createdAt,
  };
}

/** A file row the actor's organisation owns, read through row-level security. */
export async function readOwnFile(
  tx: Transaction,
  actor: Actor,
  fileId: string,
): Promise<FileRow | undefined> {
  const [row] = await tx
    .select()
    .from(schema.files)
    .where(and(eq(schema.files.id, fileId), isNull(schema.files.deletedAt)))
    .limit(1);
  // Brain-private: files are never readable outside their organisation, even when row-level
  // security lets a published attachment's row through.
  return row && row.orgId === actor.orgId ? row : undefined;
}

export interface StoreFileInput {
  orgId: string;
  repositoryId?: string | null;
  detected: DetectedFile;
  bytes: Uint8Array;
  textStatus: FileTextStatus;
}

/**
 * Puts the bytes in storage and inserts the file row. If anything after this fails, the caller
 * must remove the stored bytes with `discardStoredFile`.
 */
export async function storeFile(
  tx: Transaction,
  actor: Actor,
  input: StoreFileInput,
): Promise<{ row: FileRow; storageKey: string }> {
  const storageKey = newStorageKey();
  await fileStorage().put(storageKey, input.bytes);
  try {
    const [row] = await tx
      .insert(schema.files)
      .values({
        orgId: input.orgId,
        repositoryId: input.repositoryId ?? null,
        name: input.detected.name,
        mediaType: input.detected.mediaType,
        sizeBytes: input.bytes.byteLength,
        sha256: createHash('sha256').update(input.bytes).digest('hex'),
        storageKey,
        textStatus: input.textStatus,
        uploadedBy: personOf(actor),
      })
      .returning();
    return { row: row!, storageKey };
  } catch (error) {
    await discardStoredFile(storageKey);
    throw error;
  }
}

/** Removes stored bytes after a failed upload. Never throws: the failure being reported matters more. */
export async function discardStoredFile(storageKey: string): Promise<void> {
  await fileStorage()
    .delete(storageKey)
    .catch(() => undefined);
}
