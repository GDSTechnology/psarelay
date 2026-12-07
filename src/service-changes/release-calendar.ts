// Kaseya's unified release calendar (help.one.kaseya.com): one public page that lists the release notes of every
// Kaseya product — IT Glue, Autotask, Datto RMM, Quote Manager, ConnectBooster, myITprocess, KaseyaOne / Store, … —
// each as `<li class="urc-release" id="urc-YYYY-MM-DD-<product>" data-product="<slug>"><a href="<notes>">
// <span class="urc-name">Name</span>…`. The id is unique per entry, so it is how a new entry is told from one seen
// before. Read-only, unauthenticated, ~2 MB; read a few times a day.
//
// Release notes are only part of the picture: a change announced in an in-app banner or by email (e.g. a retention
// policy change) may never appear here — those are logged by hand on the Service changes page.

export const DEFAULT_RELEASE_CALENDAR_URL = 'https://help.one.kaseya.com/help/Content/Release-notes/unified-release-calendar.htm';
export const releaseCalendarUrl = (env: NodeJS.ProcessEnv = process.env): string => env.CHANGES_RELEASE_CALENDAR_URL || DEFAULT_RELEASE_CALENDAR_URL;

/** One entry on the calendar. */
export interface ReleaseEntry {
  /** The calendar's own id (e.g. "urc-2026-11-05-itglue"). */
  id: string;
  /** The calendar's product slug (e.g. "itglue", "kqm", "autotask"). */
  product: string;
  /** Its display name (e.g. "IT Glue", "Quote Manager"). */
  productName: string;
  /** The release's title, e.g. "IT Glue v1.118.131". */
  name: string;
  url: string | null;
  /** YYYY-MM-DD, from the id. */
  date: string | null;
}

/** The products the console offers to watch first (the calendar slugs of the ones most MSPs pay for). */
export const DEFAULT_WATCHED_PRODUCTS = ['itglue', 'autotask', 'rmm', 'kqm', 'connectbooster', 'myitprocess', 'k1andstore'];

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeHtml(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[\u00a0\s]+/g, ' ')
    .trim();
}

/**
 * Parse the calendar page. Attributes are matched loosely (any order, single or double quotes) so a cosmetic change
 * to the markup doesn't silently empty the list; the caller treats an empty result as an error, never as "nothing new".
 */
export function parseReleaseCalendar(html: string, base = DEFAULT_RELEASE_CALENDAR_URL): ReleaseEntry[] {
  const out: ReleaseEntry[] = [];
  const seen = new Set<string>();
  const li = /<li\b([^>]*\bclass\s*=\s*["'][^"']*\burc-release\b[^"']*["'][^>]*)>([\s\S]*?)<\/li>/gi;
  const attr = (attrs: string, name: string): string | null => {
    const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(attrs);
    return m ? decodeHtml(m[2] ?? m[3] ?? '') : null;
  };
  for (let m = li.exec(html); m; m = li.exec(html)) {
    const attrs = m[1]!, body = m[2]!;
    const id = attr(attrs, 'id');
    const product = attr(attrs, 'data-product');
    if (!id || !product || seen.has(id)) continue;
    seen.add(id);
    const a = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(body);
    const href = a ? attr(a[1]!, 'href') : null;
    const nameM = /<span\b[^>]*\burc-name\b[^>]*>([\s\S]*?)<\/span>/i.exec(body);
    const productName = nameM ? decodeHtml(nameM[1]!.replace(/<[^>]+>/g, '')) : product;
    // The visible title: the link text without the screen-reader suffix (", November 5, 2026 (opens in a new tab)").
    const text = a ? decodeHtml(a[2]!.replace(/<span\b[^>]*\burc-sr\b[^>]*>[\s\S]*?<\/span>/gi, '').replace(/<[^>]+>/g, ' ')) : '';
    const sr = a ? /<span\b[^>]*\burc-sr\b[^>]*>([\s\S]*?)<\/span>/i.exec(a[2]!) : null;
    const srText = sr ? decodeHtml(sr[1]!).replace(/\s*\(opens in a new tab\)\s*$/i, '').replace(/,\s*[A-Z][a-z]+ \d{1,2}, \d{4}\s*$/, '').replace(/\s*release notes\s*$/i, '').trim() : '';
    const date = /(\d{4}-\d{2}-\d{2})/.exec(id)?.[1] ?? null;
    let url: string | null = null;
    if (href && !href.startsWith('#') && !/^javascript:/i.test(href)) {
      try { const u = new URL(href, base); if (u.protocol === 'https:' || u.protocol === 'http:') url = u.href; } catch { url = null; }
    }
    out.push({ id, product, productName, name: [text, srText].filter(Boolean).join(' ').trim() || productName, url, date });
  }
  return out;
}

/** The products on the calendar (slug → name), by how many entries each has. */
export function productsOf(entries: ReleaseEntry[]): Array<{ slug: string; name: string; entries: number }> {
  const m = new Map<string, { slug: string; name: string; entries: number }>();
  for (const e of entries) {
    const x = m.get(e.product) ?? { slug: e.product, name: e.productName, entries: 0 };
    x.entries++;
    m.set(e.product, x);
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
}

type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** Fetch and parse the calendar. Throws when the page can't be read or lists nothing (the markup changed). */
export async function fetchReleaseCalendar(url = releaseCalendarUrl(), f: Fetch = fetch as unknown as Fetch): Promise<ReleaseEntry[]> {
  const r = await f(url, { headers: { accept: 'text/html', 'user-agent': 'PSArelay release-notes monitor' }, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered HTTP ${r.status}`);
  const html = await r.text();
  const list = parseReleaseCalendar(html, url);
  if (!list.length) throw new Error('the release calendar listed no entries — its page layout may have changed');
  return list;
}
