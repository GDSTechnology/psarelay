// Attachment ingestion: one source per call (Base64 or ChatGPT file params), strict Base64, the 6 MB limit, type
// from the contents, programs refused, URL checks before any connection, the duplicate check against what's already
// on the record, read-back verification, and batches that report each file on its own.

import { createHash } from 'crypto';
import {
  AttachmentError, checkDownloadUrl, collectSources, decodeBase64Strict, httpsDownload, ingestAttachments, isPublicAddress, jpegOrientation,
  MAX_ATTACHMENT_BYTES, maxAttachmentBytes, resolveType, safeFileName, sniffMime, summarize, UploadWindow, type Downloader, type ParentOps,
} from '../src/services/attachment-ingest';
import { TOOL_DEFINITIONS } from '../src/handlers/tool.definitions';

const jpeg = (seed: number, size = 2048) => { const b = Buffer.alloc(size, seed); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0; return b; };
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const pdf = () => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(64, 2)]);
const zip = () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 3)]);
const ref = (n: number, extra: Record<string, unknown> = {}) => ({ download_url: `https://files.example.com/f/${n}?sig=secret`, file_id: `file_${n}`, file_name: `89${65 + n}.jpg`, mime_type: 'image/jpeg', ...extra });

/** A parent whose attachments live in memory. */
function fakeParent(existing: Array<Record<string, any>> = []) {
  const rows = [...existing];
  let next = 1000;
  const parent: ParentOps & { rows: typeof rows } = {
    type: 'ticket', id: 40001, rows,
    list: jest.fn(async () => [...rows]),
    create: jest.fn(async (f) => { const id = next++; rows.push({ id, title: f.title, fileSize: Buffer.from(f.data, 'base64').length, contentType: f.contentType, publish: f.publish }); return id; }),
    get: jest.fn(async (id) => rows.find((r) => r.id === id) ?? null),
  };
  return parent;
}
const downloaderFor = (files: Record<string, Buffer>): Downloader => jest.fn(async (url: string) => {
  const b = files[url];
  if (!b) throw new AttachmentError('expired_or_denied', 'The file link was refused (HTTP 403); it may have expired.');
  return { bytes: b, contentType: 'image/jpeg' };
});

describe('sources', () => {
  test('exactly one of data / file / files', () => {
    expect(() => collectSources({ ticketId: 1 })).toThrow(expect.objectContaining({ code: 'no_source' }));
    expect(() => collectSources({ data: 'AAAA', file: ref(0) })).toThrow(expect.objectContaining({ code: 'multiple_sources' }));
    expect(() => collectSources({ file: ref(0), files: [ref(1)] })).toThrow(expect.objectContaining({ code: 'multiple_sources' }));
    expect(() => collectSources({ files: Array.from({ length: 11 }, (_, i) => ref(i)) })).toThrow(expect.objectContaining({ code: 'too_many_files' }));
  });

  test('an opaque handle or a bare string is not a file reference', () => {
    expect(() => collectSources({ file: 'sediment://abc' })).toThrow(expect.objectContaining({ code: 'invalid_file_reference' }));
    expect(() => collectSources({ files: [{ file_id: 'file_1' }] })).toThrow(expect.objectContaining({ code: 'invalid_file_reference' }));
  });

  test('a single file may be renamed; files in a batch keep their own names', () => {
    expect(collectSources({ file: ref(0), title: 'east-room.jpg' })[0]).toMatchObject({ kind: 'file', name: 'east-room.jpg' });
    expect(collectSources({ files: [ref(0), ref(1)], title: 'ignored.jpg' }).map((s) => s.name)).toEqual(['8965.jpg', '8966.jpg']);
  });
});

describe('Base64', () => {
  test('strict: alphabet, padding, data: URL prefix and whitespace allowed', () => {
    expect(decodeBase64Strict('aGVsbG8=').toString()).toBe('hello');
    expect(decodeBase64Strict('data:image/png;base64,aGVs\nbG8=').toString()).toBe('hello');
    for (const bad of ['aGVsbG8*', 'a', 'aGVsbG8===', '%%%%']) expect(() => decodeBase64Strict(bad)).toThrow(expect.objectContaining({ code: 'invalid_base64' }));
    expect(() => decodeBase64Strict('   ')).toThrow(expect.objectContaining({ code: 'empty' }));
  });
});

