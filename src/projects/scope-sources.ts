// Where autotask_extract_project_scope gets its text and quantities when the caller names a source instead of pasting
// it: a PDF or Word document on an opportunity, the lines of an Autotask quote, and / or a contract. Read-only, and no
// prices. Billing details (amounts, rates, setup fee) are never read from a contract.

import type { AutotaskService } from '../services/autotask.service.js';
import { readAttachmentContent } from '../utils/attachment-content.js';
import type { Milestone, QuoteLine } from '../utils/project-scope.js';

/** QuoteItems.quoteItemType (system values). Expense, shipping, discount and setup fee lines are not work. */
const KINDS: Record<number, QuoteLine['kind']> = { 1: 'item', 2: 'item', 3: 'labor', 11: 'service', 12: 'service' };
const MAX_TEXT = 400_000;
const CANCELED = 8, BLOCK_HOURS = 4, RECURRING = 7; // ContractCharges.status, Contracts.contractType (system values)
const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();

type Reader = Pick<AutotaskService, 'getOpportunityAttachment' | 'httpClient'>;
export interface ScopeSources { sowText?: string | undefined; source?: string | undefined; quote?: QuoteLine[] | undefined; milestones?: Milestone[] | undefined; notes: string[] }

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
      const item = clean(q.name || q.description);
      if (kind && item && Number(q.quantity) > 0) quote.push({ kind, item, quantity: Number(q.quantity), optional: q.isOptional === true });
    }
    if (!quote.length) notes.push('The quote has no product, charge, labor or service lines.');
    names.push(`quote ${quoteId}`);
  }

  let milestones: Milestone[] | undefined;
  if (a.contractId != null) {
    const c = await readContract(await s.httpClient(), Number(a.contractId));
    names.push(`contract ${a.contractId}`);
    milestones = c.milestones;
    if (!sowText?.trim()) sowText = c.text;
    else if (c.text) notes.push("The contract's description was not read, because there is a statement of work.");
    // The same sale is on the quote and the contract: counting both would double the hours and the items.
    if (quote) { if (c.lines.length) notes.push("Items and hours come from the quote; the contract's own were not counted."); }
    else if (c.lines.length) quote = c.lines;
    if (!c.text && !c.lines.length && !c.milestones.length) notes.push('The contract has no description, hours, charges, services or milestones to read.');
    if (c.opportunityID != null && !quote?.some((q) => q.source !== 'contract')) notes.push(`The contract was sold on opportunity ${c.opportunityID}: pass opportunityId to read its quote, which usually says more.`);
  }
  return { sowText, source: names.join(' + ') || undefined, quote, milestones, notes };
}

async function readContract(http: Awaited<ReturnType<Reader['httpClient']>>, id: number): Promise<{ text?: string | undefined; lines: QuoteLine[]; milestones: Milestone[]; opportunityID: number | null }> {
  const of = [{ op: 'eq' as const, field: 'contractID', value: id }];
  const [c] = await http.query<Record<string, any>>('Contracts', [{ op: 'eq', field: 'id', value: id }], { includeFields: ['id', 'contractName', 'contractType', 'description', 'estimatedHours', 'opportunityID'], maxRecords: 1 });
  if (!c) throw new Error(`Contract ${id} was not found.`);
  const [charges, stones, services] = await Promise.all([
    // Charges on a block hours contract are the hours bought, not items to install.
    Number(c.contractType) === BLOCK_HOURS ? [] : http.query<Record<string, any>>('ContractCharges', of, { includeFields: ['id', 'name', 'unitQuantity', 'status'], maxRecords: 2000 }),
    http.query<Record<string, any>>('ContractMilestones', of, { includeFields: ['id', 'title', 'dateDue'], maxRecords: 500 }),
    Number(c.contractType) === RECURRING ? http.query<Record<string, any>>('ContractServices', of, { includeFields: ['id', 'serviceID'], maxRecords: 500 }) : [],
  ]);
  const ids = [...new Set(services.map((x) => Number(x.serviceID)))];
  const named = ids.length ? await http.query<Record<string, any>>('Services', [{ op: 'in', field: 'id', value: ids }], { includeFields: ['id', 'name'], maxRecords: 500 }) : [];
  const lines: QuoteLine[] = [];
  if (Number(c.estimatedHours) > 0) lines.push({ kind: 'labor', item: clean(c.contractName) || `Contract ${id}`, quantity: Number(c.estimatedHours), source: 'contract' });
  for (const x of charges) if (Number(x.status) !== CANCELED && clean(x.name) && Number(x.unitQuantity) > 0) lines.push({ kind: 'item', item: clean(x.name), quantity: Number(x.unitQuantity), source: 'contract' });
  for (const x of named) if (clean(x.name)) lines.push({ kind: 'service', item: clean(x.name), quantity: 1, source: 'contract' });
  const due = (m: Record<string, any>) => String(m.dateDue ?? '').slice(0, 10);
  const milestones = stones.filter((m) => clean(m.title)).sort((x, y) => (due(x) || '9999').localeCompare(due(y) || '9999') || Number(x.id) - Number(y.id)).map((m) => ({ text: clean(m.title), ...(due(m) ? { date: due(m) } : {}) }));
  return { text: String(c.description ?? '').trim() || undefined, lines, milestones, opportunityID: c.opportunityID ?? null };
}
