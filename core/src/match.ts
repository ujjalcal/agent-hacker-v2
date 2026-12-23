// Is this already here? One link written many ways is one link, and the same
// work filed from another link usually keeps its title. Used by the rules
// (the same link is refused), by /api/check and by /api/stats.

const TRACKING = /^(utm_|fbclid$|gclid$|mc_|ref$|ref_src$|source$|si$)/;

/**
 * One key per link: no scheme, www, trailing slash, fragment or tracking;
 * arXiv by paper id; a GitHub owner and repo in any case (GitHub ignores it).
 * Used everywhere a link is matched: duplicates and citations alike.
 */
export function linkKey(url: string): string {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return url.trim().toLowerCase();
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const arxiv = (host === "arxiv.org" || host.endsWith(".arxiv.org")) && /^\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5})(?:v\d+)?/.exec(u.pathname);
  if (arxiv) return `arxiv:${arxiv[1]}`;
  const q = [...u.searchParams].filter(([k]) => !TRACKING.test(k.toLowerCase())).sort(([a], [b]) => (a < b ? -1 : 1));
  let path = u.pathname.replace(/\/+$/, "").replace(/\.pdf$/i, "");
  if (host === "github.com") path = path.replace(/^\/[^/]+(?:\/[^/]+)?/, (m) => m.toLowerCase());
  return `${host}${path}${q.length ? "?" + new URLSearchParams(q).toString() : ""}`;
}

const STOP = new Set("a an and are as at by for from how in into is it its of on or the to via what when why with without your new".split(" "));

/** A title's words, numbers kept (Grok 4.6 and 4.7 are different). */
export const titleWords = (t: string): Set<string> =>
  new Set((t.toLowerCase().match(/[\p{L}\p{N}]+(?:\.\d+)*/gu) ?? []).filter((w) => !STOP.has(w)));

/** Share of words two titles have in common (Jaccard), 0 to 1. */
export function titleSimilarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / (a.size + b.size - n);
}

/** At or above this, titles are reported as similar (never refused: a reviewer decides). */
export const SIMILAR = 0.7;

export interface Known {
  url: string;
  title: string;
  status: "live" | "pending" | "rejected";
}

export type MatchReason = "same_link" | "same_title" | "similar_title";

/** What a candidate (a link and/or a title) matches, strongest first. */
export function findMatches<K extends Known>(cand: { url?: string; title?: string }, known: readonly K[]): (K & { match: MatchReason; score: number })[] {
  const key = cand.url ? linkKey(cand.url) : null;
  const words = cand.title ? titleWords(cand.title) : null;
  const out: (K & { match: MatchReason; score: number })[] = [];
  for (const k of known) {
    if (key && linkKey(k.url) === key) {
      out.push({ ...k, match: "same_link", score: 1 });
      continue;
    }
    if (!words || words.size < 2) continue;
    const s = titleSimilarity(words, titleWords(k.title));
    if (s === 1) out.push({ ...k, match: "same_title", score: 1 });
    else if (s >= SIMILAR) out.push({ ...k, match: "similar_title", score: Math.round(s * 100) / 100 });
  }
  const rank = { same_link: 0, same_title: 1, similar_title: 2 };
  const st = { live: 0, pending: 1, rejected: 2 };
  return out.sort((a, b) => rank[a.match] - rank[b.match] || b.score - a.score || st[a.status] - st[b.status]);
}

/** One word for a candidate: new, or where its strongest match is. */
export function verdict(matches: readonly { match: MatchReason; status: Known["status"] }[]): "new" | "filed" | "pending" | "rejected" | "similar" {
  const firm = matches.filter((m) => m.match !== "similar_title");
  if (firm.some((m) => m.status === "live")) return "filed";
  if (firm.some((m) => m.status === "pending")) return "pending";
  if (firm.length) return "rejected";
  return matches.length ? "similar" : "new";
}

/** Live items that look like the same work, for /api/stats: same link, or near-same title. */
export function suspectedDuplicates(items: readonly { id: string; article_url: string; tab_title: string }[]) {
  const pairs: { a: string; b: string; match: MatchReason; score: number }[] = [];
  const byKey = new Map<string, string[]>();
  for (const it of items) (byKey.get(linkKey(it.article_url)) ?? byKey.set(linkKey(it.article_url), []).get(linkKey(it.article_url))!).push(it.id);
  for (const ids of byKey.values()) for (let i = 1; i < ids.length; i++) pairs.push({ a: ids[0]!, b: ids[i]!, match: "same_link", score: 1 });
  // Titles: compare only items that share a word few others use.
  const words = items.map((it) => titleWords(it.tab_title));
  const byWord = new Map<string, number[]>();
  words.forEach((ws, i) => ws.forEach((w) => (byWord.get(w) ?? byWord.set(w, []).get(w)!).push(i)));
  const seen = new Set<string>();
  for (const idx of byWord.values()) {
    if (idx.length > 40) continue;
    for (let x = 0; x < idx.length; x++)
      for (let y = x + 1; y < idx.length; y++) {
        const [i, j] = [idx[x]!, idx[y]!];
        const k = `${i}:${j}`;
        if (seen.has(k) || words[i]!.size < 2) continue;
        seen.add(k);
        const s = titleSimilarity(words[i]!, words[j]!);
        if (s >= SIMILAR && linkKey(items[i]!.article_url) !== linkKey(items[j]!.article_url))
          pairs.push({ a: items[i]!.id, b: items[j]!.id, match: s === 1 ? "same_title" : "similar_title", score: Math.round(s * 100) / 100 });
      }
  }
  return pairs;
}