describe('type and name', () => {
  test('signatures', () => {
    expect(sniffMime(jpeg(1))).toBe('image/jpeg');
    expect(sniffMime(png())).toBe('image/png');
    expect(sniffMime(pdf())).toBe('application/pdf');
    expect(sniffMime(Buffer.from('plain text'))).toBeNull();
  });

  test('declared type must agree with the contents; Office files are zip containers; programs refused', () => {
    expect(resolveType(jpeg(1), 'image/jpg', 'a.jpg')).toBe('image/jpeg');
    expect(resolveType(jpeg(1), undefined, 'a')).toBe('image/jpeg');
    expect(() => resolveType(pdf(), 'image/png', 'a.png')).toThrow(expect.objectContaining({ code: 'type_mismatch' }));
    expect(resolveType(zip(), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a.docx')).toMatch(/wordprocessingml/);
    expect(resolveType(zip(), undefined, 'report.docx')).toMatch(/wordprocessingml/);
    expect(() => resolveType(Buffer.from('MZ\x90\x00rest'), 'image/png', 'a.png')).toThrow(expect.objectContaining({ code: 'blocked_type' }));
    expect(() => resolveType(Buffer.from('echo hi'), 'text/plain', 'run.ps1')).toThrow(expect.objectContaining({ code: 'blocked_type' }));
    expect(resolveType(Buffer.from('a,b\n1,2'), undefined, 'x.csv')).toBe('text/csv');
  });

  test('file names: no folders or reserved characters, an extension from the type, never empty', () => {
    expect(safeFileName('C:\\Users\\x\\photo.jpg', 'image/jpeg')).toBe('photo.jpg');
    expect(safeFileName('../../etc/pass<wd>', undefined)).toBe('passwd');
    expect(safeFileName('8965', 'image/jpeg')).toBe('8965.jpg');
    expect(safeFileName('', 'application/pdf')).toBe('attachment.pdf');
    expect(safeFileName(`${'a'.repeat(300)}.pdf`, 'application/pdf')).toHaveLength(200);
  });
});

describe('download URLs', () => {
  test('public addresses only', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1']) expect(isPublicAddress(ip)).toBe(false);
    for (const ip of ['8.8.8.8', '20.1.2.3', '2606:4700::1111']) expect(isPublicAddress(ip)).toBe(true);
  });

  test('checked before any connection: HTTPS, no credentials, no private host, the allow-list when set', () => {
    const code = (url: string, hosts: string[] | null = null) => { try { checkDownloadUrl(url, hosts); return 'ok'; } catch (e) { return (e as AttachmentError).code; } };
    expect(code('https://files.example.com/a')).toBe('ok');
    expect(code('http://files.example.com/a')).toBe('url_not_allowed');
    expect(code('https://user:pw@files.example.com/a')).toBe('url_not_allowed');
    expect(code('https://127.0.0.1/a')).toBe('url_not_allowed');
    expect(code('https://[::1]/a')).toBe('url_not_allowed');
    expect(code('https://localhost/a')).toBe('url_not_allowed');
    expect(code('https://metadata.internal/a')).toBe('url_not_allowed');
    expect(code('sediment://abc')).toBe('url_not_allowed');
    expect(code('not a url')).toBe('invalid_file_reference');
    expect(code('https://cdn.files.example.com/a', ['*.example.com'])).toBe('ok');
    expect(code('https://evil.example.net/a', ['*.example.com'])).toBe('url_not_allowed');
  });

  test('the real downloader refuses a private target without connecting', async () => {
    await expect(httpsDownload('https://127.0.0.1:1/x', { maxBytes: 10, hosts: null })).rejects.toMatchObject({ code: 'url_not_allowed' });
    await expect(httpsDownload('https://localhost/x', { maxBytes: 10, hosts: null })).rejects.toMatchObject({ code: 'url_not_allowed' });
  });
});

describe('ingest', () => {
  test('legacy Base64 call: created, read back, size verified', async () => {
    const parent = fakeParent();
    const data = png().toString('base64');
    const [r] = await ingestAttachments({ ticketId: 40001, title: 'screenshot.png', data }, parent, { window: new UploadWindow(), hosts: null });
    expect(r).toMatchObject({ status: 'created', attachmentId: 1000, fileName: 'screenshot.png', contentType: 'image/png', bytes: 72, source: 'base64', verified: true, verification: 'size_match', publish: 1 });
    expect(r!.sha256).toBe(createHash('sha256').update(png()).digest('hex'));
    expect(parent.create).toHaveBeenCalledWith({ title: 'screenshot.png', fullPath: 'screenshot.png', data, contentType: 'image/png', publish: 1 });
  });

  test('six uploaded photos: six distinct attachments with their own names; the URL is only used to download', async () => {
    const parent = fakeParent();
    const files = Array.from({ length: 6 }, (_, i) => ref(i));
    const download = downloaderFor(Object.fromEntries(files.map((f, i) => [f.download_url, jpeg(i + 10)])));
    const out = await ingestAttachments({ ticketId: 40001, files }, parent, { download, window: new UploadWindow(), hosts: null });
    expect(out.map((r) => [r.status, r.fileName, r.verified])).toEqual(files.map((f) => ['created', f.file_name, true]));
    expect(new Set(out.map((r) => r.attachmentId)).size).toBe(6);
    expect(parent.list).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(out)).not.toContain('sig=secret');
  });

  test('a retry finds them attached and attaches nothing again; allowDuplicate overrides', async () => {
    const parent = fakeParent();
    const files = [ref(0), ref(1)];
    const download = downloaderFor({ [files[0]!.download_url]: jpeg(1), [files[1]!.download_url]: jpeg(2) });
    await ingestAttachments({ files }, parent, { download, window: new UploadWindow(), hosts: null });
    const again = await ingestAttachments({ files }, parent, { download, window: new UploadWindow(), hosts: null });
    expect(again.map((r) => r.status)).toEqual(['exists', 'exists']);
    expect(parent.create).toHaveBeenCalledTimes(2);
    const forced = await ingestAttachments({ file: files[0] }, parent, { download, window: new UploadWindow(), hosts: null, allowDuplicate: true });
    expect(forced[0]!.status).toBe('created');
  });

  test('the same photo twice in one call is attached once', async () => {
    const parent = fakeParent();
    const a = ref(0), b = ref(1, { file_name: '8965.jpg' });
    const out = await ingestAttachments({ files: [a, b] }, parent, { download: downloaderFor({ [a.download_url]: jpeg(1), [b.download_url]: jpeg(1) }), window: new UploadWindow(), hosts: null });
    expect(out.map((r) => r.status)).toEqual(['created', 'duplicate_in_request']);
    expect(out[1]!.attachmentId).toBe(out[0]!.attachmentId);
  });

  test('partial batch: an expired link, an oversized file and a mismatched type fail alone; the rest are attached', async () => {
    const parent = fakeParent();
    const ok = ref(0), expired = ref(1), big = ref(2), wrong = ref(3, { mime_type: 'image/png' });
    const download = downloaderFor({ [ok.download_url]: jpeg(1), [big.download_url]: jpeg(2, MAX_ATTACHMENT_BYTES + 1), [wrong.download_url]: pdf() });
    const out = await ingestAttachments({ files: [ok, expired, big, wrong] }, parent, { download, window: new UploadWindow(), hosts: null });
    expect(out.map((r) => [r.status, r.error?.code])).toEqual([['created', undefined], ['failed', 'expired_or_denied'], ['failed', 'too_large'], ['failed', 'type_mismatch']]);
    expect(parent.create).toHaveBeenCalledTimes(1);
    expect(summarize(out, 'ticket T20260101.0001')).toMatch(/^Attached "8965.jpg" to ticket T20260101.0001\. Not attached: "8966.jpg" — The file link was refused/);
  });

  test('exactly the per-file limit (6,000,000 bytes) is accepted; one byte more is refused before any write', async () => {
    expect(MAX_ATTACHMENT_BYTES).toBe(6_000_000);
    const parent = fakeParent();
    const atLimit = jpeg(1, MAX_ATTACHMENT_BYTES);
    const [ok] = await ingestAttachments({ title: 'a.jpg', data: atLimit.toString('base64') }, parent, { window: new UploadWindow(), hosts: null });
    expect(ok!.status).toBe('created');
    const [no] = await ingestAttachments({ title: 'b.jpg', data: jpeg(2, MAX_ATTACHMENT_BYTES + 1).toString('base64') }, parent, { window: new UploadWindow(), hosts: null });
    expect(no).toMatchObject({ status: 'failed', error: { code: 'too_large' } });
    expect(parent.create).toHaveBeenCalledTimes(1);
  });

  test('a create that errors but landed is reconciled, not repeated; one that did not land fails', async () => {
    const landed = fakeParent();
    (landed.create as jest.Mock).mockImplementationOnce(async (f) => { landed.rows.push({ id: 77, title: f.title, fileSize: Buffer.from(f.data, 'base64').length }); throw new Error('socket hang up'); });
    const [r1] = await ingestAttachments({ title: 'a.png', data: png().toString('base64') }, landed, { window: new UploadWindow(), hosts: null });
    expect(r1).toMatchObject({ status: 'created', attachmentId: 77, verification: 'reconciled_after_error' });

    const lost = fakeParent();
    (lost.create as jest.Mock).mockRejectedValueOnce(new Error('HTTP 500'));
    const [r2] = await ingestAttachments({ title: 'a.png', data: png().toString('base64') }, lost, { window: new UploadWindow(), hosts: null });
    expect(r2).toMatchObject({ status: 'failed', error: { code: 'upstream_failed', message: 'HTTP 500' } });
  });

  test('read-back: a size mismatch is reported; metadata not visible yet is not a failure', async () => {
    const parent = fakeParent();
    (parent.get as jest.Mock).mockResolvedValueOnce({ id: 1000, fileSize: 5 });
    const [bad] = await ingestAttachments({ title: 'a.png', data: png().toString('base64') }, parent, { window: new UploadWindow(), hosts: null });
    expect(bad).toMatchObject({ status: 'created', verified: false, verification: 'size_mismatch', error: { code: 'verification_failed' } });
    (parent.get as jest.Mock).mockResolvedValueOnce(null);
    const [lag] = await ingestAttachments({ title: 'b.png', data: Buffer.concat([png(), Buffer.from([9])]).toString('base64') }, parent, { window: new UploadWindow(), hosts: null });
    expect(lag).toMatchObject({ status: 'created', verified: false, verification: 'not_readable_yet' });
  });

  test('missing or several sources throw before anything is read or written', async () => {
    const parent = fakeParent();
    await expect(ingestAttachments({ ticketId: 1 }, parent)).rejects.toMatchObject({ code: 'no_source' });
    await expect(ingestAttachments({ data: 'aGVsbG8=', file: ref(0) }, parent)).rejects.toMatchObject({ code: 'multiple_sources' });
    expect(parent.list).not.toHaveBeenCalled();
    expect(parent.create).not.toHaveBeenCalled();
  });

  test('a lower per-file limit also stops a download (maxBytes is passed to the downloader)', async () => {
    const parent = fakeParent();
    const download = jest.fn(async (_u: string, o: { maxBytes: number }) => { expect(o.maxBytes).toBe(1000); return { bytes: jpeg(1, 1001), contentType: 'image/jpeg' }; });
    const [r] = await ingestAttachments({ file: ref(0) }, parent, { download, window: new UploadWindow(), hosts: null, maxBytes: 1000 });
    expect(r).toMatchObject({ status: 'failed', error: { code: 'too_large' } });
  });

  test('six 2 MB photos: four fit Autotask\'s 10 MB / 5 min volume, two come back deferred; the next call attaches only those two', async () => {
    const parent = fakeParent();
    const files = Array.from({ length: 6 }, (_, i) => ref(i));
    const download = downloaderFor(Object.fromEntries(files.map((f, i) => [f.download_url, jpeg(i + 20, 2_000_000)])));
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const window = new UploadWindow();
    const first = await ingestAttachments({ files }, parent, { download, window, hosts: null });
    expect(first.map((r) => r.status)).toEqual(['created', 'created', 'created', 'created', 'deferred', 'deferred']);
    expect(first[4]).toMatchObject({ error: { code: 'upload_window_full' }, retryAfterSeconds: 300 });
    expect(summarize(first, 'the ticket')).toMatch(/send them again in about 5 min/);
    expect(parent.create).toHaveBeenCalledTimes(4);
    now += 5 * 60_000;
    const second = await ingestAttachments({ files }, parent, { download, window, hosts: null });
    expect(second.map((r) => r.status)).toEqual(['exists', 'exists', 'exists', 'exists', 'created', 'created']);
    expect(parent.create).toHaveBeenCalledTimes(6);
  });

  test('a failed upload gives its room in the window back', async () => {
    const parent = fakeParent();
    (parent.create as jest.Mock).mockRejectedValueOnce(new Error('HTTP 500'));
    const window = new UploadWindow(3000);
    await ingestAttachments({ title: 'a.jpg', data: jpeg(1, 2000).toString('base64') }, parent, { window, hosts: null });
    expect(window.used()).toBe(0);
  });

  test('invalid Base64 is refused without a write', async () => {
    const parent = fakeParent();
    const [r] = await ingestAttachments({ title: 'a.png', data: 'not base64!!' }, parent, { window: new UploadWindow(), hosts: null });
    expect(r).toMatchObject({ status: 'failed', error: { code: 'invalid_base64' } });
    expect(parent.create).not.toHaveBeenCalled();
  });
});

