/**
 * Document services (WP-09): upload with text extraction, read a file, its bytes, its text and an
 * excerpt at a source location. Files are company material: only the owning organisation can read
 * them (C7 brain-private), and anyone else gets NOT_FOUND.
 */
import { and, eq } from 'drizzle-orm';
import { validationError, type Actor, type SourceLocation } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import type { AccessResource } from '../access/index.js';
import { excerptAt } from '../provenance/index.js';
import { defineService, inputSchema } from '../service/index.js';
import { detectFile } from './detect.js';
import { extractDocumentText, type PageRange } from './extract.js';
import { DOCUMENT_FORMATS, type DocumentFormat, type FileTextStatus } from './limits.js';
import { fileStorage } from './storage.js';
import {
  discardStoredFile,
  readOwnFile,
  storeFile,
  toFileRecord,
  type FileRecord,
} from './store.js';
import { UUID, uploadInput } from './upload-input.js';

type FileRow = typeof schema.files.$inferSelect;

/** The access resource for a file, carrying its row. */
interface FileResource extends AccessResource {
  kind: 'file';
  row: FileRow;
}

/** The actor's own organisation, as the resource an upload is made into. */
export interface OrganisationResource extends AccessResource {
  kind: 'organization';
  orgId: string;
}

/** The organisation an upload goes into: the actor's own. Any other is NOT_FOUND. */
export function ownOrganisation(actor: Actor, orgId?: string): OrganisationResource | null {
  const id = orgId ?? actor.orgId;
  return id === actor.orgId ? { kind: 'organization', id, orgId: id } : null;
}

async function loadFile(
  tx: Transaction,
  actor: Actor,
  fileId: string,
): Promise<FileResource | null> {
  const row = await readOwnFile(tx, actor, fileId);
  if (!row) return null;
  return { kind: 'file', id: row.id, orgId: row.orgId, createdBy: row.uploadedBy, row };
}

function documentFormatOf(mediaType: string): DocumentFormat | undefined {
  return (Object.keys(DOCUMENT_FORMATS) as DocumentFormat[]).find(
    (f) => DOCUMENT_FORMATS[f] === mediaType,
  );
}

/**
 * Extracts a stored document's text into file_texts and sets its text status to ready, or to
 * failed when the document cannot be read. Runs in the caller's transaction.
 */
async function runTextExtraction(
  tx: Transaction,
  file: FileRow,
  bytes: Uint8Array,
): Promise<FileTextStatus> {
  const format = documentFormatOf(file.mediaType);
  let status: FileTextStatus = 'failed';
  if (format) {
    try {
      const { text, pages } = await extractDocumentText(format, bytes);
      await tx
        .insert(schema.fileTexts)
        .values({ fileId: file.id, orgId: file.orgId, text, pages })
        .onConflictDoUpdate({ target: schema.fileTexts.fileId, set: { text, pages } });
      status = 'ready';
    } catch {
      // The document could not be read. The file is kept; its text is marked as failed.
      status = 'failed';
    }
  }
  await tx
    .update(schema.files)
    .set({ textStatus: status })
    .where(and(eq(schema.files.id, file.id), eq(schema.files.orgId, file.orgId)));
  return status;
}

interface UploadFileInput {
  /** Defaults to the actor's organisation; any other organisation is NOT_FOUND. */
  orgId?: string;
  /** Attach the file to a repository of the organisation. */
  repositoryId?: string;
  /** The uploaded file's name, used for display and to tell its format. Never used to store it. */
  fileName: string;
  bytes: Uint8Array;
}

/** Uploads a document (PDF, Word, plain text, Markdown) and extracts its text. */
export const uploadFile = defineService<UploadFileInput, OrganisationResource, FileRecord>({
  action: 'file.upload',
  resourceKind: 'file',
  input: uploadInput<UploadFileInput>({
    type: 'object',
    required: ['fileName'],
    additionalProperties: false,
    properties: {
      orgId: UUID,
      repositoryId: UUID,
      fileName: { type: 'string', minLength: 1, maxLength: 1000 },
    },
  }),
  load: async (_tx, input, actor) => ownOrganisation(actor, input.orgId),
  act: async ({ tx, actor, input, resource }) => {
    const detected = detectFile('document', input.fileName, input.bytes);
    if (input.repositoryId) {
      const [repository] = await tx
        .select({ id: schema.repositories.id })
        .from(schema.repositories)
        .where(
          and(
            eq(schema.repositories.id, input.repositoryId),
            eq(schema.repositories.orgId, resource.orgId),
          ),
        )
        .limit(1);
      if (!repository)
        throw validationError([
          {
            field: '/repositoryId',
            code: 'invalid-reference',
            message: 'This points at something that does not exist or cannot be used here.',
          },
        ]);
    }
    const { row, storageKey } = await storeFile(tx, actor, {
      orgId: resource.orgId,
      repositoryId: input.repositoryId ?? null,
      detected,
      bytes: input.bytes,
      textStatus: 'pending',
    });
    try {
      const textStatus = await runTextExtraction(tx, row, input.bytes);
      return toFileRecord({ ...row, textStatus });
    } catch (error) {
      await discardStoredFile(storageKey);
      throw error;
    }
  },
  auditDetails: (file) => ({
    fileId: file.id,
    sizeBytes: file.sizeBytes,
    mediaType: file.mediaType,
    textStatus: file.textStatus,
  }),
});

