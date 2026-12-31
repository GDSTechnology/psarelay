// Reading inside an attachment: zip listing / unpacking, size limits, page ranges, long documents.
import { deflateRawSync } from 'zlib';
import { docxText, extractText, listZip, pageRange, readAttachmentContent, readZipEntry, type PdfPages } from '../src/utils/attachment-content';

function zip(files: Array<{ name: string; data: string | Buffer; flags?: number; size?: number; method?: number }>): Buffer {
  const local: Buffer[] = []; const central: Buffer[] = []; let at = 0;
  for (const f of files) {
    const raw = Buffer.from(f.data as string); const method = f.method ?? 8; const c = method === 8 ? deflateRawSync(raw) : raw; const n = Buffer.from(f.name);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(n.length, 26);
    const d = Buffer.alloc(46); d.writeUInt32LE(0x02014b50, 0); d.writeUInt16LE(f.flags ?? 0, 8); d.writeUInt16LE(method, 10); d.writeUInt32LE(c.length, 20); d.writeUInt32LE(f.size ?? raw.length, 24); d.writeUInt16LE(n.length, 28); d.writeUInt32LE(at, 42);
    local.push(l, n, c); central.push(d, n); at += 30 + n.length + c.length;
  }
  const dir = Buffer.concat(central); const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(dir.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...local, dir, e]);
}
const PDF = '%PDF-1.4 fake';
const pdf = (pages: string[]) => async (): Promise<PdfPages> => ({ totalPages: pages.length, page: async (n) => pages[n - 1]!, close: async () => undefined });
const LIMIT = { maxInlineBase64Bytes: 750_000 };

describe('zip', () => {
  const pkg = zip([{ name: 'Signed.pdf', data: PDF }, { name: 'Name.txt', data: 'A. Signer\r\n' }, { name: 'dir/', data: '' }]);
  test('an acceptance package: file list with the small text files, and the text of its PDF', async () => {
    const r = await readAttachmentContent('pkg.zip', pkg, { includeText: true, ...LIMIT }, pdf(['Total 100', 'Terms']));
    expect(r.files).toEqual([{ name: 'Signed.pdf', size: PDF.length }, { name: 'Name.txt', size: 11, text: 'A. Signer' }]);
    expect(r.file).toBe('Signed.pdf');
    expect(r.text).toMatchObject({ totalPages: 2, pages: '1-2' });
    expect(r.text!.text).toContain('Terms');
    expect(r.data).toBeUndefined();
  });
  test('one file from the zip as base64, up to the limit', async () => {
    expect((await readAttachmentContent('p.zip', pkg, { zipEntry: 'signed.PDF', includeData: true, ...LIMIT })).data).toBe(Buffer.from(PDF).toString('base64'));
    const big = await readAttachmentContent('p.zip', pkg, { zipEntry: 'Signed.pdf', includeData: true, maxInlineBase64Bytes: 5 });
    expect(big.data).toBeUndefined();
    expect(big.dataOmittedReason).toContain('over the limit');
  });
  test('an unknown name says what the zip holds', async () => {
    await expect(readAttachmentContent('p.zip', pkg, { zipEntry: 'x', ...LIMIT })).rejects.toThrow('It holds: Signed.pdf, Name.txt');
  });
  test('two PDFs: only the list, the caller picks', async () => {
    const r = await readAttachmentContent('p.zip', zip([{ name: 'a.pdf', data: PDF }, { name: 'b.pdf', data: PDF }]), { includeText: true, ...LIMIT });
    expect(r.text).toBeUndefined();
    expect(r.files).toHaveLength(2);
  });
  test('protected, damaged and oversized files are refused', () => {
    const read = (b: Buffer) => readZipEntry(b, listZip(b)[0]!);
    expect(() => read(zip([{ name: 'a', data: 'x', flags: 1 }]))).toThrow('password-protected');
    expect(() => read(zip([{ name: 'a', data: 'x', size: 60 * 1024 * 1024 }]))).toThrow('at most');
    expect(() => read(zip([{ name: 'a', data: Buffer.alloc(51 * 1024 * 1024), size: 10 }]))).toThrow('could not be unpacked'); // states a false size
    expect(() => listZip(Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(40)]))).toThrow('damaged');
    expect(read(zip([{ name: 'a', data: 'plain', method: 0 }])).toString()).toBe('plain');
  });
});

