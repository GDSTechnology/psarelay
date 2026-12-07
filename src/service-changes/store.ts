// Service changes (console → Service changes): Kaseya's changes to the products we pay for — price, terms, limits,
// retention, features, products retired — logged, followed up and reminded before they take effect. Migration 0031.
//
// Two ways in:
//  - logged by hand from wherever the notice showed up (an in-app banner, an email, a Teams message), with a
//    screenshot;
//  - Kaseya's unified release calendar (release-calendar.ts): new release notes for the ticked products land in
//    "Possible changes" for an admin to log or dismiss. Entries already listed when a product is first watched are
//    stored as a baseline, without an alert.
// Each change records what we did: acknowledged, objected, or submitted to the vendor (with their case number) — and
// the vendor's answer. Reminders go out 7 days and 1 day before the effective date, and on it, while still open.

import type { Queryable } from '../admin/store.js';
import { notify } from '../services/notifier.js';
import { fetchReleaseCalendar, releaseCalendarUrl, type ReleaseEntry } from './release-calendar.js';

export const CHANGES_SETTING_KEY = 'changes.config';

export interface ChangeSettings {
  /** Calendar product slugs to watch for new release notes (none = the calendar isn't read). */
  products: string[];
  /** Their display names, kept for the console when the calendar can't be read. */
  productNames: Record<string, string>;
  /** Products whose already-listed entries were stored as the baseline. */
  baselined: string[];
}
export const DEFAULT_CHANGE_SETTINGS: ChangeSettings = { products: [], productNames: {}, baselined: [] };

export const CHANGE_SOURCES = ['in_app', 'email', 'release_notes', 'teams', 'other'] as const;
export const CHANGE_STATUSES = ['open', 'acknowledged', 'objected', 'submitted'] as const;
export const CHANGE_OUTCOMES = ['kept', 'reversed', 'credited'] as const;
export type ChangeSource = (typeof CHANGE_SOURCES)[number];
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];
export type ChangeOutcome = (typeof CHANGE_OUTCOMES)[number];

export interface ChangeFile { id: number; name: string; mime: string; size: number; addedBy: string; addedAt: string }
export interface ServiceChange {
  id: number; product: string; title: string; noticeDate: string; effectiveDate: string | null; summary: string; impact: string;
  source: ChangeSource; link: string | null; status: ChangeStatus; caseRef: string | null; submittedOn: string | null; actionNote: string | null;
  outcome: ChangeOutcome | null; creditAmount: number | null; actedBy: string | null; actedAt: string | null; remindersSent: string[];
  createdBy: string; createdAt: string; updatedBy: string | null; updatedAt: string; files: ChangeFile[];
}
export interface ReleaseRow {
  id: string; product: string; productName: string; name: string; url: string | null; releaseDate: string | null;
  state: 'baseline' | 'new' | 'dismissed' | 'logged'; changeId: number | null; firstSeenAt: string; decidedBy: string | null; decidedAt: string | null;
}

export class ChangeInputError extends Error {}

type Row = Record<string, any>;
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
/** A Postgres `date` (a Date at local midnight from node-postgres, or a string) as YYYY-MM-DD. */
export function dateOnly(v: unknown): string | null {
  if (v == null || v === '') return null;
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  return String(v).slice(0, 10);
}
const toFile = (r: Row): ChangeFile => ({ id: Number(r.id), name: r.name, mime: r.mime, size: Number(r.size), addedBy: r.added_by, addedAt: iso(r.added_at)! });
const toChange = (r: Row, files: ChangeFile[] = []): ServiceChange => ({
  id: Number(r.id), product: r.product, title: r.title, noticeDate: dateOnly(r.notice_date)!, effectiveDate: dateOnly(r.effective_date), summary: r.summary ?? '',
  impact: r.impact ?? '', source: r.source, link: r.link ?? null, status: r.status, caseRef: r.case_ref ?? null, submittedOn: dateOnly(r.submitted_on),
  actionNote: r.action_note ?? null, outcome: r.outcome ?? null, creditAmount: r.credit_amount == null ? null : Number(r.credit_amount), actedBy: r.acted_by ?? null,
  actedAt: iso(r.acted_at), remindersSent: r.reminders_sent ?? [], createdBy: r.created_by, createdAt: iso(r.created_at)!, updatedBy: r.updated_by ?? null,
  updatedAt: iso(r.updated_at)!, files,
});
const toRelease = (r: Row): ReleaseRow => ({
  id: r.id, product: r.product, productName: r.product_name, name: r.name, url: r.url ?? null, releaseDate: dateOnly(r.release_date), state: r.state,
  changeId: r.change_id == null ? null : Number(r.change_id), firstSeenAt: iso(r.first_seen_at)!, decidedBy: r.decided_by ?? null, decidedAt: iso(r.decided_at),
});

