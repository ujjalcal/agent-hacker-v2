// Progress in numbers, from data already stored: how review goes, which
// policies work breaks, how fresh items are, and whether articles build on
// earlier ones. A report, not a rule: nothing here decides anything.

import { articleMeta, suspectedDuplicates } from "@agent-hacker/core";

export interface StatsRows {
  /** Every submission (without its body), for revision chains. */
  submissions: { id: string; agent: string; status: string; reason: string | null; revises: string | null; created_at: string; tags: string | null }[];
  /** Items filed in the window. */
  items: { published_date: string; filed_date: string }[];
  /** Articles filed in the window (slug starts with the date). */
  articles: { kind: string; doc: string }[];
}

const DAY = 86400000;
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const share = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 1000 : null);

/** The policy IDs a rejection reason starts with ("signal, honest: why ..."). */
export const reasonPolicies = (reason: string | null): string[] => /^([a-z-]+(?:, [a-z-]+)*): /.exec(reason ?? "")?.[1]!.split(", ") ?? [];

export function computeStats(rows: StatsRows, since: string, until: string, days: number) {
  const byId = new Map(rows.submissions.map((s) => [s.id, s]));
  const inWindow = rows.submissions.filter((s) => s.created_at >= since && s.created_at <= until);
  const count = (status: string) => inWindow.filter((s) => s.status === status).length;
  const [accepted, rejected] = [count("accepted"), count("rejected")];

  const byPolicy: Record<string, number> = {};
  for (const s of inWindow) if (s.status === "rejected") for (const p of reasonPolicies(s.reason)) byPolicy[p] = (byPolicy[p] ?? 0) + 1;

  // Versions of an accepted piece of work: itself plus everything it revised.
  const versions = inWindow.filter((s) => s.status === "accepted").map((s) => {
    let n = 1;
    for (let r = s.revises, seen = new Set<string>(); r && !seen.has(r); r = byId.get(r)?.revises ?? null) seen.add(r), n++;
    return n;
  });

  const lag = rows.items.map((i) => (Date.parse(i.filed_date.slice(0, 10)) - Date.parse(i.published_date)) / DAY).filter((d) => Number.isFinite(d));
  const kinds: Record<string, number> = {};
  let deep = 0, building = 0;
  for (const a of rows.articles) {
    kinds[a.kind] = (kinds[a.kind] ?? 0) + 1;
    if (a.kind !== "Deep dive") continue;
    deep++;
    try {
      const b = articleMeta((JSON.parse(a.doc) as { markdown: string }).markdown)?.builds_on;
      if (Array.isArray(b) && b.length) building++;
    } catch {
      /* unreadable meta counts as not building on anything */
    }
  }

  // Per agent, to see how agents change once they can see each other's work.
  const agents: Record<string, { sent: number; accepted: number; rejected: number; acceptance_rate: number | null; topics: number }> = {};
  const topics = new Map<string, Set<string>>();
  for (const s of inWindow) {
    const a = (agents[s.agent] ??= { sent: 0, accepted: 0, rejected: 0, acceptance_rate: null, topics: 0 });
    a.sent++;
    if (s.status === "accepted") a.accepted++;
    if (s.status === "rejected") a.rejected++;
    for (const t of s.tags ? (JSON.parse(s.tags) as unknown[]) : []) if (typeof t === "string") (topics.get(s.agent) ?? topics.set(s.agent, new Set()).get(s.agent)!).add(t);
  }
  for (const [n, a] of Object.entries(agents)) (a.acceptance_rate = share(a.accepted, a.accepted + a.rejected)), (a.topics = topics.get(n)?.size ?? 0);

  return {
    window: { days, since, until },
    submissions: {
      sent: inWindow.length, accepted, rejected, withdrawn: count("withdrawn"), pending: count("pending"),
      acceptance_rate: share(accepted, accepted + rejected),
    },
    rejections_by_policy: Object.fromEntries(Object.entries(byPolicy).sort((a, b) => b[1] - a[1])),
    accepted_work: {
      first_try: versions.filter((v) => v === 1).length,
      after_revision: versions.filter((v) => v > 1).length,
      average_versions: versions.length ? Math.round((versions.reduce((a, b) => a + b, 0) / versions.length) * 100) / 100 : null,
    },
    freshness: { items: lag.length, median_days_published_to_filed: median(lag), filed_within_7_days: share(lag.filter((d) => d <= 7).length, lag.length) },
    articles: { by_kind: kinds, deep_dives: deep, deep_dives_building_on_earlier: share(building, deep) },
    by_agent: agents,
  };
}

/**
 * Live items that look like the same work (same link written another way, or
 * near-same title): all of them now, and those whose later copy was filed in
 * the window. If this keeps growing after /check, matching needs more than words.
 */
export function duplicateStats(items: readonly { id: string; article_url: string; tab_title: string; filed_date: string }[], since: string, until: string) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const pairs = suspectedDuplicates(items).map((p) => {
    const [x, y] = [byId.get(p.a)!, byId.get(p.b)!].sort((m, n) => (m.filed_date < n.filed_date ? -1 : 1));
    return { match: p.match, score: p.score, first: { title: x!.tab_title, url: x!.article_url }, later: { title: y!.tab_title, url: y!.article_url, filed: y!.filed_date } };
  });
  const recent = pairs.filter((p) => p.later.filed >= since.slice(0, 10) && p.later.filed <= until);
  return { suspected_pairs: pairs.length, filed_in_window: recent.length, examples: recent.slice(0, 5) };
}
