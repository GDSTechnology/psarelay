// Help inside the console: the guides of docs.psarelay.app, read from the same Markdown files and the same sidebar, so
// the two never say different things. The Markdown is parsed here into plain data; the page builds its elements from
// that as text, so nothing in a guide can ever run as HTML.

import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';

export type Inline = string | { b: Inline[] } | { i: Inline[] } | { c: string } | { a: Inline[]; href: string };
export type Block =
  | { t: 'h'; level: number; id: string; x: Inline[] }
  | { t: 'p'; x: Inline[] }
  | { t: 'ul' | 'ol'; items: Block[][] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { t: 'code'; text: string }
  | { t: 'note'; kind: string; blocks: Block[] }
  | { t: 'hr' };
export interface HelpPage { slug: string; title: string; description: string; blocks: Block[] }
export interface HelpGroup { label: string; pages: { slug: string; title: string; description: string }[] }
export interface HelpHit { slug: string; title: string; heading: string | null; id: string | null; snippet: string }

/** website/ next to dist/ or src/ (repo and image alike); MCP_HELP_DIR points elsewhere. */
export const helpDir = (env: NodeJS.ProcessEnv = process.env): string => env.MCP_HELP_DIR || resolve(__dirname, '..', '..', 'website');

/** The id of a heading, as the website makes it, so links with #… work in both places. */
export const headingId = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
export const plain = (x: Inline[]): string => x.map((n) => typeof n === 'string' ? n : 'c' in n ? n.c : plain('b' in n ? n.b : 'i' in n ? n.i : n.a)).join('');

const INLINE = /(`+)([\s\S]+?)\1(?!`)|\*\*([\s\S]+?)\*\*|\[((?:`[^`]*`|[^\]])+)\]\(([^)\s]+)\)|(?<![\w*])\*(?!\s)([^*]+?)\*(?![\w*])/;
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let rest = text;
  for (;;) {
    const m = INLINE.exec(rest);
    if (!m) break;
    if (m.index) out.push(unescape(rest.slice(0, m.index)));
    if (m[2] != null) out.push({ c: m[2].replace(/\s+/g, ' ').trim() });
    else if (m[3] != null) out.push({ b: parseInline(m[3]) });
    else if (m[4] != null) out.push({ a: parseInline(m[4]), href: m[5]! });
    else out.push({ i: parseInline(m[6]!) });
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest) out.push(unescape(rest));
  return out;
}
const unescape = (s: string): string => s.replace(/\\([\\`*_{}[\]()#+.!|<>-])/g, '$1');

const cells = (line: string): Inline[][] =>
  line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => parseInline(c.trim().replace(/\\\|/g, '|')));
const LIST = /^( {0,3})([-*]|\d+\.)( +)(.*)$/;
const startsBlock = (l: string): boolean => /^(#{1,6} |```|:::|\||>|---+\s*$)/.test(l) || LIST.test(l);

/** The Markdown the guides use: headings, paragraphs, lists, tables, code, quotes and :::notes. */
export function parseMarkdown(md: string): Block[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: Block[] = [];
  const ids = new Map<string, number>();
  let i = 0;
  while (i < lines.length) {
    const l = lines[i]!;
    if (!l.trim()) { i++; continue; }
    const fence = /^(```+)/.exec(l);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.startsWith(fence[1]!); i++) body.push(lines[i]!);
      i++; out.push({ t: 'code', text: body.join('\n') }); continue;
    }
    const note = /^:::(\w+)/.exec(l);
    if (note) {
      const body: string[] = [];
      for (i++; i < lines.length && lines[i]!.trim() !== ':::'; i++) body.push(lines[i]!);
      i++; out.push({ t: 'note', kind: note[1]!, blocks: parseMarkdown(body.join('\n')) }); continue;
    }
    const head = /^(#{1,6}) (.+?)\s*#*$/.exec(l);
    if (head) {
      const x = parseInline(head[2]!), base = headingId(plain(x)), n = ids.get(base) ?? 0;
      ids.set(base, n + 1);
      out.push({ t: 'h', level: head[1]!.length, id: n ? `${base}-${n}` : base, x }); i++; continue;
    }
    if (/^---+\s*$/.test(l)) { out.push({ t: 'hr' }); i++; continue; }
    if (l.startsWith('>')) {
      const body: string[] = [];
      for (; i < lines.length && lines[i]!.startsWith('>'); i++) body.push(lines[i]!.replace(/^> ?/, ''));
      out.push({ t: 'note', kind: 'quote', blocks: parseMarkdown(body.join('\n')) }); continue;
    }
    if (l.startsWith('|') && /^\|?[\s:|-]+$/.test(lines[i + 1] ?? '')) {
      const rows: Inline[][][] = [];
      const top = cells(l);
      for (i += 2; i < lines.length && lines[i]!.startsWith('|'); i++) rows.push(cells(lines[i]!));
      out.push({ t: 'table', head: top, rows }); continue;
    }
    const li = LIST.exec(l);
    if (li) {
      const ordered = /\d/.test(li[2]!);
      const items: Block[][] = [];
      while (i < lines.length) {
        const m = LIST.exec(lines[i]!);
        if (!m || /\d/.test(m[2]!) !== ordered) break;
        const indent = m[1]!.length + m[2]!.length + 1;
        const body = [m[4]!];
        for (i++; i < lines.length; i++) {
          const n = lines[i]!;
          if (!n.trim()) { if (/^\s/.test(lines[i + 1] ?? '') && (lines[i + 1]!.search(/\S/) >= indent)) { body.push(''); continue; } break; }
          const pad = n.search(/\S/);
          if (pad >= indent) body.push(n.slice(indent));
          else if (startsBlock(n)) break;
          else body.push(n.trim());
        }
        items.push(parseMarkdown(body.join('\n')));
        // A blank line between two items keeps them in one list.
        let j = i; while (j < lines.length && !lines[j]!.trim()) j++;
        if (j > i && LIST.test(lines[j] ?? '')) i = j;
      }
      out.push({ t: ordered ? 'ol' : 'ul', items }); continue;
    }
    const para = [l.trim()];
    for (i++; i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!); i++) para.push(lines[i]!.trim());
    out.push({ t: 'p', x: parseInline(para.join(' ')) });
  }
  return out;
}

export function parsePage(slug: string, source: string): HelpPage {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  const field = (k: string) => new RegExp(`^${k}:\\s*(.+?)\\s*$`, 'm').exec(m?.[1] ?? '')?.[1]?.replace(/^(["'])(.*)\1$/, '$2') ?? '';
  return { slug, title: field('title') || slug, description: field('description'), blocks: parseMarkdown(source.slice(m?.[0].length ?? 0)) };
}

/** The words of a block, for searching. */
function words(b: Block): string {
  switch (b.t) {
    case 'h': case 'p': return plain(b.x);
    case 'ul': case 'ol': return b.items.map((x) => x.map(words).join(' ')).join(' ');
    case 'table': return [b.head, ...b.rows].map((r) => r.map(plain).join(' ')).join(' ');
    case 'code': return b.text;
    case 'note': return b.blocks.map(words).join(' ');
    default: return '';
  }
}

interface Section { slug: string; title: string; heading: string | null; id: string | null; text: string }

/** All guides, loaded once: they only change with a release. */
export class HelpLibrary {
  readonly groups: HelpGroup[] = [];
  private readonly pages = new Map<string, HelpPage>();
  private readonly sections: Section[] = [];

  constructor(dir: string = helpDir()) {
    const menu = join(dir, 'sidebar.json');
    if (!existsSync(menu)) return;
    for (const g of JSON.parse(readFileSync(menu, 'utf8')) as { label: string; items: { label: string; slug: string }[] }[]) {
      const pages: HelpGroup['pages'] = [];
      for (const it of g.items) {
        const file = join(dir, 'src', 'content', 'docs', `${it.slug}.md`);
        if (!existsSync(file)) continue;
        const p = parsePage(it.slug, readFileSync(file, 'utf8'));
        this.pages.set(it.slug, p);
        pages.push({ slug: it.slug, title: it.label, description: p.description });
        let s: Section = { slug: it.slug, title: p.title, heading: null, id: null, text: p.description };
        this.sections.push(s);
        for (const b of p.blocks) {
          if (b.t === 'h') { s = { slug: it.slug, title: p.title, heading: plain(b.x), id: b.id, text: '' }; this.sections.push(s); }
          else s.text += ` ${words(b)}`;
        }
      }
      if (pages.length) this.groups.push({ label: g.label, pages });
    }
  }

  /** Only a page of the menu: the name is looked up, never used as a path. */
  page(slug: string): HelpPage | null { return this.pages.get(slug) ?? null; }

  /** Sections that contain every word, headings and titles first. */
  search(query: string, max = 20): HelpHit[] {
    const terms = [...new Set(query.toLowerCase().slice(0, 100).split(/[^\p{L}\p{N}_]+/u).filter((w) => w.length > 1))];
    if (!terms.length) return [];
    return this.sections.map((s) => {
      const head = (s.heading ?? '').toLowerCase(), title = s.title.toLowerCase(), text = s.text.toLowerCase();
      let score = 0;
      for (const w of terms) {
        const n = (head.includes(w) ? 6 : 0) + (title.includes(w) ? 3 : 0) + Math.min(text.split(w).length - 1, 3);
        if (!n) return { s, score: 0, at: 0 };
        score += n;
      }
      return { s, score, at: Math.max(0, Math.min(...terms.map((w) => text.indexOf(w)).filter((i) => i >= 0), text.length)) };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, max).map(({ s, at }) => {
      const text = s.text.trim(), from = at >= text.length ? 0 : Math.max(0, at - 60);
      return { slug: s.slug, title: s.title, heading: s.heading, id: s.id, snippet: `${from ? '…' : ''}${text.slice(from, from + 180).trim()}${text.length > from + 180 ? '…' : ''}` };
    });
  }
}
