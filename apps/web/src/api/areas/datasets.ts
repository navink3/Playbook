/**
 * Documents and datasets (C9 Data) to core/files and core/datasets (WP-09). Uploads are
 * multipart: the file's bytes and name go to the service, which checks size, type and contents.
 */
import { validationError } from '@hub/contracts';
import {
  createDataset,
  getDataset,
  getDatasetVersion,
  getFile,
  listDatasetRows,
  listDatasets,
  listFiles,
  previewDataset,
  readFileContent,
  uploadDatasetVersion,
  uploadFile,
} from '@hub/core';
import { operations, type ApiContext, type UploadedFile } from '../types';

function upload(context: ApiContext): UploadedFile {
  // The handler only runs once the body has a file (checked before the mapping is called).
  return context.file!;
}

/** The columns field: a list of DatasetColumn, sent as text in a multipart body. */
function columnsOf(body: Record<string, unknown>): { columns?: unknown } {
  if (typeof body.columns !== 'string' || body.columns.trim() === '') return {};
  try {
    return { columns: JSON.parse(body.columns) };
  } catch {
    throw validationError([
      {
        field: '/columns',
        code: 'invalid-format',
        message: 'The columns could not be read. Send a list with a key, label and kind for each.',
      },
    ]);
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function pageInput(query: Record<string, unknown>) {
  return {
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.limit !== undefined ? { limit: query.limit } : {}),
  };
}

/** A file name safe for a Content-Disposition header, with the full name in UTF-8 beside it. */
function contentDisposition(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export const datasetOperations = operations({
  uploadFile: {
    handle: (context) => {
      const file = upload(context);
      const repositoryId = text(context.body.repositoryId);
      return uploadFile(
        context.db,
        context.actor,
        {
          orgId: context.path.orgId,
          fileName: text(context.body.name) ?? file.name,
          bytes: file.bytes,
          ...(repositoryId ? { repositoryId } : {}),
        },
        context.options,
      );
    },
  },

  listFiles: {
    handle: ({ db, actor, path, query, options }) =>
      listFiles(db, actor, { orgId: path.orgId, ...pageInput(query) }, options),
  },

  getFile: {
    handle: ({ db, actor, path, options }) => getFile(db, actor, { fileId: path.fileId }, options),
  },

  downloadFile: {
    handle: async ({ db, actor, path, options }) => {
      const { file, bytes } = await readFileContent(db, actor, { fileId: path.fileId }, options);
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': file.mediaType,
          'content-length': String(bytes.byteLength),
          'content-disposition': contentDisposition(file.name),
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, no-store',
        },
      });
    },
  },

  listDatasets: {
    handle: ({ db, actor, path, query, options }) =>
      listDatasets(db, actor, { orgId: path.orgId, ...pageInput(query) }, options),
  },

  createDataset: {
    handle: async (context) => {
      const file = upload(context);
      const name = text(context.body.name);
      const description = text(context.body.description);
      const { dataset, version } = await createDataset(
        context.db,
        context.actor,
        {
          orgId: context.path.orgId,
          fileName: file.name,
          bytes: file.bytes,
          ...(name ? { name } : {}),
          ...(description ? { description } : {}),
          ...columnsOf(context.body),
        },
        context.options,
      );
      return { ...version, dataset };
    },
  },

  previewDataset: {
    handle: (context) => {
      const file = upload(context);
      return previewDataset(
        context.db,
        context.actor,
        { orgId: context.path.orgId, fileName: file.name, bytes: file.bytes },
        context.options,
      );
    },
  },

  getDataset: {
    handle: ({ db, actor, path, options }) =>
      getDataset(db, actor, { datasetId: path.datasetId }, options),
  },

  uploadDatasetVersion: {
    handle: (context) => {
      const file = upload(context);
      return uploadDatasetVersion(
        context.db,
        context.actor,
        {
          datasetId: context.path.datasetId,
          fileName: file.name,
          bytes: file.bytes,
          ...columnsOf(context.body),
        },
        context.options,
      );
    },
  },

  getDatasetVersion: {
    handle: ({ db, actor, path, options }) =>
      getDatasetVersion(db, actor, { datasetId: path.datasetId, version: path.version }, options),
  },

  listDatasetRows: {
    handle: ({ db, actor, path, query, options }) =>
      listDatasetRows(
        db,
        actor,
        { datasetId: path.datasetId, version: path.version, ...pageInput(query) },
        options,
      ),
  },
});
