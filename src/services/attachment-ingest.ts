// Shared attachment ingestion for the ticket / project / task upload tools.
//
// A file reaches PSArelay in one of two ways:
//   1. `data`: the file's bytes as Base64 (every existing caller).
//   2. `file` / `files`: ChatGPT's file params (Apps SDK, tool _meta "openai/fileParams"). For a file the user
//      uploaded in the conversation ChatGPT sends { download_url, file_id, mime_type?, file_name? }, and PSArelay
//      downloads the original bytes from that URL. The URL is never logged.
//
// Every file is checked before anything is written: strict Base64, the 3 MB Autotask limit (decoded bytes),
// the type from the file's own signature against the declared type, executables refused, the filename cleaned.
// Then, per parent, ONE listing of its existing attachments: a file with the same name and byte size is reported
// as already attached instead of uploaded again (retries, double sends, a timeout that did write). After a
// create the attachment's metadata is read back and its size compared. A batch reports each file on its own;
// a failed file never undoes one that was attached.

import { createHash } from 'crypto';
import https from 'https';
import { BlockList, isIP } from 'net';
import { lookup as dnsLookup } from 'dns';

// Autotask's REST attachment limits (developer help "Attachment limits", read 2026-12-04):
//   - per file: "6 to 7 MB" through the API (the UI allows 10 MB; the UI figure "does not apply to the API");
//   - volume: at most 10,000,000 bytes of attachments in any five minutes, after which the API refuses attachment
//     creates for five minutes.
// Not stated: whether either is counted before or after Base64. The per-file default is the low end (6,000,000
// decoded bytes); MCP_ATTACHMENT_MAX_BYTES moves it (1 byte – 10 MB) once a live upload shows the real cut-off.
/** Default per-file limit, decoded bytes. */
export const MAX_ATTACHMENT_BYTES = 6_000_000;
/** The most MCP_ATTACHMENT_MAX_BYTES may allow: the Autotask UI's 10 MB. */
export const ATTACHMENT_BYTES_CEILING = 10 * 1024 * 1024;
/** Autotask's attachment volume per five minutes, and the share of it this server uses (room for other integrations). */
export const UPLOAD_WINDOW_MS = 5 * 60_000;
export const UPLOAD_WINDOW_BYTES = 9_500_000;
/** Files in one call. */
export const MAX_FILES_PER_CALL = 10;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;

/** The per-file limit in force (MCP_ATTACHMENT_MAX_BYTES, else 6,000,000), decoded bytes. */
export function maxAttachmentBytes(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(String(env.MCP_ATTACHMENT_MAX_BYTES ?? '').trim());
  return Number.isInteger(n) && n >= 1 ? Math.min(n, ATTACHMENT_BYTES_CEILING) : MAX_ATTACHMENT_BYTES;
}

/**
 * Bytes of attachments this server sent to Autotask in the last five minutes. A file that would push the window past
 * UPLOAD_WINDOW_BYTES is deferred (with the wait) instead of tripping Autotask's five-minute block. In-process: a
 * second PSArelay instance on the same database keeps its own count.
 */
export class UploadWindow {
  private sent: Array<{ at: number; bytes: number }> = [];
  constructor(private readonly budget = UPLOAD_WINDOW_BYTES, private readonly windowMs = UPLOAD_WINDOW_MS) {}
  private prune(now: number): void { this.sent = this.sent.filter((e) => now - e.at < this.windowMs); }
  used(now = Date.now()): number { this.prune(now); return this.sent.reduce((s, e) => s + e.bytes, 0); }
  /** Reserve room for a file; false when it doesn't fit yet. A file bigger than the whole budget fits only an empty window. */
  reserve(bytes: number, now = Date.now()): boolean {
    const used = this.used(now);
    if (used > 0 && used + bytes > this.budget) return false;
    this.sent.push({ at: now, bytes });
    return true;
  }
  /** Give back a reservation whose upload didn't happen. */
  release(bytes: number, now = Date.now()): void {
    const i = this.sent.findIndex((e) => e.bytes === bytes && now - e.at < this.windowMs);
    if (i >= 0) this.sent.splice(i, 1);
  }
  /** Seconds until a file of this size would fit. */
  waitSeconds(bytes: number, now = Date.now()): number {
    this.prune(now);
    let used = this.used(now);
    for (const e of [...this.sent].sort((a, b) => a.at - b.at)) {
      if (used === 0 || used + bytes <= this.budget) break;
      used -= e.bytes;
      if (used === 0 || used + bytes <= this.budget) return Math.max(1, Math.ceil((e.at + this.windowMs - now) / 1000));
    }
    return used === 0 || used + bytes <= this.budget ? 0 : Math.ceil(this.windowMs / 1000);
  }
}
/** The server's shared window. */
export const uploadWindow = new UploadWindow();

