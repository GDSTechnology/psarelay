// Help inside the console: the guides, parsed to data, with every link and every page's help target checked.

import { existsSync, readFileSync, readdirSync } from 'fs';
import { resolve } from 'path';
import { HelpLibrary, parseInline, parseMarkdown, parsePage, type Block, type Inline } from '../src/admin/help';

const web = resolve(__dirname, '..', 'website');
const lib = new HelpLibrary(web);
const pages = lib.groups.flatMap((g) => g.pages).map((p) => lib.page(p.slug)!);
const ids = (slug: string) => lib.page(slug)?.blocks.flatMap((b) => (b.t === 'h' ? [b.id] : [])) ?? [];
const inlines = (b: Block): Inline[] => b.t === 'h' || b.t === 'p' ? b.x : b.t === 'ul' || b.t === 'ol' ? b.items.flat().flatMap(inlines) : b.t === 'table' ? [b.head, ...b.rows].flat(2) : b.t === 'note' ? b.blocks.flatMap(inlines) : [];
const links = (x: Inline[]): string[] => x.flatMap((n) => typeof n === 'string' || 'c' in n ? [] : 'a' in n ? [n.href, ...links(n.a)] : links('b' in n ? n.b : n.i));

describe('parsing', () => {
  test('inline: bold, code, links, italics, nesting; a lone * or an identifier stays text', () => {
    expect(parseInline('a **b `c`** [d](/x/) *e*')).toEqual(['a ', { b: ['b ', { c: 'c' }] }, ' ', { a: ['d'], href: '/x/' }, ' ', { i: ['e'] }]);
    expect(parseInline('2 * 3 * 4 and snake_case_name')).toEqual(['2 * 3 * 4 and snake_case_name']);
    expect(parseInline('`**not bold**`')).toEqual([{ c: '**not bold**' }]);
  });
  test('HTML in a guide stays text', () => {
    expect(parseMarkdown('<img src=x onerror=alert(1)>')).toEqual([{ t: 'p', x: ['<img src=x onerror=alert(1)>'] }]);
  });
  test('lists: wrapped lines, blank lines between items, nested lists and code', () => {
    const b = parseMarkdown('1. one\n   more\n\n2. two\n   - in\n\n   ```bash\n   run\n   ```\n\nafter');
    expect(b).toEqual([{ t: 'ol', items: [[{ t: 'p', x: ['one more'] }], [{ t: 'p', x: ['two'] }, { t: 'ul', items: [[{ t: 'p', x: ['in'] }]] }, { t: 'code', text: 'run' }]] }, { t: 'p', x: ['after'] }]);
  });
  test('tables keep an escaped pipe; repeated headings get their own id; notes', () => {
    expect(parseMarkdown('| A | B |\n|---|---|\n| `x\\|y` | z |')).toEqual([{ t: 'table', head: [['A'], ['B']], rows: [[[{ c: 'x|y' }], ['z']]] }]);
    expect(parseMarkdown('## Same\n\n## Same').map((x) => x.t === 'h' && x.id)).toEqual(['same', 'same-1']);
    expect(parseMarkdown(':::tip\nhi\n:::')).toEqual([{ t: 'note', kind: 'tip', blocks: [{ t: 'p', x: ['hi'] }] }]);
  });
  test('title and description come from the front matter, with Windows line ends too', () => {
    expect(parsePage('a', '---\r\ntitle: T\r\ndescription: "D"\r\n---\r\n\r\nText')).toEqual({ slug: 'a', title: 'T', description: 'D', blocks: [{ t: 'p', x: ['Text'] }] });
  });
});

describe('the guides', () => {
  test('every guide is in the menu, and every menu entry exists', () => {
    const docs = resolve(web, 'src/content/docs');
    const files = readdirSync(docs, { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
    const menu = (JSON.parse(readFileSync(resolve(web, 'sidebar.json'), 'utf8')) as { items: { slug: string }[] }[]).flatMap((g) => g.items.map((i) => i.slug)).sort();
    expect(menu).toEqual(files);
    expect(pages).toHaveLength(files.length);
    for (const p of pages) { expect(p.title).not.toBe(p.slug); expect(p.description).toBeTruthy(); expect(p.blocks.length).toBeGreaterThan(1); }
  });
  test('links between guides lead somewhere, the part after # included', () => {
    const broken = pages.flatMap((p) => links(p.blocks.flatMap(inlines)).filter((l) => !/^https?:/.test(l)).filter((l) => {
      const [path, hash] = l.split('#'); const slug = path ? path.replace(/^\/|\/$/g, '') : p.slug;
      return !lib.page(slug) || (hash ? !ids(slug).includes(hash) : false);
    }).map((l) => `${p.slug} → ${l}`));
    expect(broken).toEqual([]);
  });
  test('no Markdown is left over in the text', () => {
    const left = pages.flatMap((p) => p.blocks.flatMap(inlines).filter((x): x is string => typeof x === 'string' && /\*\*|\]\(|^\s*```|^:::/.test(x)).map((x) => `${p.slug}: ${x.slice(0, 80)}`));
    expect(left).toEqual([]);
  });
  test('every console page has help that exists', () => {
    const js = readFileSync(resolve(__dirname, '..', 'admin-ui/app.js'), 'utf8');
    const routes = [...js.matchAll(/\{ hash: '(#\/[^']*)', label: '[^']+', view: \w+(?:, help: '([^']+)')?/g)].map((m) => [m[1], m[2]] as const);
    expect(routes.length).toBeGreaterThan(20);
    for (const [hash, to] of routes) {
      if (hash === '#/help') continue;
      const [slug, id] = (to ?? `missing for ${hash}`).split('#');
      expect({ hash, page: lib.page(slug!)?.slug }).toEqual({ hash, page: slug });
      if (id) expect(ids(slug!)).toContain(id);
    }
  });
  test('the image contains the guides', () => {
    const d = readFileSync(resolve(__dirname, '..', 'Dockerfile'), 'utf8');
    expect(d).toContain('website/sidebar.json ./website/sidebar.json');
    expect(d).toContain('website/src/content/docs ./website/src/content/docs');
  });
});

describe('search', () => {
  test('finds a section by its heading first, needs every word, ignores case', () => {
    expect(lib.search('No Sign-in')[0]).toMatchObject({ slug: 'guides/troubleshooting' });
    expect(lib.search('proxy time entry').map((x) => x.slug)).toContain('guides/troubleshooting');
    expect(lib.search('zzzznothing ticket')).toEqual([]);
    expect(lib.search(' ')).toEqual([]);
  });
  test('a page is looked up by name, never as a path; a missing folder means no guides', () => {
    expect(lib.page('../../package')).toBeNull();
    expect(existsSync(resolve(web, 'nothing'))).toBe(false);
    expect(new HelpLibrary(resolve(web, 'nothing')).groups).toEqual([]);
  });
});
