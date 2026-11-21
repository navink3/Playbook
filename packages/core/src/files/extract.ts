/**
 * Text extraction from documents. PDF pages are joined with a blank line and each page's
 * character range is recorded, so a source location (start, end, page) reads back its excerpt.
 */
import mammoth from 'mammoth';
import { extractText as extractPdfPages, getDocumentProxy } from 'unpdf';
import { decodeText } from './detect.js';
import type { DocumentFormat } from './limits.js';

/** A page's character range in the extracted text (C8 file_texts.pages). */
export interface PageRange {
  page: number;
  start: number;
  end: number;
}

export interface ExtractedText {
  text: string;
  /** Page ranges for PDFs; null for formats without pages. */
  pages: PageRange[] | null;
}

/** Between PDF pages in the extracted text. */
export const PAGE_SEPARATOR = '\n\n';

/** PostgreSQL text cannot hold NUL characters; PDFs sometimes produce them. */
function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
}

async function extractPdf(bytes: Uint8Array): Promise<ExtractedText> {
  // pdf.js may take ownership of the buffer it is given, so pass a copy. Verbosity 0 keeps its
  // console warnings (fonts, canvas) out of the server log.
  const document = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 });
  let pageTexts: string[];
  try {
    ({ text: pageTexts } = await extractPdfPages(document, { mergePages: false }));
  } finally {
    await document.loadingTask.destroy();
  }
  const pages: PageRange[] = [];
  let text = '';
  pageTexts.forEach((pageText, index) => {
    if (index > 0) text += PAGE_SEPARATOR;
    const start = text.length;
    text += clean(pageText).trimEnd();
    pages.push({ page: index + 1, start, end: text.length });
  });
  return { text, pages };
}

async function extractWord(bytes: Uint8Array): Promise<ExtractedText> {
  const result = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
  return { text: clean(result.value).trimEnd(), pages: null };
}

/** Extracts the text of a document. Throws if the document cannot be read. */
export async function extractDocumentText(
  format: DocumentFormat,
  bytes: Uint8Array,
): Promise<ExtractedText> {
  switch (format) {
    case 'pdf':
      return extractPdf(bytes);
    case 'docx':
      return extractWord(bytes);
    case 'txt':
    case 'md':
      return { text: clean(decodeText(bytes)).replace(/^\uFEFF/, ''), pages: null };
  }
}