export type AttachmentErrorCode =
  | 'no_source' | 'multiple_sources' | 'too_many_files' | 'invalid_file_reference'
  | 'invalid_base64' | 'empty' | 'too_large' | 'type_mismatch' | 'blocked_type'
  | 'url_not_allowed' | 'expired_or_denied' | 'download_failed'
  | 'upload_window_full' | 'upstream_failed' | 'verification_failed';

export class AttachmentError extends Error {
  constructor(public readonly code: AttachmentErrorCode, message: string) { super(message); this.name = 'AttachmentError'; }
}

/** What ChatGPT sends for a field listed in "openai/fileParams". */
export interface OpenAIFileRef { download_url: string; file_id: string; mime_type?: string; file_name?: string }

export type ParentType = 'ticket' | 'project' | 'task';

export interface FileResult {
  index: number;
  fileName: string;
  /** deferred: valid, but Autotask's five-minute attachment volume is used up; send it again after retryAfterSeconds. */
  status: 'created' | 'exists' | 'duplicate_in_request' | 'deferred' | 'failed';
  retryAfterSeconds?: number;
  attachmentId: number | null;
  parent: { type: ParentType; id: number };
  bytes: number | null;
  contentType: string | null;
  sha256: string | null;
  source: 'base64' | 'chatgpt_file';
  /** created: metadata read back and the size matched. */
  verified: boolean;
  verification?: 'size_match' | 'size_mismatch' | 'not_readable_yet' | 'reconciled_after_error';
  publish?: number;
  /**
   * JPEG photos only: the EXIF Orientation tag, kept as uploaded. Any value but 1 means the pixels are stored
   * sideways or flipped and only the tag says which way is up; a viewer that ignores the tag shows it turned.
   */
  orientation?: { tag: number; meaning: string };
  error?: { code: AttachmentErrorCode; message: string };
}

// ---------------------------------------------------------------------------------------------------------------
// Sources

type Source =
  | { kind: 'base64'; data: string; name: string | undefined; contentType: string | undefined }
  | { kind: 'file'; ref: OpenAIFileRef; name: string | undefined; contentType: string | undefined };

const isFileRef = (v: unknown): v is OpenAIFileRef =>
  !!v && typeof v === 'object' && typeof (v as OpenAIFileRef).download_url === 'string' && typeof (v as OpenAIFileRef).file_id === 'string';

/** The call's sources: exactly one of data / file / files. Throws AttachmentError when that isn't so. */
export function collectSources(a: Record<string, any>): Source[] {
  const hasData = typeof a.data === 'string' && a.data.length > 0;
  const hasFile = a.file != null;
  const hasFiles = Array.isArray(a.files) ? a.files.length > 0 : a.files != null;
  const given = [hasData, hasFile, hasFiles].filter(Boolean).length;
  if (given === 0) throw new AttachmentError('no_source', 'Give the file: `file` (a file uploaded in the conversation), `files` (several), or `data` (Base64 bytes).');
  if (given > 1) throw new AttachmentError('multiple_sources', 'Give only one of `file`, `files` or `data`.');
  if (hasData) return [{ kind: 'base64', data: a.data, name: a.title ?? a.fullPath, contentType: a.contentType }];
  const refs: unknown[] = hasFile ? [a.file] : Array.isArray(a.files) ? a.files : [a.files];
  if (refs.length > MAX_FILES_PER_CALL) throw new AttachmentError('too_many_files', `At most ${MAX_FILES_PER_CALL} files per call; send the rest in another call.`);
  return refs.map((r, i) => {
    if (!isFileRef(r)) throw new AttachmentError('invalid_file_reference', `File ${i + 1} is not a file reference ({ download_url, file_id }). A file name or an image description can't be attached: the file itself has to be passed.`);
    // A single file may be renamed with `title`; in a batch each keeps its own name.
    const single = refs.length === 1;
    return { kind: 'file' as const, ref: r, name: (single ? a.title : undefined) ?? r.file_name, contentType: (single ? a.contentType : undefined) ?? r.mime_type };
  });
}