/** A JPEG whose EXIF block carries Orientation = tag, in Intel (II) or Motorola (MM) byte order. */
function exifJpeg(tag: number, order: 'II' | 'MM' = 'II'): Buffer {
  const le = order === 'II';
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  tiff.write(order, 0, 'latin1');
  if (le) { tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4); tiff.writeUInt16LE(1, 8); tiff.writeUInt16LE(0x0112, 10); tiff.writeUInt16LE(3, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt16LE(tag, 18); }
  else { tiff.writeUInt16BE(42, 2); tiff.writeUInt32BE(8, 4); tiff.writeUInt16BE(1, 8); tiff.writeUInt16BE(0x0112, 10); tiff.writeUInt16BE(3, 12); tiff.writeUInt32BE(1, 14); tiff.writeUInt16BE(tag, 18); }
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.alloc(4); app1[0] = 0xff; app1[1] = 0xe1; app1.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, body, Buffer.from([0xff, 0xda, 0x00, 0x02]), Buffer.alloc(256, 7), Buffer.from([0xff, 0xd9])]);
}

describe('photo orientation (EXIF)', () => {
  test('reads the tag in both byte orders; none, non-JPEG and a cut-off block give null', () => {
    expect(jpegOrientation(exifJpeg(6))).toBe(6);
    expect(jpegOrientation(exifJpeg(8, 'MM'))).toBe(8);
    expect(jpegOrientation(exifJpeg(1))).toBe(1);
    expect(jpegOrientation(jpeg(1))).toBeNull();
    expect(jpegOrientation(png())).toBeNull();
    expect(jpegOrientation(exifJpeg(6).subarray(0, 20))).toBeNull();
    expect(jpegOrientation(exifJpeg(9))).toBeNull();
  });

  test('a sideways phone photo is attached byte for byte, and the result says it relies on the tag', async () => {
    const parent = fakeParent();
    const photo = exifJpeg(6);
    const data = photo.toString('base64');
    const out = await ingestAttachments({ ticketId: 40001, title: 'portrait.jpg', data }, parent, { window: new UploadWindow(), hosts: null });
    expect(out[0]).toMatchObject({ status: 'created', orientation: { tag: 6, meaning: 'rotate 90° clockwise' } });
    expect((parent.create as jest.Mock).mock.calls[0][0].data).toBe(data); // never rotated or re-encoded
    expect(summarize(out, 'T20260101.0001')).toMatch(/"portrait\.jpg": stored sideways or flipped with a rotation tag/);
  });

  test('an upright photo reports tag 1 and adds no warning; a photo without EXIF has no orientation field', async () => {
    const parent = fakeParent();
    const out = await ingestAttachments({ ticketId: 40001, files: [ref(1), ref(2)] }, parent, {
      download: downloaderFor({ [ref(1).download_url]: exifJpeg(1), [ref(2).download_url]: jpeg(3) }), window: new UploadWindow(), hosts: null,
    });
    expect(out[0]!.orientation).toEqual({ tag: 1, meaning: 'upright as stored' });
    expect(out[1]!.orientation).toBeUndefined();
    expect(summarize(out, 'T20260101.0001')).not.toMatch(/rotation tag/);
  });
});

