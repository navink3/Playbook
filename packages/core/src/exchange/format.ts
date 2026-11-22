/**
 * The exchange format (WP-23): a repository version as a folder of Markdown files with
 * structured headers, so it can be read, kept in any file store and brought back exactly.
 *
 *   <slug>/hub.yaml                                  what was exported: repository, version, tree
 *   <slug>/README.md                                 a note for people opening the folder
 *   <slug>/entries/<type id>/<title>-<id prefix>.md  one file per entry
 *
 * Each entry file starts with a YAML header between `---` lines holding the entry exactly: its
 * id, type and type version, its basis, AI involvement and sources, and its data. Long Markdown
 * fields (top-level rich text) are written below the header instead, each between a pair of
 * markers, so they read and edit as Markdown:
 *
 *   <!-- hub:field instructions -->
 *   The field's Markdown, exactly.
 *   <!-- hub:end instructions -->
 *
 * Everything else below the header (the title, headings, the note) is for reading and is ignored
 * on import. The header and the marked fields are the entry, so exporting and importing a version
 * gives the same entries, byte for byte, and therefore the same tree identity (C3).
 */
import {
  AI_INVOLVEMENT,
  BASES,
  PATTERNS,
  type AiInvolvement,
  type Basis,
  type Entry,
  type EntryTypeDefinition,
  type SourceRef,
  type ValidationIssue,
} from '@hub/contracts';
import { parseDocument, stringify } from 'yaml';

/** The format named in hub.yaml. */
export const EXPORT_FORMAT = 'hub-export-v1';
/** The format named in each entry file's header. */
export const ENTRY_FORMAT = 'hub-entry-v1';
export const MANIFEST_FILE = 'hub.yaml';
export const README_FILE = 'README.md';
export const ENTRIES_FOLDER = 'entries';

/** One file of an export, by its path inside the folder. */
export interface ExportedFile {
  path: string;
  text: string;
}

/** hub.yaml: what an export holds. */
export interface ExportManifest {
  format: typeof EXPORT_FORMAT;
  repository: { id: string; name: string; slug: string; kind: string; summary?: string };
  /** The version exported (a commit id). */
  version: string;
  /** The identity of the version's content (its tree hash). Importing it gives the same. */
  tree: string;
  /** The release number, when the version is a release. */
  release?: string;
  exportedAt: string;
  entries: number;
}

/** An entry file's header, as written. */
export interface EntryHeader {
  format: typeof ENTRY_FORMAT;
  id: string;
  type: string;
  typeVersion: number;
  basis?: Basis;
  ai?: AiInvolvement;
  sources?: SourceRef[];
  data: Record<string, unknown>;
}

/** What an entry file says about where its content came from. */
export interface FileProvenance {
  basis?: Basis;
  ai?: AiInvolvement;
  sources?: SourceRef[];
}

/** An entry read from a file. typeVersion is absent when the file leaves it to the latest. */
export interface ParsedEntryFile {
  path: string;
  id?: string;
  type: string;
  typeVersion?: number;
  data: Record<string, unknown>;
  provenance: FileProvenance;
}

const HEADER_KEYS = new Set([
  'format',
  'id',
  'type',
  'typeVersion',
  'basis',
  'ai',
  'sources',
  'data',
]);
const NOTE =
  '<!-- Written by the Hub. The header above and the text between hub:field markers are the entry; the rest is for reading. -->';

// ---------------------------------------------------------------- paths and pointers

/** A JSON Pointer segment (RFC 6901). */
function segment(text: string): string {
  return text.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** Where a file's issues sit: /files/<path>, the path as one pointer segment. */
export function filePointer(path: string): string {
  return `/files/${segment(path)}`;
}

/** A file or folder name made from text: lower case, words joined by hyphens. */
export function slugify(text: string, fallback = 'entry'): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || fallback;
}

// ---------------------------------------------------------------- writing

function markersFor(key: string): { open: string; close: string } {
  return { open: `<!-- hub:field ${key} -->`, close: `<!-- hub:end ${key} -->` };
}

/**
 * The fields written below the header: top-level rich text (Markdown) holding a string that the
 * markers can carry exactly. Anything else stays in the header.
 */