/** Base64 → bytes, strictly: only the Base64 alphabet (whitespace and a data: URL prefix allowed), padding right. */
export function decodeBase64Strict(input: string): Buffer {
  let s = input.trim();
  const m = /^data:[^;,]*;base64,/i.exec(s);
  if (m) s = s.slice(m[0].length);
  s = s.replace(/\s+/g, '');
  if (s.length === 0) throw new AttachmentError('empty', 'The file is empty.');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.replace(/=+$/, '').length % 4 === 1) {
    throw new AttachmentError('invalid_base64', '`data` is not valid Base64.');
  }
  const buf = Buffer.from(s, 'base64');
  if (buf.toString('base64').replace(/=+$/, '') !== s.replace(/=+$/, '')) throw new AttachmentError('invalid_base64', '`data` is not valid Base64.');
  return buf;
}

// ---------------------------------------------------------------------------------------------------------------
// Type and name

/** The type from the file's first bytes, or null when the signature isn't one we know. */
export function sniffMime(b: Buffer): string | null {
  const at = (o: number, ...bytes: number[]) => bytes.every((x, i) => b[o + i] === x);
  const ascii = (o: number, s: string) => b.length >= o + s.length && b.toString('latin1', o, o + s.length) === s;
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (ascii(4, 'ftyp') && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(b.toString('latin1', 8, 12))) return 'image/heic';
  if (at(0, 0x49, 0x49, 0x2a, 0x00) || at(0, 0x4d, 0x4d, 0x00, 0x2a)) return 'image/tiff';
  if (ascii(0, 'BM') && b.length > 14) return 'image/bmp';
  if (ascii(0, '%PDF-')) return 'application/pdf';
  if (at(0, 0x50, 0x4b, 0x03, 0x04)) return 'application/zip';
  if (at(0, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return 'application/x-ole-storage'; // .doc / .xls / .msg
  if (ascii(0, 'MZ')) return 'application/x-msdownload';
  if (at(0, 0x7f, 0x45, 0x4c, 0x46)) return 'application/x-elf';
  return null;
}

const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heic',
  tif: 'image/tiff', tiff: 'image/tiff', bmp: 'image/bmp', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', log: 'text/plain',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', msg: 'application/vnd.ms-outlook',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip', eml: 'message/rfc822', json: 'application/json', xml: 'application/xml',
};
const MIME_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic', 'image/tiff': 'tif', 'image/bmp': 'bmp', 'application/pdf': 'pdf' };
/** Extensions refused: programs and scripts. */
const BLOCKED_EXT = new Set(['exe', 'dll', 'com', 'scr', 'msi', 'msp', 'bat', 'cmd', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'jar', 'sh', 'cpl', 'lnk', 'reg']);
const BLOCKED_SNIFF = new Set(['application/x-msdownload', 'application/x-elf']);

const extOf = (name: string): string => { const m = /\.([A-Za-z0-9]{1,8})$/.exec(name); return m ? m[1]!.toLowerCase() : ''; };
const normMime = (t: string | undefined): string | undefined => {
  if (!t) return undefined;
  const m = t.split(';')[0]!.trim().toLowerCase();
  return m === 'image/jpg' || m === 'image/pjpeg' ? 'image/jpeg' : m === 'image/heif' ? 'image/heic' : m || undefined;
};
/** EXIF Orientation values 2–8: how a viewer must turn / flip the stored pixels. 1 = upright as stored. */
const ORIENTATION_MEANING: Record<number, string> = {
  2: 'mirrored', 3: 'rotate 180°', 4: 'flipped vertically', 5: 'mirrored and rotate 90° counter-clockwise',
  6: 'rotate 90° clockwise', 7: 'mirrored and rotate 90° clockwise', 8: 'rotate 90° counter-clockwise',
};

/**
 * A JPEG's EXIF Orientation tag (1–8), or null when the file isn't a JPEG or has no such tag. Read only: the bytes
 * are never changed, so a phone photo keeps the tag that tells viewers which way is up.
 */
export function jpegOrientation(b: Buffer): number | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1]!;
    if (marker === 0xda || marker === 0xd9) return null; // image data starts: no EXIF before it
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) return null;
    if (marker === 0xe1 && len >= 16 && b.toString('latin1', i + 4, i + 10) === 'Exif\0\0') {
      const t = i + 10; const end = i + 2 + len;
      const order = b.toString('latin1', t, t + 2);
      if (order !== 'II' && order !== 'MM') return null;
      const le = order === 'II';
      const r16 = (o: number) => (o + 2 <= end ? (le ? b.readUInt16LE(o) : b.readUInt16BE(o)) : -1);
      const r32 = (o: number) => (o + 4 <= end ? (le ? b.readUInt32LE(o) : b.readUInt32BE(o)) : -1);
      const ifdOff = r32(t + 4);
      if (ifdOff < 8) return null;
      const ifd = t + ifdOff; const n = r16(ifd);
      for (let k = 0; k < n && n > 0; k++) {
        const e = ifd + 2 + k * 12;
        if (r16(e) === 0x0112) { const v = r16(e + 8); return v >= 1 && v <= 8 ? v : null; }
      }
      return null;
    }
    i += 2 + len;
  }
  return null;
}

