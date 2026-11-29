/**
 * The exchange folder as one file: a ZIP archive (fflate), with limits checked before anything is
 * unpacked. A single Markdown file is accepted too, as a folder of one entry.
 */
import { PlaybookError, validationError } from '@playbook/contracts';
import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { ExportedFile } from './format.js';

/** The largest archive an import reads, the most files in it and the most it may unpack to. */
export const IMPORT_LIMITS = {
  archiveBytes: 25 * 1024 * 1024,
  files: 5_000,
  unpackedBytes: 100 * 1024 * 1024,
  fileBytes: 2 * 1024 * 1024,
} as const;

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];

/** The files under one folder, as a ZIP archive. */
export function zipFolder(folder: string, files: readonly ExportedFile[]): Uint8Array {
  const tree: Zippable = {};
  for (const file of files) tree[`${folder}/${file.path}`] = [strToU8(file.text), { level: 6 }];
  return zipSync(tree);
}

function isZip(bytes: Uint8Array): boolean {
  return ZIP_SIGNATURE.every((b, i) => bytes[i] === b);
}

/** Files people's computers add to folders, which an import passes over. */
function isClutter(path: string): boolean {
  const parts = path.split('/');
  return parts.some((p) => p === '__MACOSX' || p.startsWith('.'));
}

function badArchive(message: string): PlaybookError {
  return validationError([{ field: '/file', code: 'invalid-format', message }]);
}

/** A file of an upload: its text when it is Markdown or YAML, otherwise null. */
export interface UploadedText {
  path: string;
  text: string | null;
}

const TEXT_FILE = /\.(md|ya?ml)$/i;

/**
 * The files of an upload, by their path inside the exported folder (the archive's single
 * top-level folder is taken off). Too large: FILE_TOO_LARGE; not an archive of text files:
 * VALIDATION_FAILED at /file.
 */
export function readUpload(bytes: Uint8Array, fileName = ''): UploadedText[] {
  if (bytes.byteLength > IMPORT_LIMITS.archiveBytes)
    throw new PlaybookError('FILE_TOO_LARGE', { message: 'This file is larger than 25 MB.' });
  if (!isZip(bytes)) {
    if (!/\.md$/i.test(fileName))
      throw badArchive(
        'Choose a ZIP file exported from Playbook, or a single Markdown (.md) entry file.',
      );
    return [{ path: fileName.split(/[\\/]/).pop()!, text: decode(bytes, fileName) }];
  }
  let count = 0;
  let total = 0;
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(bytes, {
      filter: (file) => {
        if (file.name.endsWith('/') || isClutter(file.name)) return false;
        count += 1;
        total += file.originalSize;
        if (count > IMPORT_LIMITS.files)
          throw new PlaybookError('FILE_TOO_LARGE', {
            message: `This archive holds more than ${IMPORT_LIMITS.files} files.`,
          });
        if (file.originalSize > IMPORT_LIMITS.fileBytes || total > IMPORT_LIMITS.unpackedBytes)
          throw new PlaybookError('FILE_TOO_LARGE', {
            message: 'This archive unpacks to more than Playbook reads in one import.',
          });
        return true;
      },
    });
  } catch (error) {
    if (error instanceof PlaybookError) throw error;
    throw badArchive('This ZIP file could not be opened. Export the repository again.');
  }
  const names = Object.keys(unpacked);
  if (names.length === 0) throw badArchive('This archive is empty.');
  const roots = new Set(names.map((n) => (n.includes('/') ? n.split('/')[0]! : '')));
  const strip = roots.size === 1 && !roots.has('') ? `${[...roots][0]}/` : '';
  return names.sort().map((name) => ({
    path: name.slice(strip.length),
    text: TEXT_FILE.test(name) ? decode(unpacked[name]!, name) : null,
  }));
}

function decode(bytes: Uint8Array, name: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw validationError([
      {
        field: '/file',
        code: 'invalid-format',
        message: `${name}: this is not a text file Playbook can read (UTF-8).`,
      },
    ]);
  }
}
