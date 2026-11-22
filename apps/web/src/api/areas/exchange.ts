/**
 * Export and import (C9 Exchange) to core/exchange (WP-23). Export answers with the exchange
 * folder as a ZIP file; import takes that file (or one Markdown entry file) as a multipart upload
 * and answers with the new draft. The publisher's switch and every check are in core.
 */
import { exportArchive, exportRepository, importRepository } from '@hub/core';
import { operations } from '../types';
import { wireDraft } from './convert';

/** A file name safe for a Content-Disposition header, with the full name in UTF-8 beside it. */
function contentDisposition(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export const exchangeOperations = operations({
  exportRepository: {
    handle: async ({ db, actor, path, query, options }) => {
      const exported = await exportRepository(
        db,
        actor,
        { repositoryId: path.repositoryId, ...(query.at !== undefined ? { at: query.at } : {}) },
        options,
      );
      const bytes = exportArchive(exported);
      return new Response(Buffer.from(bytes), {
        status: 200,
        headers: {
          'content-type': 'application/zip',
          'content-length': String(bytes.byteLength),
          'content-disposition': contentDisposition(exported.fileName),
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, no-store',
        },
      });
    },
  },

  importRepository: {
    handle: async ({ db, actor, path, body, file, options }) => {
      // The handler only runs once the multipart body has a file.
      const upload = file!;
      const name =
        typeof body.name === 'string' && body.name.trim() !== '' ? body.name : upload.name;
      const imported = await importRepository(
        db,
        actor,
        { repositoryId: path.repositoryId, bytes: upload.bytes, fileName: name },
        options,
      );
      const { provenance: _provenance, ...rest } = imported;
      return { ...rest, draft: wireDraft(imported.draft) };
    },
  },
});