/** The family a sniffed signature covers: Office files are zip / OLE containers. */
const compatible = (declared: string, sniffed: string): boolean => {
  if (declared === sniffed) return true;
  if (declared === 'application/octet-stream' || declared === 'binary/octet-stream') return true;
  if (sniffed === 'application/zip') return /zip|openxmlformats|vnd\.oasis|epub|java-archive/.test(declared);
  if (sniffed === 'application/x-ole-storage') return /msword|ms-excel|ms-powerpoint|ms-outlook|vnd\.ms-|x-ole/.test(declared);
  return false;
};

/** A filename Autotask can show: no folders, control or reserved characters; ≤ 200 characters; never empty. */
export function safeFileName(name: string | undefined, contentType: string | undefined): string {
  let n = String(name ?? '').split(/[\\/]/).pop() ?? '';
  n = [...n].filter((ch) => { const c = ch.charCodeAt(0); return c > 0x1f && c !== 0x7f && !'<>:"|?*'.includes(ch); }).join('');
  n = n.replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  if (!n) n = 'attachment';
  const ext = contentType ? MIME_EXT[contentType] : undefined;
  if (ext && !extOf(n)) n = `${n}.${ext}`;
  if (n.length > 200) { const e = extOf(n); n = e ? `${n.slice(0, 199 - e.length)}.${e}` : n.slice(0, 200); }
  return n;
}

/** The content type to send, from the signature, the declared type and the extension. Throws on a mismatch or a program. */
export function resolveType(bytes: Buffer, declared: string | undefined, fileName: string): string {
  const sniffed = sniffMime(bytes);
  const ext = extOf(fileName);
  if ((sniffed && BLOCKED_SNIFF.has(sniffed)) || BLOCKED_EXT.has(ext)) {
    throw new AttachmentError('blocked_type', `"${fileName}" is a program or script; those aren't attached.`);
  }
  const d = normMime(declared);
  if (d && sniffed && !compatible(d, sniffed)) {
    throw new AttachmentError('type_mismatch', `"${fileName}" was given as ${d} but its contents are ${sniffed}.`);
  }
  const byExt = EXT_MIME[ext];
  if (d && d !== 'application/octet-stream') return d;
  if (sniffed && sniffed !== 'application/zip' && sniffed !== 'application/x-ole-storage') return sniffed;
  return byExt ?? sniffed ?? 'application/octet-stream';
}

// ---------------------------------------------------------------------------------------------------------------
// Download (ChatGPT file params)

const PRIVATE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) {
  PRIVATE.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001:db8::', 32]] as const) {
  PRIVATE.addSubnet(net, bits, 'ipv6');
}

/** True for an address on the public internet (not loopback, private, link-local, CGNAT, multicast, documentation…). */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 0) return false;
  if (v === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return isPublicAddress(mapped[1]!);
    return !PRIVATE.check(ip, 'ipv6');
  }
  return !PRIVATE.check(ip, 'ipv4');
}

/** Hosts a download URL may name: MCP_ATTACHMENT_URL_HOSTS (comma-separated; "*.example.com" covers subdomains), or any public host. */
export function allowedHosts(env: NodeJS.ProcessEnv = process.env): string[] | null {
  const raw = (env.MCP_ATTACHMENT_URL_HOSTS ?? '').trim();
  return raw ? raw.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean) : null;
}

