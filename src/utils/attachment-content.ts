// Read what is inside an attachment: the files in a zip, and the text of a PDF or a text file. An acceptance
// package (a zip with the signed PDF) is too big to send to a chat client as base64; its text is not.
// The files come from outside, so every size is capped before anything is unpacked.

import { inflateRawSync } from 'zlib';

export const MAX_ZIP_ENTRIES = 500;
export const MAX_ENTRY_BYTES = 50 * 1024 * 1024;
/** Text answered in one call; the rest is read with `pages`. */
export const DEFAULT_MAX_TEXT_CHARS = 40_000;
/** Text files in a zip this small (name, signature, date) are answered with the list. */
const SMALL_TEXT_BYTES = 2_000;

export class AttachmentContentError extends Error {}

interface ZipEntry { name: string; size: number; compressedSize: number; method: number; encrypted: boolean; headerOffset: number }

export const isZip = (b: Buffer): boolean => b.length >= 22 && b.readUInt32LE(0) === 0x04034b50;
export const isPdf = (b: Buffer): boolean => b.subarray(0, 1024).includes('%PDF-');

/** The files in a zip, from its central directory (folders left out). */
export function listZip(b: Buffer): ZipEntry[] {
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) if (b.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new AttachmentContentError('The zip file is damaged (no directory found).');
  const count = b.readUInt16LE(end + 10);
  let p = b.readUInt32LE(end + 16);
  if (count === 0xffff || p === 0xffffffff) throw new AttachmentContentError('This zip uses a format (Zip64) that is not supported.');
  if (count > MAX_ZIP_ENTRIES) throw new AttachmentContentError(`The zip holds ${count} files; at most ${MAX_ZIP_ENTRIES} are read.`);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw new AttachmentContentError('The zip file is damaged (bad directory entry).');
    const nameLen = b.readUInt16LE(p + 28);
    const name = b.toString('utf8', p + 46, p + 46 + nameLen);
    if (!name.endsWith('/')) {
      out.push({ name, method: b.readUInt16LE(p + 10), encrypted: (b.readUInt16LE(p + 8) & 1) === 1, compressedSize: b.readUInt32LE(p + 20), size: b.readUInt32LE(p + 24), headerOffset: b.readUInt32LE(p + 42) });
    }
    p += 46 + nameLen + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  return out;
}

/** One file's bytes. The size limit is enforced while unpacking: the size a zip states can be false. */
export function readZipEntry(b: Buffer, e: ZipEntry): Buffer {
  if (e.encrypted) throw new AttachmentContentError(`"${e.name}" is password-protected.`);
  if (e.size > MAX_ENTRY_BYTES) throw new AttachmentContentError(`"${e.name}" is ${e.size} bytes unpacked; at most ${MAX_ENTRY_BYTES} are read.`);
  const h = e.headerOffset;
  if (h + 30 > b.length || b.readUInt32LE(h) !== 0x04034b50) throw new AttachmentContentError(`"${e.name}" could not be found in the zip (damaged file).`);
  const start = h + 30 + b.readUInt16LE(h + 26) + b.readUInt16LE(h + 28);
  const raw = b.subarray(start, start + e.compressedSize);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new AttachmentContentError(`"${e.name}" is compressed in a way that is not supported (method ${e.method}).`);
  try {
    return inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
  } catch (err) {
    throw new AttachmentContentError(`"${e.name}" could not be unpacked: ${(err as Error).message}`);
  }
}

/** "3", "2-5" → first and last page (1-based), clipped to the document. */
export function pageRange(spec: string | undefined, total: number): { from: number; to: number } {
  if (spec == null || String(spec).trim() === '') return { from: 1, to: total };
  const m = /^\s*(\d+)\s*(?:-\s*(\d+)?\s*)?$/.exec(String(spec));
  const from = m ? Number(m[1]) : 0;
  const to = m ? (m[2] != null ? Number(m[2]) : /-/.test(String(spec)) ? total : from) : 0;
  if (from < 1 || to < from) throw new AttachmentContentError(`pages must look like "3", "2-5" or "6-" (got "${spec}").`);
  if (from > total) throw new AttachmentContentError(`The document has ${total} page(s); page ${from} does not exist.`);
  return { from, to: Math.min(to, total) };
}

export interface PdfPages { totalPages: number; page(n: number): Promise<string>; close(): Promise<void> }

async function openPdf(bytes: Buffer): Promise<PdfPages> {
  // unpdf is ESM and declares its types only through "exports", which this build's module resolution doesn't read.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { getDocumentProxy } = require('unpdf') as { getDocumentProxy(data: Uint8Array): Promise<any> };
  const doc = await getDocumentProxy(new Uint8Array(bytes));
  return {
    totalPages: doc.numPages,
    page: async (n) => {
      const { items } = await (await doc.getPage(n)).getTextContent();
      return (items as Array<{ str?: string; hasEOL?: boolean }>).map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : '')).join('').trim();
    },
    close: async () => { await doc.destroy?.(); },
  };
}