describe('limits', () => {
  test('per-file limit: 6,000,000 by default; MCP_ATTACHMENT_MAX_BYTES moves it, never past 10 MB', () => {
    expect(maxAttachmentBytes({})).toBe(6_000_000);
    expect(maxAttachmentBytes({ MCP_ATTACHMENT_MAX_BYTES: '7000000' })).toBe(7_000_000);
    expect(maxAttachmentBytes({ MCP_ATTACHMENT_MAX_BYTES: '99999999' })).toBe(10 * 1024 * 1024);
    expect(maxAttachmentBytes({ MCP_ATTACHMENT_MAX_BYTES: 'big' })).toBe(6_000_000);
    expect(maxAttachmentBytes({ MCP_ATTACHMENT_MAX_BYTES: '0' })).toBe(6_000_000);
  });

  test('five-minute window: fills, says how long to wait, empties as uploads age out', () => {
    const w = new UploadWindow(10, 60_000);
    expect(w.reserve(4, 0)).toBe(true);
    expect(w.reserve(4, 10_000)).toBe(true);
    expect(w.reserve(4, 20_000)).toBe(false);
    expect(w.waitSeconds(4, 20_000)).toBe(40);
    expect(w.reserve(4, 60_000)).toBe(true);
    expect(w.used(130_000)).toBe(0);
    expect(w.reserve(50, 130_000)).toBe(true); // bigger than the budget: only into an empty window
    expect(w.reserve(1, 130_001)).toBe(false);
  });
});