describe('text', () => {
  test('a long PDF comes in whole pages and says how to go on', async () => {
    const open = pdf(['a'.repeat(600), 'b'.repeat(600), 'c'.repeat(600)]);
    const first = await extractText('q.pdf', Buffer.from(PDF), { maxChars: 1000 }, open);
    expect(first).toMatchObject({ pages: '1', nextPages: '2-3', totalPages: 3 });
    expect(await extractText('q.pdf', Buffer.from(PDF), { maxChars: 5000, pages: '2-3' }, open)).not.toHaveProperty('nextPages');
  });
  test('a page too long by itself is cut and marked; a scan says it has no text', async () => {
    expect(await extractText('q.pdf', Buffer.from(PDF), { maxChars: 1000 }, pdf(['a'.repeat(3000)]))).toMatchObject({ truncated: true, pages: '1' });
    expect((await extractText('q.pdf', Buffer.from(PDF), {}, pdf(['', '']))).note).toContain('scanned');
  });
  test('page ranges', () => {
    expect(pageRange(undefined, 9)).toEqual({ from: 1, to: 9 });
    expect(pageRange('3', 9)).toEqual({ from: 3, to: 3 });
    expect(pageRange('6-', 9)).toEqual({ from: 6, to: 9 });
    expect(pageRange('2-50', 9)).toEqual({ from: 2, to: 9 });
    for (const bad of ['0', '5-2', 'x', '10']) expect(() => pageRange(bad, 9)).toThrow();
  });
  test('other file types are refused', async () => {
    await expect(extractText('photo.jpg', Buffer.from([1, 0, 2]))).rejects.toThrow('PDF, Word (.docx) and text files');
  });
});

describe('Word documents', () => {
  const p = (text: string, pr = '') => `<w:p w:rsidR="1"><w:pPr>${pr}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const cell = (t: string) => `<w:tc><w:tcPr/>${p(t)}</w:tc>`;
  const xml = `<w:document><w:body>${p('Scope of Work', '<w:pStyle w:val="Heading1"/>')}${p('Install (48) drops &amp; test', '<w:numPr><w:ilvl w:val="0"/></w:numPr>')}<w:p/>`
    + `<w:tbl><w:tr>${cell('Camera')}${cell('')}${cell('12')}</w:tr></w:tbl>`
    + '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Kept</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:r><w:t> text &#8211; end</w:t></w:r></w:p>'
    + `<mc:AlternateContent><mc:Choice>${p('Box')}</mc:Choice><mc:Fallback>${p('Box')}</mc:Fallback></mc:AlternateContent></w:body></w:document>`;
  const text = '# Scope of Work\n- Install (48) drops & test\nCamera\t\t12\nKept text – end\nBox';
  const docx = zip([{ name: '[Content_Types].xml', data: '<x/>' }, { name: 'word/document.xml', data: xml }]);
  test('headings, lists, table rows; tracked deletions and text box copies left out', () => { expect(docxText(xml)).toBe(text); });
  test('a .docx reads as a document, not as a list of zip files; also inside a package', async () => {
    expect(await readAttachmentContent('sow.docx', docx, { includeText: true, ...LIMIT })).toEqual({ text: { text } });
    expect(await readAttachmentContent('p.zip', zip([{ name: 'SOW.docx', data: docx }, { name: 'a.txt', data: 'x' }]), { includeText: true, ...LIMIT })).toMatchObject({ file: 'SOW.docx', text: { text } });
    expect(await extractText('sow.docx', docx, { maxChars: 10 })).toEqual({ text: '# Scope of', truncated: true });
  });
  test('an old .doc says what to do', async () => { await expect(extractText('sow.doc', Buffer.from([0xd0, 0xcf, 0]))).rejects.toThrow('as .docx first'); });
});