export interface TextResult {
  text: string;
  totalPages?: number;
  /** Pages answered, e.g. "1-12". */
  pages?: string;
  /** What to pass as `pages` for the rest. */
  nextPages?: string;
  truncated?: boolean;
  note?: string;
}

/** Text of a PDF (page by page, up to `maxChars`) or of a text file. */
export async function extractText(name: string, bytes: Buffer, o: { pages?: string | undefined; maxChars?: number | undefined } = {}, open: (b: Buffer) => Promise<PdfPages> = openPdf): Promise<TextResult> {
  const max = o.maxChars ?? DEFAULT_MAX_TEXT_CHARS;
  if (!isPdf(bytes)) {
    if (!/\.(txt|csv|log|md|json|xml|html?|eml)$/i.test(name) || bytes.includes(0)) throw new AttachmentContentError(`Text can be read from PDF and text files; "${name}" is neither. Use includeData for its bytes.`);
    const text = bytes.toString('utf8');
    return text.length > max ? { text: text.slice(0, max), truncated: true } : { text };
  }
  let pdf: PdfPages;
  try { pdf = await open(bytes); } catch (e) { throw new AttachmentContentError(`"${name}" could not be opened as a PDF: ${(e as Error).message}`); }
  try {
    const { from, to } = pageRange(o.pages, pdf.totalPages);
    const parts: string[] = [];
    let used = 0; let last = from - 1; let cut = false; let found = false;
    for (let n = from; n <= to; n++) {
      const t = await pdf.page(n);
      if (t) found = true;
      const part = `--- page ${n} ---\n${t}`;
      if (parts.length && used + part.length > max) break; // whole pages, except a first one that is too long by itself
      if (part.length > max) { parts.push(part.slice(0, max)); last = n; cut = true; break; }
      parts.push(part); used += part.length; last = n;
    }
    return {
      text: parts.join('\n\n'), totalPages: pdf.totalPages, pages: from === last ? `${from}` : `${from}-${last}`,
      ...(last < to ? { nextPages: `${last + 1}-${to}` } : {}),
      ...(cut ? { truncated: true } : {}),
      ...(!found ? { note: 'These pages hold no text; they are probably scanned images.' } : {}),
    };
  } finally {
    await pdf.close().catch(() => undefined);
  }
}

export interface AttachmentContent {
  /** Files in the zip; small text files (name, signature, date) with their text. */
  files?: Array<{ name: string; size: number; text?: string }>;
  /** The file inside the zip that `text` / `data` comes from. */
  file?: string;
  text?: TextResult;
  /** Base64 of the file inside the zip. */
  data?: string;
  dataOmittedReason?: string;
}

/** Open an attachment: list a zip and pick a file in it (`zipEntry`, else its only PDF), then answer text and / or bytes. */
export async function readAttachmentContent(name: string, bytes: Buffer, o: {
  zipEntry?: string | undefined; includeText?: boolean | undefined; includeData?: boolean | undefined; pages?: string | undefined; maxTextChars?: number | undefined; maxInlineBase64Bytes: number;
}, open?: (b: Buffer) => Promise<PdfPages>): Promise<AttachmentContent> {
  const text = (n: string, b: Buffer) => extractText(n, b, { pages: o.pages, maxChars: o.maxTextChars }, open);
  if (!isZip(bytes)) {
    if (o.zipEntry) throw new AttachmentContentError(`"${name}" is not a zip file, so zipEntry does not apply.`);
    return o.includeText ? { text: await text(name, bytes) } : {};
  }
  const entries = listZip(bytes);
  const files = entries.map((e) => {
    const small = /\.txt$/i.test(e.name) && e.size <= SMALL_TEXT_BYTES && !e.encrypted;
    return { name: e.name, size: e.size, ...(small ? { text: readZipEntry(bytes, e).toString('utf8').trim() } : {}) };
  });
  const pdfs = entries.filter((e) => /\.pdf$/i.test(e.name));
  const pick = o.zipEntry ? entries.find((e) => e.name === o.zipEntry) ?? entries.find((e) => e.name.toLowerCase() === o.zipEntry!.toLowerCase()) : o.includeText && pdfs.length === 1 ? pdfs[0] : undefined;
  if (o.zipEntry && !pick) throw new AttachmentContentError(`The zip has no file "${o.zipEntry}". It holds: ${entries.map((e) => e.name).join(', ') || 'nothing'}`);
  if (!pick) return { files };
  const content = readZipEntry(bytes, pick);
  const out: AttachmentContent = { files, file: pick.name };
  if (o.includeText) out.text = await text(pick.name, content);
  if (o.includeData && o.zipEntry) {
    const b64 = content.toString('base64');
    if (b64.length > o.maxInlineBase64Bytes) out.dataOmittedReason = `"${pick.name}" is ${b64.length} characters as base64, over the limit of ${o.maxInlineBase64Bytes}. Use includeText for its text, or raise maxInlineBase64Bytes.`;
    else out.data = b64;
  }
  return out;
}