describe('through the tool handler', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { AutotaskService } = require('../src/services/autotask.service');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { AutotaskToolHandler } = require('../src/handlers/tool.handler');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Logger } = require('../src/utils/logger');
  const logger = new Logger('error');
  const config = { name: 't', version: '0', autotask: { username: 'u@e.com', secret: 's', integrationCode: 'ic', apiUrl: 'https://x/ATServicesRest/' } };
  afterEach(() => jest.restoreAllMocks());

  function mk() {
    const s = new AutotaskService(config, logger);
    const rows: Array<Record<string, any>> = [];
    jest.spyOn(s, 'getTicket').mockResolvedValue({ id: 40001, ticketNumber: 'T20260101.0001', title: 'Example ticket' });
    jest.spyOn(s, 'searchTicketAttachments').mockImplementation(async () => [...rows]);
    const create = jest.spyOn(s, 'createTicketAttachment').mockImplementation(async (_id: any, f: any) => { const id = 5000 + rows.length; rows.push({ id, title: f.title, fileSize: Buffer.from(f.data, 'base64').length }); return id; });
    jest.spyOn(s, 'getTicketAttachment').mockImplementation(async (_t: any, id: any) => rows.find((r) => r.id === id) ?? null);
    return { h: new AutotaskToolHandler(s, logger), create };
  }
  const parse = (r: { content: Array<{ text: string }> }) => JSON.parse(r.content[0]!.text);

  test('legacy Base64 call keeps { id, entityType, parentType, parentId } and adds the per-file row', async () => {
    const { h, create } = mk();
    const res = await h.callTool('autotask_create_ticket_attachment', { ticketId: 40001, title: 'screenshot.png', data: png().toString('base64') });
    expect(res.isError).toBeFalsy();
    const body = parse(res);
    const result = body.data ?? body.result ?? body;
    expect(result).toMatchObject({ id: 5000, entityType: 'TicketAttachments', parentType: 'Tickets', parentId: 40001, created: 1, failed: 0 });
    expect(result.files[0]).toMatchObject({ status: 'created', verified: true, contentType: 'image/png' });
    expect(JSON.stringify(body)).toContain('T20260101.0001');
    expect(create).toHaveBeenCalledTimes(1);
  });

  test('Base64 without a file name, and a call where every file failed, come back as errors', async () => {
    const { h, create } = mk();
    expect((await h.callTool('autotask_create_ticket_attachment', { ticketId: 40001, data: png().toString('base64') })).isError).toBe(true);
    const bad = await h.callTool('autotask_create_ticket_attachment', { ticketId: 40001, title: 'x.png', data: '!!!' });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toMatch(/not valid Base64/);
    expect((await h.callTool('autotask_create_ticket_attachment', { ticketId: 40001 })).isError).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('tool definitions (ChatGPT file params)', () => {
  test.each(['autotask_create_ticket_attachment', 'autotask_create_project_attachment', 'autotask_create_task_attachment'])('%s declares file / files as file params', (name) => {
    const t = TOOL_DEFINITIONS.find((x) => x.name === name)!;
    expect(t._meta).toEqual({ 'openai/fileParams': ['file', 'files'] });
    const props = t.inputSchema.properties as Record<string, any>;
    for (const schema of [props.file, props.files.items]) {
      expect(Object.keys(schema.properties).sort()).toEqual(['download_url', 'file_id', 'file_name', 'mime_type']);
      expect(schema.required).toEqual(['download_url', 'file_id']);
    }
    expect(props.files.type).toBe('array');
    expect(props.data.type).toBe('string');
    expect(t.inputSchema.required).toHaveLength(1);
  });
});