/** Checks a download URL before any connection: HTTPS, no credentials, no IP-literal private host, host allowed. */
export function checkDownloadUrl(raw: string, hosts: string[] | null): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new AttachmentError('invalid_file_reference', 'The file reference has no usable download URL.'); }
  if (u.protocol !== 'https:') throw new AttachmentError('url_not_allowed', 'Only HTTPS file URLs are accepted.');
  if (u.username || u.password) throw new AttachmentError('url_not_allowed', 'File URLs with credentials are not accepted.');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(host) && !isPublicAddress(host)) throw new AttachmentError('url_not_allowed', 'That file URL points at a private address.');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new AttachmentError('url_not_allowed', 'That file URL points at a private host.');
  }
  if (hosts && !hosts.some((h) => (h.startsWith('*.') ? host.endsWith(h.slice(1)) : host === h))) {
    throw new AttachmentError('url_not_allowed', `File downloads from ${host} are not allowed on this server (MCP_ATTACHMENT_URL_HOSTS).`);
  }
  return u;
}

export interface DownloadResult { bytes: Buffer; contentType: string | undefined }
export type Downloader = (url: string, opts: { maxBytes: number; hosts: string[] | null }) => Promise<DownloadResult>;

/**
 * GET a file URL with bounded memory and time. Every address the name resolves to is checked at connect time (so a
 * DNS answer can't swap in a private address after the check), redirects are followed only to URLs that pass the
 * same checks (at most 3), no credentials or cookies are sent, and the body is cut off past maxBytes.
 */
export const httpsDownload: Downloader = async (url, { maxBytes, hosts }) => {
  let current = checkDownloadUrl(url, hosts);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const r = await new Promise<{ redirect?: string; result?: DownloadResult }>((resolve, reject) => {
      const req = https.get(current, {
        timeout: DOWNLOAD_TIMEOUT_MS,
        headers: { Accept: '*/*', 'User-Agent': 'PSArelay-attachments' },
        lookup: (hostname, options, cb) => {
          dnsLookup(hostname, { ...(typeof options === 'object' ? options : {}), all: true }, (err, addrs) => {
            if (err) return (cb as any)(err);
            const list = (Array.isArray(addrs) ? addrs : [{ address: addrs as unknown as string, family: 4 }]) as Array<{ address: string; family: number }>;
            const bad = list.find((x) => !isPublicAddress(x.address));
            if (bad || !list.length) return (cb as any)(new AttachmentError('url_not_allowed', 'That file URL resolves to a private address.'));
            if (typeof options === 'object' && (options as { all?: boolean }).all) return (cb as any)(null, list);
            return (cb as any)(null, list[0]!.address, list[0]!.family);
          });
        },
      }, (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) { res.resume(); return resolve({ redirect: res.headers.location }); }
        if (status === 401 || status === 403 || status === 404 || status === 410) { res.resume(); return reject(new AttachmentError('expired_or_denied', `The file link was refused (HTTP ${status}); it may have expired. Upload the file again.`)); }
        if (status < 200 || status >= 300) { res.resume(); return reject(new AttachmentError('download_failed', `The file could not be downloaded (HTTP ${status}).`)); }
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) { res.destroy(); return reject(new AttachmentError('too_large', `The file is ${declared} bytes; the limit is ${maxBytes}.`)); }
        const chunks: Buffer[] = [];
        let n = 0;
        res.on('data', (c: Buffer) => {
          n += c.length;
          if (n > maxBytes) { res.destroy(); reject(new AttachmentError('too_large', `The file is over the ${maxBytes}-byte limit.`)); return; }
          chunks.push(c);
        });
        res.on('end', () => resolve({ result: { bytes: Buffer.concat(chunks), contentType: res.headers['content-type'] } }));
        res.on('error', (e) => reject(e instanceof AttachmentError ? e : new AttachmentError('download_failed', 'The file download was interrupted.')));
      });
      req.on('timeout', () => req.destroy(new AttachmentError('download_failed', 'The file download timed out.')));
      req.on('error', (e) => reject(e instanceof AttachmentError ? e : new AttachmentError('download_failed', 'The file could not be downloaded.')));
    });
    if (r.result) return r.result;
    current = checkDownloadUrl(new URL(r.redirect!, current).toString(), hosts);
  }
  throw new AttachmentError('download_failed', 'The file link redirected too many times.');
};

// ---------------------------------------------------------------------------------------------------------------
// Ingest