const todayUtc = (now = Date.now()): string => new Date(now).toISOString().slice(0, 10);
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

function day(v: unknown, what: string): string | null {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
  if (!d || d.toISOString().slice(0, 10) !== s) throw new ChangeInputError(`${what} must be YYYY-MM-DD.`);
  return s;
}
const text = (v: unknown, max: number): string => (v == null ? '' : String(v).trim().slice(0, max));

/** The notice's details, checked. `prev` fills fields left out (an edit). */
export function changeFromInput(b: Record<string, unknown>, prev: ServiceChange | null, now = Date.now()): {
  product: string; title: string; noticeDate: string; effectiveDate: string | null; summary: string; impact: string; source: ChangeSource; link: string | null;
} {
  const pick = (k: string, fallback: unknown) => (k in b && b[k] !== undefined ? b[k] : fallback);
  const product = text(pick('product', prev?.product), 80);
  if (!product) throw new ChangeInputError('Name the product (e.g. IT Glue).');
  const title = text(pick('title', prev?.title), 200);
  if (!title) throw new ChangeInputError('Give the change a title (e.g. Retention policy update).');
  const tomorrow = addDays(todayUtc(now), 1);
  const noticeDate = day(pick('noticeDate', prev?.noticeDate), 'Notice date') ?? todayUtc(now);
  if (noticeDate > tomorrow) throw new ChangeInputError('The notice date can\'t be in the future.');
  const effectiveDate = day(pick('effectiveDate', prev?.effectiveDate), 'Effective date');
  if (effectiveDate && effectiveDate < noticeDate) throw new ChangeInputError('The effective date can\'t be before the notice date.');
  const source = String(pick('source', prev?.source ?? 'other')) as ChangeSource;
  if (!(CHANGE_SOURCES as readonly string[]).includes(source)) throw new ChangeInputError(`Source: one of ${CHANGE_SOURCES.join(', ')}.`);
  const rawLink = text(pick('link', prev?.link), 1000);
  let link: string | null = null;
  if (rawLink) {
    let u: URL;
    try { u = new URL(rawLink); } catch { throw new ChangeInputError('Link: not a web address.'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new ChangeInputError('Link: use an http(s) address.');
    link = u.href;
  }
  return { product, title, noticeDate, effectiveDate, summary: text(pick('summary', prev?.summary), 8000), impact: text(pick('impact', prev?.impact), 8000), source, link };
}

/** What we did about it, checked: submitted needs the vendor's case number; an outcome needs an objection or a submission. */
export function actionFromInput(b: Record<string, unknown>, now = Date.now()): {
  status: ChangeStatus; caseRef: string | null; submittedOn: string | null; note: string | null; outcome: ChangeOutcome | null; creditAmount: number | null;
} {
  const status = String(b.status ?? '') as ChangeStatus;
  if (!(CHANGE_STATUSES as readonly string[]).includes(status)) throw new ChangeInputError(`Status: one of ${CHANGE_STATUSES.join(', ')}.`);
  const caseRef = text(b.caseRef, 120) || null;
  if (status === 'submitted' && !caseRef) throw new ChangeInputError('Enter the case number the vendor gave it.');
  let submittedOn: string | null = null;
  if (status === 'submitted' || status === 'objected') {
    submittedOn = day(b.submittedOn, 'Date') ?? todayUtc(now);
    if (submittedOn > addDays(todayUtc(now), 1)) throw new ChangeInputError('The date can\'t be in the future.');
  }
  const outcome = b.outcome == null || b.outcome === '' ? null : String(b.outcome) as ChangeOutcome;
  if (outcome && !(CHANGE_OUTCOMES as readonly string[]).includes(outcome)) throw new ChangeInputError(`Outcome: one of ${CHANGE_OUTCOMES.join(', ')}.`);
  if (outcome && status !== 'submitted' && status !== 'objected') throw new ChangeInputError('An outcome goes with an objection or a submission.');
  let creditAmount: number | null = null;
  if (b.creditAmount != null && b.creditAmount !== '') {
    creditAmount = Number(String(b.creditAmount).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(creditAmount) || creditAmount < 0 || creditAmount >= 1e10) throw new ChangeInputError('Credit amount must be a number, e.g. 125.50.');
    creditAmount = Math.round(creditAmount * 100) / 100;
  }
  if (creditAmount != null && outcome !== 'credited') throw new ChangeInputError('A credit amount goes with the outcome "credited".');
  return { status, caseRef: status === 'open' || status === 'acknowledged' ? null : caseRef, submittedOn, note: text(b.note, 2000) || null, outcome, creditAmount };
}

/** Screenshots and PDFs of a notice. */
export const FILE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_FILES_PER_CHANGE = 10;

/** Check a file's declared type against its first bytes, so a renamed file can't be served as an image. */
export function sniffFile(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('latin1'))) return 'image/gif';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return null;
}

