// Where autotask_extract_project_scope gets its text and quantities when the caller names a source instead of pasting
// it: a PDF or Word document on an opportunity, and / or the lines of an Autotask quote. Read-only, and no prices.

import type { AutotaskService } from '../services/autotask.service.js';
import { readAttachmentContent } from '../utils/attachment-content.js';
import type { QuoteLine } from '../utils/project-scope.js';

/** QuoteItems.quoteItemType (system values). Expense, shipping, discount and setup fee lines are not work. */
const KINDS: Record<number, QuoteLine['kind']> = { 1: 'item', 2: 'item', 3: 'labor', 11: 'service', 12: 'service' };
const MAX_TEXT = 400_000;

type Reader = Pick<AutotaskService, 'getOpportunityAttachment' | 'httpClient'>;
export interface ScopeSources { sowText?: string | undefined; source?: string | undefined; quote?: QuoteLine[] | undefined; notes: string[] }

export async function readScopeSources(s: Reader, a: Record<string, any>): Promise<ScopeSources> {
  const notes: string[] = []; const names: string[] = [];
  let sowText: string | undefined = a.sowText;
  const oppId = a.opportunityId != null ? Number(a.opportunityId) : null;

  if (a.attachmentId != null) {
    if (oppId == null) throw new Error('attachmentId needs opportunityId: the document is read from that opportunity.');
    if (sowText?.trim()) throw new Error('Give sowText or attachmentId, not both.');
    const r = await s.getOpportunityAttachment(oppId, Number(a.attachmentId), { includeData: true, maxInlineBase64Bytes: Number.MAX_SAFE_INTEGER });
    if (!r?.data) throw new Error('That attachment was not found on the opportunity, or Autotask returned no file for it.');
    const name = String(r.fullPath || r.title || 'attachment');
    const c = await readAttachmentContent(name, Buffer.from(r.data, 'base64'), { zipEntry: a.zipEntry, includeText: true, maxTextChars: MAX_TEXT, maxInlineBase64Bytes: 0 });
    if (!c.text) throw new Error(`"${name}" is a zip without a single document to read. Pass zipEntry with one of: ${(c.files ?? []).map((f) => f.name).join(', ')}`);
    sowText = c.text.text.replace(/^--- page \d+ ---$/gm, '');
    names.push(c.file ?? name);
    if (c.text.note) notes.push(c.text.note);
    if (c.text.nextPages || c.text.truncated) notes.push(`The document is longer than what was read${c.text.nextPages ? `: pages ${c.text.nextPages} are missing` : ''}.`);
  }

  let quoteId = a.quoteId != null ? Number(a.quoteId) : null;
  if (quoteId == null && oppId != null && a.attachmentId == null) {
    const http = await s.httpClient();
    const quotes = await http.query<Record<string, any>>('Quotes', [{ op: 'eq', field: 'opportunityID', value: oppId }], { includeFields: ['id', 'name', 'primaryQuote'], maxRecords: 200 });
    const primary = quotes.filter((q) => q.primaryQuote === true);
    const pick = quotes.length === 1 ? quotes[0] : primary.length === 1 ? primary[0] : undefined;
    if (!pick) throw new Error(quotes.length ? `The opportunity has ${quotes.length} quotes and no single primary one. Pass quoteId: ${quotes.map((q) => `${q.id} "${q.name ?? ''}"`).join(', ')}` : 'The opportunity has no quote. Pass attachmentId for a document on it, or sowText.');
    quoteId = Number(pick.id);
  }
  let quote: QuoteLine[] | undefined;
  if (quoteId != null) {
    const http = await s.httpClient();
    const rows = await http.query<Record<string, any>>('QuoteItems', [{ op: 'eq', field: 'quoteID', value: quoteId }], { includeFields: ['id', 'name', 'description', 'quantity', 'quoteItemType', 'isOptional', 'sortOrderID'], maxRecords: 5000 });
    if (!rows.length) throw new Error(`Quote ${quoteId} was not found or has no items.`);
    const place = (q: Record<string, any>) => Number(q.sortOrderID) || Number.MAX_SAFE_INTEGER;
    rows.sort((x, y) => place(x) - place(y) || Number(x.id) - Number(y.id));
    quote = [];
    for (const q of rows) {
      const kind = KINDS[Number(q.quoteItemType)];
      const item = String(q.name || q.description || '').replace(/\s+/g, ' ').trim();
      if (kind && item && Number(q.quantity) > 0) quote.push({ kind, item, quantity: Number(q.quantity), optional: q.isOptional === true });
    }
    if (!quote.length) notes.push('The quote has no product, charge, labor or service lines.');
    names.push(`quote ${quoteId}`);
  }
  return { sowText, source: names.join(' + ') || undefined, quote, notes };
}