export interface PreparedFile { index: number; source: 'base64' | 'chatgpt_file'; fileName: string; contentType: string; bytes: number; sha256: string; base64: string; orientation?: number }

/** One source → checked bytes, or an AttachmentError. */
export async function prepareFile(src: Source, index: number, download: Downloader, hosts: string[] | null, maxBytes = maxAttachmentBytes()): Promise<PreparedFile> {
  let buf: Buffer;
  let fetchedType: string | undefined;
  if (src.kind === 'base64') buf = decodeBase64Strict(src.data);
  else { const d = await download(src.ref.download_url, { maxBytes, hosts }); buf = d.bytes; fetchedType = d.contentType; }
  if (buf.length === 0) throw new AttachmentError('empty', 'The file is empty.');
  if (buf.length > maxBytes) throw new AttachmentError('too_large', `The file is ${buf.length} bytes; the limit for one attachment through the Autotask API is ${maxBytes} bytes. Files are never resized or recompressed.`);
  const sniffed = sniffMime(buf);
  const declared = src.contentType ?? (normMime(fetchedType) === 'application/octet-stream' ? undefined : fetchedType);
  const provisional = safeFileName(src.name, normMime(declared) ?? sniffed ?? undefined);
  const contentType = resolveType(buf, declared, provisional);
  const orientation = contentType === 'image/jpeg' ? jpegOrientation(buf) : null;
  return {
    index, source: src.kind === 'base64' ? 'base64' : 'chatgpt_file', fileName: safeFileName(src.name, contentType), contentType,
    bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), base64: buf.toString('base64'),
    ...(orientation != null ? { orientation } : {}),
  };
}

export interface ParentOps {
  type: ParentType;
  id: number;
  /** The parent's existing attachments (metadata). */
  list(): Promise<Array<Record<string, any>>>;
  create(f: { title: string; fullPath: string; data: string; contentType: string; publish: number }): Promise<number>;
  /** One attachment's metadata, or null. */
  get(id: number): Promise<Record<string, any> | null>;
}

const nameOfRow = (r: Record<string, any>): string => String(r.title ?? r.fullPath ?? r.fileName ?? '').split(/[\\/]/).pop()!.trim().toLowerCase();
const sizeOfRow = (r: Record<string, any>): number | null => (r.fileSize == null || r.fileSize === '' ? null : Number(r.fileSize));
const matches = (r: Record<string, any>, f: PreparedFile) => nameOfRow(r) === f.fileName.toLowerCase() && sizeOfRow(r) === f.bytes;

export interface IngestOptions {
  publish?: number; allowDuplicate?: boolean; download?: Downloader; hosts?: string[] | null;
  /** Per-file limit (default: maxAttachmentBytes()). */
  maxBytes?: number;
  /** Five-minute volume tracker (default: the server's). */
  window?: UploadWindow;
}