/** Which reminders are due for a change (keys not yet sent), the most urgent first. */
export function dueReminders(effectiveDate: string | null, sent: string[], today: string): Array<'7d' | '1d' | 'due'> {
  if (!effectiveDate) return [];
  const left = daysBetween(today, effectiveDate);
  const reached: Array<'7d' | '1d' | 'due'> = [];
  if (left <= 0) reached.push('due');
  if (left <= 1) reached.push('1d');
  if (left <= 7) reached.push('7d');
  return reached.filter((k) => !sent.includes(k));
}

export class ChangeStore {
  constructor(private readonly db: Queryable, private readonly tenant: string) {}

  async load(): Promise<ChangeSettings> {
    const r = await this.db.query<{ value: any }>('SELECT value FROM admin_setting WHERE key = $1', [CHANGES_SETTING_KEY]);
    const v = r.rows[0]?.value ?? {};
    return { ...DEFAULT_CHANGE_SETTINGS, ...v, products: v.products ?? [], productNames: v.productNames ?? {}, baselined: v.baselined ?? [] };
  }
  async saveSettings(s: ChangeSettings, by: string): Promise<void> {
    await this.db.query(
      `INSERT INTO admin_setting (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [CHANGES_SETTING_KEY, JSON.stringify(s), by],
    );
  }

  // ── changes ──
  private async filesOf(ids: number[]): Promise<Map<number, ChangeFile[]>> {
    const out = new Map<number, ChangeFile[]>();
    if (!ids.length) return out;
    const r = await this.db.query('SELECT id, change_id, name, mime, size, added_by, added_at FROM service_change_file WHERE change_id = ANY($1::bigint[]) ORDER BY id', [ids]);
    for (const f of r.rows) out.set(Number(f.change_id), [...(out.get(Number(f.change_id)) ?? []), toFile(f)]);
    return out;
  }
  /** Every change, the ones still open first (soonest effective date first), then the rest, newest first. */
  async list(limit = 500): Promise<ServiceChange[]> {
    const r = await this.db.query(
      `SELECT * FROM service_change WHERE tenant = $1
       ORDER BY (status = 'open') DESC, CASE WHEN status = 'open' THEN effective_date END ASC NULLS LAST, notice_date DESC, id DESC LIMIT $2`,
      [this.tenant, limit],
    );
    const files = await this.filesOf(r.rows.map((x) => Number(x.id)));
    return r.rows.map((x) => toChange(x, files.get(Number(x.id)) ?? []));
  }
  async get(id: number): Promise<ServiceChange | null> {
    const r = await this.db.query('SELECT * FROM service_change WHERE tenant = $1 AND id = $2', [this.tenant, id]);
    if (!r.rows[0]) return null;
    return toChange(r.rows[0], (await this.filesOf([id])).get(id) ?? []);
  }
  private async must(id: number): Promise<ServiceChange> {
    const c = await this.get(id);
    if (!c) throw new ChangeInputError('No such change.');
    return c;
  }

  /** Log a change. Reminders whose day has already passed are counted as sent (the "logged" alert says it's in effect). */
  async create(b: Record<string, unknown>, by: string, now = Date.now()): Promise<ServiceChange> {
    const x = changeFromInput(b, null, now);
    const r = await this.db.query(
      `INSERT INTO service_change (tenant, product, title, notice_date, effective_date, summary, impact, source, link, reminders_sent, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [this.tenant, x.product, x.title, x.noticeDate, x.effectiveDate, x.summary, x.impact, x.source, x.link, dueReminders(x.effectiveDate, [], todayUtc(now)), by],
    );
    return toChange(r.rows[0]);
  }

  /** Change the notice's details. A new effective date re-arms the reminders still ahead of it. */
  async update(id: number, b: Record<string, unknown>, by: string, now = Date.now()): Promise<ServiceChange> {
    const c = await this.must(id);
    const x = changeFromInput(b, c, now);
    const reminders = x.effectiveDate === c.effectiveDate ? c.remindersSent : dueReminders(x.effectiveDate, [], todayUtc(now));
    await this.db.query(
      `UPDATE service_change SET product = $3, title = $4, notice_date = $5, effective_date = $6, summary = $7, impact = $8, source = $9, link = $10,
         reminders_sent = $11, updated_by = $12, updated_at = now() WHERE tenant = $1 AND id = $2`,
      [this.tenant, id, x.product, x.title, x.noticeDate, x.effectiveDate, x.summary, x.impact, x.source, x.link, reminders, by],
    );
    return this.must(id);
  }

  /** Record what we did: acknowledged, objected, submitted (case number) — or back to open — and the vendor's answer. */
  async act(id: number, b: Record<string, unknown>, by: string, now = Date.now()): Promise<ServiceChange> {
    await this.must(id);
    const a = actionFromInput(b, now);
    await this.db.query(
      `UPDATE service_change SET status = $3, case_ref = $4, submitted_on = $5, action_note = $6, outcome = $7, credit_amount = $8,
         acted_by = CASE WHEN $3 = 'open' THEN NULL ELSE $9 END, acted_at = CASE WHEN $3 = 'open' THEN NULL ELSE now() END,
         updated_by = $9, updated_at = now() WHERE tenant = $1 AND id = $2`,
      [this.tenant, id, a.status, a.caseRef, a.submittedOn, a.note, a.outcome, a.creditAmount, by],
    );
    return this.must(id);
  }

  /** Remove a change logged by mistake (its files go with it; the audit log keeps what it was). */
  async remove(id: number): Promise<ServiceChange> {
    const c = await this.must(id);
    await this.db.query(`UPDATE kaseya_release SET state = 'new', change_id = NULL WHERE tenant = $1 AND change_id = $2`, [this.tenant, id]);
    await this.db.query('DELETE FROM service_change WHERE tenant = $1 AND id = $2', [this.tenant, id]);
    return c;
  }

  // ── files (screenshots / PDFs of the notice) ──
  async addFile(id: number, b: { name?: unknown; data?: unknown }, by: string): Promise<ChangeFile> {
    const c = await this.must(id);
    if (c.files.length >= MAX_FILES_PER_CHANGE) throw new ChangeInputError(`At most ${MAX_FILES_PER_CHANGE} files per change.`);
    const raw = String(b.data ?? '').replace(/^data:[^;,]*;base64,/, '');
    if (!raw || !/^[A-Za-z0-9+/=\s]+$/.test(raw)) throw new ChangeInputError('Send the file as base64.');
    const bytes = Buffer.from(raw, 'base64');
    if (!bytes.length) throw new ChangeInputError('The file is empty.');
    if (bytes.length > MAX_FILE_BYTES) throw new ChangeInputError(`The file is over ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
    const mime = sniffFile(bytes);
    if (!mime) throw new ChangeInputError('Only screenshots (PNG, JPEG, GIF, WebP) and PDFs.');
    const base = text(b.name, 120).replace(/[^\w .()-]+/g, '_').replace(/\.[A-Za-z0-9]{1,5}$/, '') || 'notice';
    const name = `${base}.${FILE_TYPES[mime]}`;
    const r = await this.db.query(
      `INSERT INTO service_change_file (change_id, name, mime, size, bytes, added_by) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, change_id, name, mime, size, added_by, added_at`,
      [id, name, mime, bytes.length, bytes, by],
    );
    return toFile(r.rows[0]);
  }
  async file(id: number, fileId: number): Promise<(ChangeFile & { bytes: Buffer }) | null> {
    const r = await this.db.query(
      `SELECT f.* FROM service_change_file f JOIN service_change c ON c.id = f.change_id WHERE c.tenant = $1 AND c.id = $2 AND f.id = $3`,
      [this.tenant, id, fileId],
    );
    return r.rows[0] ? { ...toFile(r.rows[0]), bytes: Buffer.from(r.rows[0].bytes as Uint8Array) } : null;
  }
  async removeFile(id: number, fileId: number): Promise<void> {
    await this.must(id);
    const r = await this.db.query('DELETE FROM service_change_file WHERE change_id = $1 AND id = $2', [id, fileId]);
    if (!r.rowCount) throw new ChangeInputError('No such file.');
  }

  // ── release notes ──
  async releases(states: Array<ReleaseRow['state']> = ['new'], limit = 300): Promise<ReleaseRow[]> {
    const r = await this.db.query(
      'SELECT * FROM kaseya_release WHERE tenant = $1 AND state = ANY($2::text[]) ORDER BY release_date DESC NULLS LAST, id DESC LIMIT $3',
      [this.tenant, states, limit],
    );
    return r.rows.map(toRelease);
  }

  /**
   * Store the calendar's entries for the ticked products. A product read for the first time is stored as the baseline
   * (no alert); after that, an entry not seen before is 'new'. Returns the new ones.
   */
  async storeReleases(entries: ReleaseEntry[], by = 'system'): Promise<ReleaseRow[]> {
    const s = await this.load();
    const watched = new Set(s.products);
    const baselined = new Set(s.baselined);
    const fresh: ReleaseRow[] = [];
    const nowBaselined: string[] = [];
    for (const e of entries) {
      if (!watched.has(e.product)) continue;
      const state = baselined.has(e.product) ? 'new' : 'baseline';
      const r = await this.db.query(
        `INSERT INTO kaseya_release (tenant, id, product, product_name, name, url, release_date, state) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (tenant, id) DO NOTHING RETURNING *`,
        [this.tenant, e.id, e.product, e.productName, e.name, e.url, e.date, state],
      );
      if (r.rows[0] && state === 'new') fresh.push(toRelease(r.rows[0]));
    }
    for (const p of watched) if (!baselined.has(p) && entries.some((e) => e.product === p)) nowBaselined.push(p);
    const names = { ...s.productNames };
    for (const e of entries) if (watched.has(e.product)) names[e.product] = e.productName;
    if (nowBaselined.length || JSON.stringify(names) !== JSON.stringify(s.productNames)) {
      await this.saveSettings({ ...s, productNames: names, baselined: [...baselined, ...nowBaselined] }, by);
    }
    return fresh;
  }

  async dismissRelease(id: string, by: string): Promise<void> {
    const r = await this.db.query(`UPDATE kaseya_release SET state = 'dismissed', decided_by = $3, decided_at = now() WHERE tenant = $1 AND id = $2 AND state = 'new'`, [this.tenant, id, by]);
    if (!r.rowCount) throw new ChangeInputError('That release note is not waiting for review.');
  }
  async dismissAllReleases(by: string): Promise<number> {
    const r = await this.db.query(`UPDATE kaseya_release SET state = 'dismissed', decided_by = $2, decided_at = now() WHERE tenant = $1 AND state = 'new'`, [this.tenant, by]);
    return r.rowCount ?? 0;
  }
  /** Turn a release note into a logged change (title, product, date and link filled in), to complete on the page. */
  async logRelease(id: string, b: Record<string, unknown>, by: string, now = Date.now()): Promise<ServiceChange> {
    const r = await this.db.query(`SELECT * FROM kaseya_release WHERE tenant = $1 AND id = $2`, [this.tenant, id]);
    const rel = r.rows[0] ? toRelease(r.rows[0]) : null;
    if (!rel) throw new ChangeInputError('No such release note.');
    if (rel.state === 'logged' && rel.changeId != null) throw new ChangeInputError('That release note is already logged.');
    const c = await this.create({
      product: rel.productName, title: rel.name, noticeDate: rel.releaseDate && rel.releaseDate <= todayUtc(now) ? rel.releaseDate : todayUtc(now),
      source: 'release_notes', link: rel.url, ...b,
    }, by, now);
    await this.db.query(`UPDATE kaseya_release SET state = 'logged', change_id = $3, decided_by = $4, decided_at = now() WHERE tenant = $1 AND id = $2`, [this.tenant, id, c.id, by]);
    return c;
  }

  /** Mark reminders sent. */
  async markReminded(id: number, keys: string[]): Promise<void> {
    await this.db.query(
      `UPDATE service_change SET reminders_sent = ARRAY(SELECT DISTINCT unnest(reminders_sent || $3::text[])) WHERE tenant = $1 AND id = $2`,
      [this.tenant, id, keys],
    );
  }
}

// ── notifications ──

const SOURCE_WORDS: Record<ChangeSource, string> = { in_app: 'in-app notice', email: 'email', release_notes: 'release notes', teams: 'Teams', other: 'other' };
const changeFields = (c: ServiceChange): Record<string, string> => ({
  product: c.product, notice: c.noticeDate, effective: c.effectiveDate ?? 'not given', source: SOURCE_WORDS[c.source] ?? c.source, status: c.status,
  ...(c.link ? { link: c.link } : {}),
});
const changeData = (c: ServiceChange) => ({
  id: c.id, product: c.product, title: c.title, noticeDate: c.noticeDate, effectiveDate: c.effectiveDate, source: c.source, status: c.status, link: c.link,
});

export function notifyChangeLogged(c: ServiceChange, by: string, now = Date.now()): void {
  const left = c.effectiveDate ? daysBetween(todayUtc(now), c.effectiveDate) : null;
  notify({
    type: 'service_change.logged', severity: 'info', title: `Service change logged — ${c.product}: ${c.title}`.slice(0, 240),
    detail: `${by} logged it on the console's Service changes page. ${left == null ? 'No effective date given.' : left > 0 ? `It takes effect in ${left} day${left === 1 ? '' : 's'} (${c.effectiveDate}).` : `It took effect on ${c.effectiveDate}.`}${c.impact ? ` Our impact: ${c.impact.slice(0, 300)}` : ''}`,
    fields: changeFields(c), dedupeKey: `service_change.logged:${c.id}`, data: changeData(c),
  });
}

/** Reminders for open changes: 7 days and 1 day before the effective date, and on it. Returns how many went out. */
export async function reminderTick(store: ChangeStore, now = Date.now()): Promise<number> {
  const today = todayUtc(now);
  let sent = 0;
  for (const c of await store.list()) {
    if (c.status !== 'open') continue;
    const due = dueReminders(c.effectiveDate, c.remindersSent, today);
    if (!due.length) continue;
    const key = due[0]!;
    const left = daysBetween(today, c.effectiveDate!);
    notify({
      type: 'service_change.due', severity: key === '7d' ? 'info' : 'warning',
      title: `${left > 0 ? `Takes effect in ${left} day${left === 1 ? '' : 's'}` : left === 0 ? 'Takes effect today' : 'In effect'} — ${c.product}: ${c.title}`.slice(0, 240),
      detail: `Still open on the console's Service changes page: acknowledge it, object, or submit it to the vendor (with their case number).`,
      fields: changeFields(c), dedupeKey: `service_change.due:${c.id}:${key}`, data: { ...changeData(c), reminder: key, daysLeft: left },
    });
    await store.markReminded(c.id, due); // the less urgent ones too, so a late log doesn't get three at once
    sent++;
  }
  return sent;
}

export function notifyNewReleases(rows: ReleaseRow[]): void {
  if (!rows.length) return;
  const products = [...new Set(rows.map((r) => r.productName))];
  notify({
    type: 'service_change.release_notes', severity: 'info',
    title: `${rows.length} new Kaseya release note${rows.length === 1 ? '' : 's'} — ${products.join(', ')}`.slice(0, 240),
    detail: 'Review them under "Possible changes" on the console\'s Service changes page: log one as a change (price, terms, limits, retention, features) or dismiss it.',
    fields: Object.fromEntries(rows.slice(0, 10).map((r) => [r.name.slice(0, 60), `${r.releaseDate ?? ''}${r.url ? ` ${r.url}` : ''}`.trim()])),
    dedupeKey: `service_change.release_notes:${rows.map((r) => r.id).sort().join(',').slice(0, 200)}`,
    data: { releases: rows.map((r) => ({ id: r.id, product: r.product, productName: r.productName, name: r.name, url: r.url, date: r.releaseDate })) },
  });
}

/** Read the calendar and store what's new for the ticked products. */
export async function pollReleases(store: ChangeStore, url = releaseCalendarUrl(), fetchList = fetchReleaseCalendar): Promise<ReleaseRow[]> {
  const s = await store.load();
  if (!s.products.length) return [];
  const fresh = await store.storeReleases(await fetchList(url));
  notifyNewReleases(fresh);
  return fresh;
}

/** How often the release calendar is read (a ~2 MB page). */
export const RELEASE_POLL_MS = 6 * 3_600_000;

/** Start the reminders (every 10 min) and the release-calendar watch (every 6 h). Returns a stop function. */
export function startChangesRuntime(o: { tenant: string; getPool: () => Queryable | null; logger: { warn(m: string): void; info(m: string): void } }): () => void {
  const tenant = o.tenant.toLowerCase();
  let lastPoll = 0;
  let lastError = '';
  let busy = false;
  const tick = async () => {
    if (busy) return;
    const db = o.getPool();
    if (!db) return;
    busy = true;
    try {
      const store = new ChangeStore(db, tenant);
      await reminderTick(store);
      if (Date.now() - lastPoll >= RELEASE_POLL_MS) {
        lastPoll = Date.now();
        try { await pollReleases(store); lastError = ''; } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (msg !== lastError && !/kaseya_release/.test(msg)) o.logger.warn(`Service changes: release calendar: ${msg}`);
          lastError = msg;
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/service_change|kaseya_release/.test(msg)) o.logger.warn(`Service changes: ${msg}`);
    } finally { busy = false; }
  };
  const first = setTimeout(() => { void tick(); }, 60_000);
  first.unref?.();
  const t = setInterval(() => { void tick(); }, 10 * 60_000);
  t.unref?.();
  return () => { clearTimeout(first); clearInterval(t); };
}
