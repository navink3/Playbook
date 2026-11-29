/**
 * Documents: storage, upload checks and text extraction, as hub_app against real PostgreSQL.
 * Storage is a temporary folder, never ./storage.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@playbook/contracts';
import {
  MAX_DOCUMENT_BYTES,
  MAX_SPREADSHEET_BYTES,
  MAX_DATASET_ROWS,
  configureFileStorage,
  createDataset,
  createLocalFileStorage,
  extractFileText,
  getFile,
  getFileText,
  listFiles,
  readFileContent,
  readFileExcerpt,
  uploadFile,
  type FileStorage,
} from '../src/index.js';
import { createHarness, expectPlaybookError, type Harness } from './fixtures.js';
import {
  ELF_EXECUTABLE,
  EXECUTABLE,
  PDF_PAGES,
  PDF_TEXT,
  TEXT_FILE,
  TEXT_FILE_TEXT,
  WORD_PARAGRAPHS,
  WORD_TEXT,
  makeDocx,
  makePdf,
  makeXlsx,
  temporaryStorageRoot,
} from './files-fixtures.js';

let h: Harness;
let orgA: string;
let editorA: Actor;
let storageRoot: { root: string; remove(): Promise<void> };
let storage: FileStorage;

beforeAll(async () => {
  h = await createHarness();
  orgA = await h.createOrganisation({ name: 'Alpha' });
  editorA = await h.createMember(orgA, 'editor');
  storageRoot = await temporaryStorageRoot();
  storage = createLocalFileStorage(join(storageRoot.root, 'store'));
  configureFileStorage(storage);
});

afterAll(async () => {
  configureFileStorage(null);
  await h?.close();
  await storageRoot?.remove();
});

const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, 'utf8'));

async function storedFiles(orgId: string) {
  const result = await h.owner.query<{ id: string; storage_key: string; name: string }>(
    `select id, storage_key, name from files where org_id = $1 order by created_at`,
    [orgId],
  );
  return result.rows;
}

async function filesOnDisk(): Promise<string[]> {
  const root = join(storageRoot.root, 'store');
  if (!existsSync(root)) return [];
  return (await readdir(root, { recursive: true })).map(String);
}

describe('storage', () => {
  it('A crafted file name or key cannot write or read outside the storage root', async () => {
    const root = join(storageRoot.root, 'store');
    const outside = join(storageRoot.root, 'outside');
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'secret.txt'), 'not for you');

    // Crafted file names: the name is only shown, never used to store the file.
    const crafted = [
      '../../escape.txt',
      '../outside/planted.txt',
      '/etc/cron.d/planted.txt',
      '..\\..\\windows.txt',
      'nul\u0000byte.txt',
    ];
    for (const fileName of crafted) {
      const file = await uploadFile(h.db, editorA, { fileName, bytes: bytesOf('Hello') });
      expect(file.name).not.toMatch(/[\\/]/);
      expect(file.name.includes('\u0000')).toBe(false);
      expect(file.name.endsWith('.txt')).toBe(true);
    }
    const rows = await storedFiles(orgA);
    expect(rows.map((r) => r.name)).toEqual([
      'escape.txt',
      'planted.txt',
      'planted.txt',
      'windows.txt',
      'nulbyte.txt',
    ]);
    for (const row of rows) {
      // Keys are generated ids, and the bytes are inside the root under exactly that key.
      expect(row.storage_key).toMatch(/^[0-9a-f-]{36}$/);
      expect(await readFile(join(root, row.storage_key), 'utf8')).toBe('Hello');
    }
    expect(existsSync(resolve(root, '../../escape.txt'))).toBe(false);
    expect(existsSync(join(outside, 'planted.txt'))).toBe(false);
    expect(await readdir(outside)).toEqual(['secret.txt']);

    // Crafted keys are refused by the driver for put, get and delete.
    const keys = [
      '../outside/secret.txt',
      '../outside',
      '..',
      '.',
      '',
      '/etc/passwd',
      'a/../../outside/secret.txt',
      'a\\..\\b',
      '%2e%2e/outside',
      'UPPER',
      'with space',
      'a//b',
      'trailing/',
      'nul\u0000',
    ];
    for (const key of keys) {
      await expectPlaybookError(storage.put(key, bytesOf('x')), 'VALIDATION_FAILED');
      await expectPlaybookError(storage.get(key), 'VALIDATION_FAILED');
      await expectPlaybookError(storage.delete(key), 'VALIDATION_FAILED');
    }
    expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('not for you');

    // A symbolic link inside the root cannot lead out of it, as a folder or as the file itself.
    await symlink(outside, join(root, 'escape-folder'));
    await symlink(join(outside, 'secret.txt'), join(root, 'escape-file'));
    await expectPlaybookError(storage.put('escape-folder/new', bytesOf('x')), 'VALIDATION_FAILED');
    await expectPlaybookError(storage.get('escape-folder/secret'), 'VALIDATION_FAILED');
    await expectPlaybookError(storage.get('escape-file'), 'VALIDATION_FAILED');
    await expectPlaybookError(storage.put('escape-file', bytesOf('overwritten')), 'CONFLICT_STALE');
    expect(await readdir(outside)).toEqual(['secret.txt']);
    expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('not for you');

    // A good key round-trips, and an existing key is never overwritten.
    await storage.put('reports/2026', bytesOf('first'));
    await expectPlaybookError(storage.put('reports/2026', bytesOf('second')), 'CONFLICT_STALE');
    expect(Buffer.from(await storage.get('reports/2026')).toString()).toBe('first');
    await storage.delete('reports/2026');
    await expectPlaybookError(storage.get('reports/2026'), 'NOT_FOUND');
  });
});

describe('upload checks', () => {
  it('Oversized and disallowed files (including a renamed executable) are refused with a clear error', async () => {
    const before = (await storedFiles(orgA)).length;
    const onDiskBefore = (await filesOnDisk()).length;

    const tooBig = await expectPlaybookError(
      uploadFile(h.db, editorA, {
        fileName: 'board-pack.pdf',
        bytes: new Uint8Array(MAX_DOCUMENT_BYTES + 1),
      }),
      'FILE_TOO_LARGE',
    );
    expect(tooBig.message).toMatch(/too large.*25 MB/);
    expect(tooBig.details).toMatchObject({ maxBytes: MAX_DOCUMENT_BYTES });

    const sheetTooBig = await expectPlaybookError(
      createDataset(h.db, editorA, {
        fileName: 'sales.csv',
        bytes: new Uint8Array(MAX_SPREADSHEET_BYTES + 1).fill(0x31),
      }),
      'FILE_TOO_LARGE',
    );
    expect(sheetTooBig.message).toMatch(/10 MB/);

    const tooManyRows = await expectPlaybookError(
      createDataset(h.db, editorA, {
        fileName: 'orders.csv',
        bytes: bytesOf(`count\n${'1\n'.repeat(MAX_DATASET_ROWS + 1)}`),
      }),
      'FILE_TOO_LARGE',
    );
    expect(tooManyRows.message).toMatch(/100,000 rows/);

    const wrongExtension = await expectPlaybookError(
      uploadFile(h.db, editorA, { fileName: 'setup.exe', bytes: EXECUTABLE }),
      'FILE_TYPE_NOT_ALLOWED',
    );
    expect(wrongExtension.message).toMatch(/PDF, Word \(\.docx\), plain text/);
    await expectPlaybookError(
      uploadFile(h.db, editorA, { fileName: 'no-extension', bytes: bytesOf('hello') }),
      'FILE_TYPE_NOT_ALLOWED',
    );
    await expectPlaybookError(
      uploadFile(h.db, editorA, { fileName: 'sales.csv', bytes: bytesOf('a,b\n1,2') }),
      'FILE_TYPE_NOT_ALLOWED',
    );
    await expectPlaybookError(
      createDataset(h.db, editorA, { fileName: 'notes.txt', bytes: bytesOf('a,b\n1,2') }),
      'FILE_TYPE_NOT_ALLOWED',
    );

    // Renamed executables, checked by content.
    const renamed: [string, Uint8Array][] = [
      ['annual-report.pdf', EXECUTABLE],
      ['minutes.docx', EXECUTABLE],
      ['notes.txt', EXECUTABLE],
      ['readme.md', ELF_EXECUTABLE],
      ['script.txt', bytesOf('#!/bin/sh\nrm -rf /\n')],
    ];
    for (const [fileName, bytes] of renamed) {
      const error = await expectPlaybookError(
        uploadFile(h.db, editorA, { fileName, bytes }),
        'FILE_TYPE_NOT_ALLOWED',
      );
      expect(error.message).toMatch(/not a (valid PDF|valid Word file|text file)/);
    }
    for (const fileName of ['sales.csv', 'sales.xlsx'])
      await expectPlaybookError(
        createDataset(h.db, editorA, { fileName, bytes: EXECUTABLE }),
        'FILE_TYPE_NOT_ALLOWED',
      );

    // A Word file must really be one; macro-enabled files are refused.
    await expectPlaybookError(
      uploadFile(h.db, editorA, { fileName: 'policy.docx', bytes: makeXlsx([['a']]) }),
      'FILE_TYPE_NOT_ALLOWED',
    );
    const macros = await expectPlaybookError(
      uploadFile(h.db, editorA, {
        fileName: 'policy.docx',
        bytes: makeDocx(['Hello'], { 'word/vbaProject.bin': new Uint8Array([1, 2, 3]) }),
      }),
      'FILE_TYPE_NOT_ALLOWED',
    );
    expect(macros.message).toMatch(/macros/);
    await expectPlaybookError(
      uploadFile(h.db, editorA, { fileName: 'empty.txt', bytes: new Uint8Array() }),
      'VALIDATION_FAILED',
    );

    // Nothing was stored, in the database or on disk, and each refusal is in the audit log.
    expect(await storedFiles(orgA)).toHaveLength(before);
    expect(await filesOnDisk()).toHaveLength(onDiskBefore);
    const failed = (await h.auditRows({ action: 'file.upload', actorId: editorA.id })).filter(
      (r) => r.result === 'failed',
    );
    expect(failed.map((r) => r.details.code)).toContain('FILE_TOO_LARGE');
    expect(failed.map((r) => r.details.code)).toContain('FILE_TYPE_NOT_ALLOWED');
  });

  it('refuses uploads from viewers and into other organisations, and records agents for their person', async () => {
    const viewer = await h.createMember(orgA, 'viewer');
    await expectPlaybookError(
      uploadFile(h.db, viewer, { fileName: 'notes.txt', bytes: bytesOf('Hi') }),
      'FORBIDDEN',
    );
    const orgB = await h.createOrganisation({ name: 'Bravo' });
    await expectPlaybookError(
      uploadFile(h.db, editorA, { orgId: orgB, fileName: 'notes.txt', bytes: bytesOf('Hi') }),
      'NOT_FOUND',
    );
    const agentId = await h.createAgent(orgA, editorA.id, 'editor');
    const agent: Actor = { kind: 'agent', id: agentId, orgId: orgA, onBehalfOf: editorA.id };
    const file = await uploadFile(h.db, agent, { fileName: 'notes.md', bytes: bytesOf('# Hi') });
    expect(file.uploadedBy).toBe(editorA.id);
    expect(file.mediaType).toBe('text/markdown');
    const [audit] = await h.auditRows({ action: 'file.upload', actorId: agentId });
    expect(audit).toMatchObject({ result: 'allowed', on_behalf_of: editorA.id });
    await expectPlaybookError(
      uploadFile(h.db, editorA, {
        fileName: 'notes.txt',
        bytes: bytesOf('Hi'),
        repositoryId: await h.createRepository(orgB, editorA.id),
      }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      uploadFile(h.db, editorA, { fileName: 'x.txt' }),
      'VALIDATION_FAILED',
    );
  });
});

describe('text extraction', () => {
  it('Text extracted from a PDF, a Word file and a text file matches the fixtures, and a source location (start, end, page) reads back the right excerpt', async () => {
    const pdf = await uploadFile(h.db, editorA, {
      fileName: 'Margin review.pdf',
      bytes: makePdf(PDF_PAGES),
    });
    const word = await uploadFile(h.db, editorA, {
      fileName: 'Pricing policy.docx',
      bytes: makeDocx(WORD_PARAGRAPHS),
    });
    const text = await uploadFile(h.db, editorA, { fileName: 'terms.txt', bytes: TEXT_FILE });
    for (const file of [pdf, word, text]) expect(file.textStatus).toBe('ready');
    expect(pdf.mediaType).toBe('application/pdf');
    expect(word.mediaType).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(text.mediaType).toBe('text/plain');

    const pdfText = await getFileText(h.db, editorA, { fileId: pdf.id });
    expect(pdfText.text).toBe(PDF_TEXT);
    const page1 = PDF_PAGES[0].join('\n');
    const page2 = PDF_PAGES[1].join('\n');
    expect(pdfText.pages).toEqual([
      { page: 1, start: 0, end: page1.length },
      { page: 2, start: page1.length + 2, end: PDF_TEXT.length },
    ]);
    expect((await getFileText(h.db, editorA, { fileId: word.id })).text).toBe(WORD_TEXT);
    expect((await getFileText(h.db, editorA, { fileId: text.id })).text).toBe(TEXT_FILE_TEXT);

    const excerpt = (fileId: string, location: object) =>
      readFileExcerpt(h.db, editorA, { fileId, location }).then((r) => r.excerpt);

    // A page on its own, and a character range (with and without its page).
    expect(await excerpt(pdf.id, { page: 2 })).toBe(page2);
    expect(await excerpt(pdf.id, { page: 1 })).toBe(page1);
    const margin = 'Gross margin fell to 12% in March.';
    const marginAt = PDF_TEXT.indexOf(margin);
    expect(await excerpt(pdf.id, { start: marginAt, end: marginAt + margin.length })).toBe(margin);
    const prices = 'Raise list prices by 4% in April.';
    const pricesAt = PDF_TEXT.indexOf(prices);
    expect(await excerpt(pdf.id, { page: 2, start: pricesAt, end: pricesAt + prices.length })).toBe(
      prices,
    );

    const approval = 'Discounts above 10% need the sales director’s approval.';
    const approvalAt = WORD_TEXT.indexOf(approval);
    expect(await excerpt(word.id, { start: approvalAt, end: approvalAt + approval.length })).toBe(
      approval,
    );
    const fees = 'Late fees: 2% a month.';
    const feesAt = TEXT_FILE_TEXT.indexOf(fees);
    expect(await excerpt(text.id, { start: feesAt, end: feesAt + fees.length })).toBe(fees);

    await expectPlaybookError(
      readFileExcerpt(h.db, editorA, { fileId: pdf.id, location: { page: 3 } }),
      'VALIDATION_FAILED',
    );
  });

  it('keeps a document whose text cannot be read, marked failed, and can extract again', async () => {
    const broken = await uploadFile(h.db, editorA, {
      fileName: 'scan.pdf',
      bytes: bytesOf('%PDF-1.4\nthis is not really a PDF'),
    });
    expect(broken.textStatus).toBe('failed');
    const text = await getFileText(h.db, editorA, { fileId: broken.id });
    expect(text).toMatchObject({ textStatus: 'failed', text: null, pages: null });
    expect((await extractFileText(h.db, editorA, { fileId: broken.id })).textStatus).toBe('failed');

    const notes = await uploadFile(h.db, editorA, { fileName: 'n.md', bytes: bytesOf('# Plan') });
    await h.owner.query(`update files set text_status = 'pending' where id = $1`, [notes.id]);
    await h.owner.query(`delete from file_texts where file_id = $1`, [notes.id]);
    expect((await getFile(h.db, editorA, { fileId: notes.id })).textStatus).toBe('pending');
    expect((await extractFileText(h.db, editorA, { fileId: notes.id })).textStatus).toBe('ready');
    expect((await getFileText(h.db, editorA, { fileId: notes.id })).text).toBe('# Plan');
  });

  it('returns the stored bytes with their checksum, uploader and time', async () => {
    const bytes = makePdf([['One page']]);
    const file = await uploadFile(h.db, editorA, { fileName: 'one.pdf', bytes });
    const content = await readFileContent(h.db, editorA, { fileId: file.id });
    expect(Buffer.from(content.bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(content.file).toMatchObject({
      id: file.id,
      name: 'one.pdf',
      sizeBytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      uploadedBy: editorA.id,
      orgId: orgA,
      repositoryId: null,
    });
    expect(Date.parse(content.file.createdAt)).not.toBeNaN();
    expect(content).not.toHaveProperty('file.storageKey');
  });
});

describe('listing documents', () => {
  it("lists the organisation's documents newest first, a page at a time, without spreadsheets or removed files, and nothing to anyone else", async () => {
    const org = await h.createOrganisation({ name: 'Charlie' });
    const editor = await h.createMember(org, 'editor');
    const viewer = await h.createMember(org, 'viewer');
    const uploaded: string[] = [];
    for (const name of ['Board notes.txt', 'Pricing memo.md', 'Supplier terms.txt'])
      uploaded.push(
        (await uploadFile(h.db, editor, { fileName: name, bytes: bytesOf(`${name} in brief.`) }))
          .id,
      );
    // A dataset's spreadsheet is stored as a file, but is reached through the dataset.
    await createDataset(h.db, editor, {
      fileName: 'orders.csv',
      bytes: bytesOf('Region,Orders\nNorth,12\n'),
    });
    // A removed file is not listed.
    await h.owner.query(`update files set deleted_at = now() where id = $1`, [uploaded[0]]);

    const all = await listFiles(h.db, viewer, {});
    expect(all.items.map((f) => f.name)).toEqual(['Supplier terms.txt', 'Pricing memo.md']);
    expect(all).not.toHaveProperty('nextCursor');
    expect(all.items[0]).toMatchObject({ id: uploaded[2], orgId: org, uploadedBy: editor.id });

    const first = await listFiles(h.db, viewer, { orgId: org, limit: 1 });
    expect(first.items.map((f) => f.id)).toEqual([uploaded[2]]);
    const second = await listFiles(h.db, viewer, { limit: 1, cursor: first.nextCursor! });
    expect(second.items.map((f) => f.id)).toEqual([uploaded[1]]);
    expect(second).not.toHaveProperty('nextCursor');

    await expectPlaybookError(listFiles(h.db, editorA, { orgId: org }), 'NOT_FOUND');
    expect((await listFiles(h.db, editorA, {})).items.map((f) => f.orgId)).not.toContain(org);
    await expectPlaybookError(listFiles(h.db, viewer, { cursor: 'nonsense' }), 'VALIDATION_FAILED');
    const [audit] = await h.auditRows({ action: 'file.view', actorId: viewer.id });
    expect(audit).toMatchObject({ result: 'allowed' });
  });
});