/** Attach every source to one parent. Input errors (no / several sources) throw; per-file problems come back in the results. */
export async function ingestAttachments(args: Record<string, any>, parent: ParentOps, o: IngestOptions = {}): Promise<FileResult[]> {
  const sources = collectSources(args);
  const download = o.download ?? httpsDownload;
  const hosts = o.hosts === undefined ? allowedHosts() : o.hosts;
  const publish = o.publish ?? 1;
  const maxBytes = o.maxBytes ?? maxAttachmentBytes();
  const window = o.window ?? uploadWindow;
  const base = (i: number, src: Source): FileResult => ({
    index: i, fileName: safeFileName(src.name, undefined), status: 'failed', attachmentId: null, parent: { type: parent.type, id: parent.id },
    bytes: null, contentType: null, sha256: null, source: src.kind === 'base64' ? 'base64' : 'chatgpt_file', verified: false,
  });
  const fail = (r: FileResult, e: unknown): FileResult => ({
    ...r, status: 'failed',
    error: e instanceof AttachmentError ? { code: e.code, message: e.message } : { code: 'upstream_failed', message: e instanceof Error ? e.message : String(e) },
  });

  const prepared = await Promise.all(sources.map(async (src, i) => {
    try { return { r: base(i, src), f: await prepareFile(src, i, download, hosts, maxBytes) }; } catch (e) { return { r: fail(base(i, src), e), f: null }; }
  }));

  let existing: Array<Record<string, any>> | null = null;
  if (!o.allowDuplicate && prepared.some((p) => p.f)) {
    try { existing = await parent.list(); } catch { existing = null; }
  }

  const seen = new Map<string, number>();
  const out: FileResult[] = [];
  for (const { r, f } of prepared) {
    if (!f) { out.push(r); continue; }
    const row: FileResult = { ...r, fileName: f.fileName, bytes: f.bytes, contentType: f.contentType, sha256: f.sha256, publish };
    if (f.orientation != null) row.orientation = { tag: f.orientation, meaning: ORIENTATION_MEANING[f.orientation] ?? 'upright as stored' };
    if (!o.allowDuplicate && seen.has(f.sha256)) { out.push({ ...row, status: 'duplicate_in_request', attachmentId: out[seen.get(f.sha256)!]?.attachmentId ?? null }); continue; }
    seen.set(f.sha256, out.length);
    const already = existing?.find((x) => matches(x, f));
    if (already && !o.allowDuplicate) { out.push({ ...row, status: 'exists', attachmentId: Number(already.id) || null, verified: true, verification: 'size_match' }); continue; }
    if (!window.reserve(f.bytes)) {
      const wait = window.waitSeconds(f.bytes);
      out.push({ ...row, status: 'deferred', retryAfterSeconds: wait, error: { code: 'upload_window_full', message: `Autotask takes at most 10 MB of attachments in five minutes; send this one again in about ${Math.ceil(wait / 60)} min (files already attached won't be attached twice).` } });
      continue;
    }
    let id: number;
    try {
      id = await parent.create({ title: f.fileName, fullPath: f.fileName, data: f.base64, contentType: f.contentType, publish });
    } catch (e) {
      // A write that errored may still have landed (timeout, dropped reply): look before reporting a failure.
      const after = await parent.list().catch(() => null);
      const landed = after?.find((x) => matches(x, f));
      if (landed) { out.push({ ...row, status: 'created', attachmentId: Number(landed.id) || null, verified: true, verification: 'reconciled_after_error' }); existing?.push(landed); continue; }
      window.release(f.bytes);
      out.push(fail(row, e));
      continue;
    }
    const meta: Record<string, any> | null = await parent.get(id).catch(() => null);
    const size = meta ? sizeOfRow(meta) : null;
    const verification = !meta ? 'not_readable_yet' : size == null || size === f.bytes ? 'size_match' : 'size_mismatch';
    out.push({
      ...row, status: 'created', attachmentId: id, verified: verification === 'size_match', verification,
      ...(verification === 'size_mismatch' ? { error: { code: 'verification_failed' as const, message: `Autotask reports ${size} bytes for this attachment; ${f.bytes} were sent.` } } : {}),
    });
    existing?.push({ id, title: f.fileName, fileSize: f.bytes });
  }
  return out;
}

/** A one-line summary for the tool message. */
export function summarize(results: FileResult[], parentLabel: string): string {
  const created = results.filter((r) => r.status === 'created');
  const exists = results.filter((r) => r.status === 'exists' || r.status === 'duplicate_in_request');
  const failed = results.filter((r) => r.status === 'failed');
  const deferred = results.filter((r) => r.status === 'deferred');
  const names = (rs: FileResult[]) => rs.map((r) => `"${r.fileName}"`).join(', ');
  const parts: string[] = [];
  if (created.length) parts.push(`Attached ${names(created)} to ${parentLabel}${created.some((r) => !r.verified) ? ' (not all read back yet)' : ''}.`);
  if (exists.length) parts.push(`Already on ${parentLabel}, not attached again: ${names(exists)}.`);
  if (deferred.length) {
    const wait = Math.max(...deferred.map((r) => r.retryAfterSeconds ?? 0));
    parts.push(`Waiting on Autotask's 10 MB-per-five-minutes attachment limit: ${names(deferred)} — send ${deferred.length === 1 ? 'it' : 'them'} again in about ${Math.max(1, Math.ceil(wait / 60))} min.`);
  }
  if (failed.length) parts.push(`Not attached: ${failed.map((r) => `"${r.fileName}" — ${r.error?.message ?? 'failed'}`).join('; ')}`);
  const turned = results.filter((r) => r.status !== 'failed' && r.orientation && r.orientation.tag !== 1);
  if (turned.length) parts.push(`${names(turned)}: stored sideways or flipped with a rotation tag (kept as uploaded); a viewer that ignores the tag shows ${turned.length === 1 ? 'it' : 'them'} turned.`);
  return parts.join(' ');
}