function bodyFieldsOf(def: EntryTypeDefinition | undefined, data: Record<string, unknown>) {
  if (!def) return [];
  return def.fields.filter((field) => {
    const value = data[field.key];
    if (field.kind !== 'richText' || field.many || typeof value !== 'string') return false;
    return !value.includes('\r') && !value.includes('<!-- hub:');
  });
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** An entry as one Markdown file: the header, the title, and its long Markdown fields. */
export function writeEntryFile(
  entry: Entry,
  def: EntryTypeDefinition | undefined,
  title: string,
  provenance: FileProvenance,
): string {
  const inBody = bodyFieldsOf(def, entry.data);
  const bodyKeys = new Set(inBody.map((f) => f.key));
  const header: EntryHeader = {
    format: ENTRY_FORMAT,
    id: entry.id,
    type: entry.typeId,
    typeVersion: entry.typeVersion,
    ...(provenance.basis ? { basis: provenance.basis } : {}),
    ...(provenance.ai ? { ai: provenance.ai } : {}),
    ...(provenance.sources && provenance.sources.length > 0 ? { sources: provenance.sources } : {}),
    data: Object.fromEntries(Object.entries(entry.data).filter(([key]) => !bodyKeys.has(key))),
  };
  const lines = ['---', stringify(header, { lineWidth: 0 }).trimEnd(), '---', ''];
  lines.push(`# ${oneLine(title) || 'Untitled'}`, '');
  if (def) lines.push(`${def.label}.`, '');
  lines.push(NOTE, '');
  for (const field of inBody) {
    const { open, close } = markersFor(field.key);
    lines.push(`## ${oneLine(field.label)}`, '', open, entry.data[field.key] as string, close, '');
  }
  return lines.join('\n');
}

/** hub.yaml. */
export function writeManifest(manifest: ExportManifest): string {
  return stringify(manifest, { lineWidth: 0 });
}

/** README.md: what the folder is, in plain words. */
export function writeReadme(manifest: ExportManifest): string {
  const at = manifest.release
    ? `release ${manifest.release}`
    : `version ${manifest.version.slice(0, 12)}`;
  return [
    `# ${oneLine(manifest.repository.name)}`,
    '',
    ...(manifest.repository.summary ? [oneLine(manifest.repository.summary), ''] : []),
    `Exported from the Hub on ${manifest.exportedAt.slice(0, 10)}: ${at}, ${manifest.entries} ${manifest.entries === 1 ? 'entry' : 'entries'}.`,
    '',
    `Each file in \`${ENTRIES_FOLDER}/\` is one entry. Its header (between the \`---\` lines) and the text between \`hub:field\` markers are the entry itself; edit them and import the folder into a draft on the Hub, where every entry is checked against its type before anything is saved.`,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- reading

/** Reading files collects every issue with its file and field, and never throws. */
export class FileIssues {
  readonly items: ValidationIssue[] = [];
  add(path: string, field: string, code: ValidationIssue['code'], message: string): void {
    this.items.push({
      field: `${filePointer(path)}${field}`,
      code,
      message: `${path}: ${message}`,
    });
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Splits a file into its YAML header and the text after it. Null when there is no header. */
function splitHeader(text: string): { header: string; body: string; headerLines: number } | null {
  const normalised = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n/g, '\n');
  if (!normalised.startsWith('---\n')) return null;
  const end = normalised.indexOf('\n---', 3);
  if (end === -1) return null;
  const after = normalised.slice(end + 4);
  if (after !== '' && !after.startsWith('\n')) return null;
  const header = normalised.slice(4, end + 1);
  return { header, body: after.slice(1), headerLines: header.split('\n').length };
}

/** The marked Markdown fields below the header. */
function bodyFields(
  path: string,
  body: string,
  issues: FileIssues,
): Map<string, string> | undefined {
  const fields = new Map<string, string>();
  const open = /<!-- hub:field ([A-Za-z0-9]+) -->\n/g;
  let match: RegExpExecArray | null;
  let ok = true;
  while ((match = open.exec(body)) !== null) {
    const key = match[1]!;
    const start = match.index + match[0].length;
    const close = `\n<!-- hub:end ${key} -->`;
    const end = body.indexOf(close, start - 1);
    if (end < start - 1) {
      issues.add(
        path,
        `/data/${segment(key)}`,
        'invalid-format',
        `The text of ${key} has no closing marker (<!-- hub:end ${key} -->).`,
      );
      ok = false;
      continue;
    }
    if (fields.has(key)) {
      issues.add(path, `/data/${segment(key)}`, 'not-unique', `${key} is written twice.`);
      ok = false;
    }
    fields.set(key, end < start ? '' : body.slice(start, end));
    open.lastIndex = end + close.length;
  }
  return ok ? fields : undefined;
}

/**
 * Reads one entry file: its header and marked fields. Problems are added to `issues` with the
 * file and the field; the entry is returned only when the file could be read in full.
 */
export function parseEntryFile(
  path: string,
  text: string,
  issues: FileIssues,
): ParsedEntryFile | undefined {
  const parts = splitHeader(text);
  if (!parts) {
    issues.add(
      path,
      '',
      'invalid-format',
      'An entry file must start with a header between two lines of three hyphens (---).',
    );
    return undefined;
  }
  const document = parseDocument(parts.header, { uniqueKeys: true });
  if (document.errors.length > 0) {
    const first = document.errors[0]!;
    const line = first.linePos?.[0]?.line;
    issues.add(
      path,
      '',
      'invalid-format',
      `The header could not be read${line ? ` (line ${line + 1})` : ''}: ${oneLine(first.message.split('\n')[0] ?? '')}`,
    );
    return undefined;
  }
  let header: unknown;
  try {
    header = document.toJS({ maxAliasCount: 0 });
  } catch {
    issues.add(path, '', 'invalid-format', 'The header could not be read.');
    return undefined;
  }
  if (!isRecord(header)) {
    issues.add(path, '', 'invalid-format', 'The header must list the entry’s id, type and data.');
    return undefined;
  }
  const before = issues.items.length;
  for (const key of Object.keys(header))
    if (!HEADER_KEYS.has(key))
      issues.add(
        path,
        `/${segment(key)}`,
        'unknown-field',
        `${key} is not part of an entry file’s header.`,
      );
  if (header.format !== undefined && header.format !== ENTRY_FORMAT)
    issues.add(
      path,
      '/format',
      'not-an-option',
      `This file is in a format the Hub does not read (${String(header.format)}).`,
    );
  if (
    header.id !== undefined &&
    (typeof header.id !== 'string' || !new RegExp(PATTERNS.uuid).test(header.id))
  )
    issues.add(
      path,
      '/id',
      'invalid-format',
      'The id must be an entry id such as 3f2b6c1e-…, or left out for a new entry.',
    );
  if (typeof header.type !== 'string' || header.type === '')
    issues.add(
      path,
      '/type',
      'required',
      'Say what kind of entry this is (type), for example hub.principle.',
    );
  if (
    header.typeVersion !== undefined &&
    (!Number.isInteger(header.typeVersion) || (header.typeVersion as number) < 1)
  )
    issues.add(
      path,
      '/typeVersion',
      'wrong-type',
      'The type version must be a whole number from 1.',
    );
  if (header.basis !== undefined && !BASES.includes(header.basis as Basis))
    issues.add(path, '/basis', 'not-an-option', `The basis must be one of ${BASES.join(', ')}.`);
  if (header.ai !== undefined && !AI_INVOLVEMENT.includes(header.ai as AiInvolvement))
    issues.add(
      path,
      '/ai',
      'not-an-option',
      `AI involvement must be one of ${AI_INVOLVEMENT.join(', ')}.`,
    );
  if (
    header.sources !== undefined &&
    (!Array.isArray(header.sources) || !header.sources.every(isRecord))
  )
    issues.add(path, '/sources', 'wrong-type', 'Sources must be a list.');
  if (header.data !== undefined && !isRecord(header.data))
    issues.add(path, '/data', 'wrong-type', 'The data must be a set of fields.');

  const fields = bodyFields(path, parts.body, issues);
  const data: Record<string, unknown> = isRecord(header.data) ? { ...header.data } : {};
  for (const [key, value] of fields ?? []) {
    if (Object.hasOwn(data, key))
      issues.add(
        path,
        `/data/${segment(key)}`,
        'not-unique',
        `${key} is given both in the header and below it.`,
      );
    data[key] = value;
  }
  if (issues.items.length > before || !fields) return undefined;
  return {
    path,
    ...(typeof header.id === 'string' ? { id: header.id } : {}),
    type: header.type as string,
    ...(header.typeVersion !== undefined ? { typeVersion: header.typeVersion as number } : {}),
    data,
    provenance: {
      ...(header.basis !== undefined ? { basis: header.basis as Basis } : {}),
      ...(header.ai !== undefined ? { ai: header.ai as AiInvolvement } : {}),
      ...(header.sources !== undefined ? { sources: header.sources as SourceRef[] } : {}),
    },
  };
}

/** Reads hub.yaml when the folder has one. Its tree tells the import what it should come to. */
export function parseManifest(
  text: string,
  issues: FileIssues,
): Partial<ExportManifest> | undefined {
  const document = parseDocument(text.replace(/\r\n/g, '\n'), { uniqueKeys: true });
  const value: unknown = document.errors.length === 0 ? document.toJS({ maxAliasCount: 0 }) : null;
  if (!isRecord(value)) {
    issues.add(MANIFEST_FILE, '', 'invalid-format', 'This file could not be read.');
    return undefined;
  }
  if (value.format !== EXPORT_FORMAT) {
    issues.add(
      MANIFEST_FILE,
      '/format',
      'not-an-option',
      `This folder is in a format the Hub does not read (${String(value.format)}).`,
    );
    return undefined;
  }
  return value as Partial<ExportManifest>;
}