const fileIdInput = inputSchema<{ fileId: string }>({
  type: 'object',
  required: ['fileId'],
  additionalProperties: false,
  properties: { fileId: UUID },
});

/** A file's details. NOT_FOUND outside its organisation. */
export const getFile = defineService<{ fileId: string }, FileResource, FileRecord>({
  action: 'file.view',
  input: fileIdInput,
  load: (tx, input, actor) => loadFile(tx, actor, input.fileId),
  act: async ({ resource }) => toFileRecord(resource.row),
});

/** A file's details and its bytes, for download. */
export const readFileContent = defineService<
  { fileId: string },
  FileResource,
  { file: FileRecord; bytes: Uint8Array }
>({
  action: 'file.view',
  input: fileIdInput,
  load: (tx, input, actor) => loadFile(tx, actor, input.fileId),
  act: async ({ resource }) => ({
    file: toFileRecord(resource.row),
    bytes: await fileStorage().get(resource.row.storageKey),
  }),
  auditDetails: (out) => ({ fileId: out.file.id, sizeBytes: out.bytes.byteLength }),
});

/** A document's extracted text. */
export interface FileText {
  fileId: string;
  textStatus: FileTextStatus;
  /** Null until the text is ready. */
  text: string | null;
  /** Page ranges for PDFs. */
  pages: PageRange[] | null;
}

async function readText(tx: Transaction, file: FileRow) {
  const [row] = await tx
    .select({ text: schema.fileTexts.text, pages: schema.fileTexts.pages })
    .from(schema.fileTexts)
    .where(eq(schema.fileTexts.fileId, file.id))
    .limit(1);
  return row;
}

/** A document's extracted text and page ranges. */
export const getFileText = defineService<{ fileId: string }, FileResource, FileText>({
  action: 'file.view',
  input: fileIdInput,
  load: (tx, input, actor) => loadFile(tx, actor, input.fileId),
  act: async ({ tx, resource }) => {
    const text = await readText(tx, resource.row);
    return {
      fileId: resource.id,
      textStatus: resource.row.textStatus as FileTextStatus,
      text: text?.text ?? null,
      pages: text?.pages ?? null,
    };
  },
});

interface ExcerptInput {
  fileId: string;
  location?: SourceLocation;
}

/** The text at a source location in a document (C4 SourceLocation), up to 2,000 characters. */
export const readFileExcerpt = defineService<
  ExcerptInput,
  FileResource,
  { fileId: string; location: SourceLocation; excerpt: string }
>({
  action: 'file.view',
  input: inputSchema<ExcerptInput>({
    type: 'object',
    required: ['fileId'],
    additionalProperties: false,
    properties: {
      fileId: UUID,
      location: {
        type: 'object',
        additionalProperties: false,
        properties: {
          start: { type: 'integer', minimum: 0 },
          end: { type: 'integer', minimum: 0 },
          page: { type: 'integer', minimum: 1 },
        },
      },
    },
  }),
  load: (tx, input, actor) => loadFile(tx, actor, input.fileId),
  act: async ({ tx, input, resource }) => {
    const location = input.location ?? {};
    const text = await readText(tx, resource.row);
    if (location.page !== undefined && !text?.pages?.some((p) => p.page === location.page))
      throw validationError([
        {
          field: '/location/page',
          code: 'out-of-range',
          message: 'This value is outside the allowed range. The document has no such page.',
        },
      ]);
    return {
      fileId: resource.id,
      location,
      excerpt: text ? excerptAt(text.text, location, text.pages) : '',
    };
  },
});

/**
 * Extracts a stored document's text again: for a file whose extraction is pending or failed.
 * Upload already does this in the request; the worker can call this later instead.
 */
export const extractFileText = defineService<{ fileId: string }, FileResource, FileRecord>({
  action: 'file.upload',
  input: fileIdInput,
  load: (tx, input, actor) => loadFile(tx, actor, input.fileId),
  act: async ({ tx, resource }) => {
    const file = resource.row;
    if (file.textStatus === 'none') return toFileRecord(file);
    const bytes = await fileStorage().get(file.storageKey);
    const textStatus = await runTextExtraction(tx, file, bytes);
    return toFileRecord({ ...file, textStatus });
  },
  auditDetails: (file) => ({ fileId: file.id, textStatus: file.textStatus }),
});
