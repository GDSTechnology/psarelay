// Kaseya's public status page (status.kaseya.com, an Atlassian Statuspage) — every Kaseya platform in one place:
// Autotask PSA zones, Datto RMM, IT Glue, BCDR, VSA, … Read-only, unauthenticated JSON:
//   /api/v2/components.json          the platforms (component groups) and their components
//   /api/v2/incidents/unresolved.json the incidents open right now (small; polled every few minutes)
//   /api/v2/incidents.json           the 50 most recent incidents, with their resolution time
// Each incident names the components it affected, which is how it is matched to the platforms an admin ticks.

export const DEFAULT_STATUS_PAGE_URL = 'https://status.kaseya.com';
export const statusPageUrl = (env: NodeJS.ProcessEnv = process.env): string => (env.SLA_STATUS_PAGE_URL || DEFAULT_STATUS_PAGE_URL).replace(/\/+$/, '');

export interface StatusComponent { id: string; name: string }
/** A platform = a component group (e.g. "Datto RMM") or a component that stands on its own (e.g. "KaseyaOne"). */
export interface StatusPlatform { id: string; name: string; components: StatusComponent[] }

export interface StatusIncident {
  id: string; name: string; impact: string; status: string; startedAt: string; resolvedAt: string | null; shortlink: string | null;
  components: Array<{ id: string; name: string; groupId: string | null }>;
}

type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

async function getJson(url: string, f: Fetch): Promise<any> {
  const r = await f(url, { headers: { accept: 'application/json', 'user-agent': 'PSArelay status monitor' }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered HTTP ${r.status}`);
  return r.json();
}

/** Turn the components feed into platforms, in the page's order. */
export function platformsFrom(components: any[]): StatusPlatform[] {
  const byId = new Map<string, any>(components.map((c) => [String(c.id), c]));
  const out: StatusPlatform[] = [];
  for (const c of [...components].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) {
    if (c.group) {
      const kids = (c.components ?? []).map((id: string) => byId.get(String(id))).filter(Boolean)
        .map((k: any) => ({ id: String(k.id), name: String(k.name) }));
      out.push({ id: String(c.id), name: String(c.name), components: kids });
    } else if (!c.group_id) {
      out.push({ id: String(c.id), name: String(c.name), components: [{ id: String(c.id), name: String(c.name) }] });
    }
  }
  return out;
}

let platformCache: { url: string; at: number; list: StatusPlatform[] } | null = null;

/** The platforms and their components (cached for an hour). */
export async function fetchPlatforms(base = statusPageUrl(), f: Fetch = fetch as unknown as Fetch, now = Date.now()): Promise<StatusPlatform[]> {
  if (platformCache && platformCache.url === base && now - platformCache.at < 3_600_000) return platformCache.list;
  const j = await getJson(`${base}/api/v2/components.json`, f);
  const list = platformsFrom(j?.components ?? []);
  if (!list.length) throw new Error('the status page listed no components');
  platformCache = { url: base, at: now, list };
  return list;
}
export const _clearPlatformCache = (): void => { platformCache = null; };

const toIncident = (i: any): StatusIncident => ({
  id: String(i.id), name: String(i.name ?? ''), impact: String(i.impact ?? 'none'), status: String(i.status ?? ''),
  startedAt: new Date(i.started_at ?? i.created_at).toISOString(), resolvedAt: i.resolved_at ? new Date(i.resolved_at).toISOString() : null,
  shortlink: typeof i.shortlink === 'string' ? i.shortlink : null,
  components: (i.components ?? []).map((c: any) => ({ id: String(c.id), name: String(c.name), groupId: c.group_id ? String(c.group_id) : null })),
});

export async function fetchIncidents(which: 'recent' | 'unresolved', base = statusPageUrl(), f: Fetch = fetch as unknown as Fetch): Promise<StatusIncident[]> {
  const j = await getJson(`${base}/api/v2/incidents${which === 'unresolved' ? '/unresolved' : ''}.json`, f);
  return (j?.incidents ?? []).map(toIncident);
}
