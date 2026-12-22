// Finds tools by what they do ("move a ticket to another customer"), so a client can start with a short tool list and
// load the rest on demand (autotask_find_tools). Plain word matching over names, titles, groups and descriptions:
// no model, no calls.

export interface SearchableTool { name: string; description?: string; annotations?: { title?: string } | undefined }

/** Words people use → the word Autotask's tools use. */
const SYNONYMS: Record<string, string> = {
  client: 'company', customer: 'company', account: 'company', organization: 'company', organisation: 'company', compan: 'company',
  asset: 'configuration', device: 'configuration', computer: 'configuration', ci: 'configuration',
  tech: 'resource', technician: 'resource', staff: 'resource', employee: 'resource',
  person: 'contact', caller: 'contact', hour: 'time', labor: 'labour', timesheet: 'time', comment: 'note',
  calendar: 'appointment', meeting: 'appointment', reminder: 'todo', followup: 'todo', bill: 'billing', part: 'material',
  remove: 'delete', edit: 'update', change: 'update', modify: 'update', add: 'create', new: 'create', make: 'create', find: 'search', lookup: 'search', show: 'get',
};
const STOP = new Set(['a', 'an', 'the', 'to', 'of', 'on', 'in', 'for', 'and', 'or', 'is', 'are', 'my', 'me', 'with', 'by', 'from', 'this', 'that', 'it', 'all', 'i', 'autotask', 'tool', 'how', 'do', 'can', 'what', 'which', 'another']);

const stem = (w: string): string => (w.length > 4 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') ? w.slice(0, -1) : w);
export const words = (s: string): string[] =>
  s.toLowerCase().replace(/to-?dos?\b/g, 'todo').split(/[^a-z0-9]+/).filter(Boolean).filter((w) => !STOP.has(w)).map(stem);

/** The best matches first; ties keep the catalogue's order. A tool matching nothing is left out. */
export function searchTools<T extends SearchableTool>(tools: T[], query: string, limit: number, groupOf: (name: string) => string = () => ''): T[] {
  const exact = query.trim().toLowerCase();
  const terms = [...new Set(words(query))];
  if (!terms.length) return [];
  const docs = tools.map((t) => ({
    t, name: new Set(words(t.name)), title: new Set(words(t.annotations?.title ?? '')), group: new Set(words(groupOf(t.name))), text: new Set(words(t.description ?? '')),
  }));
  const scoreWord = (d: (typeof docs)[number], w: string) => (d.name.has(w) ? 4 : 0) + (d.title.has(w) ? 2 : 0) + (d.group.has(w) ? 1 : 0) + (d.text.has(w) ? 1 : 0);
  const weight = (w: string) => Math.log(1 + docs.length / (1 + docs.filter((d) => scoreWord(d, w) > 0).length));
  const plan = terms.map((w) => { const alt = SYNONYMS[w]; return { w, weight: weight(w), alt, altWeight: alt ? weight(alt) : 0 }; });
  return docs.map((d, i) => {
    let score = 0;
    for (const p of plan) score += Math.max(scoreWord(d, p.w) * p.weight, p.alt ? scoreWord(d, p.alt) * p.altWeight * 0.8 : 0);
    if (d.t.name.toLowerCase() === exact || d.t.name.toLowerCase() === `autotask_${exact}`) score += 1000;
    // Among equals the plainer tool first: every extra word in a name is something nobody asked for.
    return { d, i, score: score > 0 ? score / (1 + 0.05 * d.name.size) : 0 };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, limit).map((x) => x.d.t);
}
