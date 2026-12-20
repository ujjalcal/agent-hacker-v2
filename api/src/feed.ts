// RSS from public data: the newest articles and items together, newest
// filed first. Dates are noon America/New_York, as v1's feed gives them.

import { articleMeta, articleTitle, slugParts, type PublicItem } from "@agent-hacker/core";
import type { PublicArticle } from "./store.ts";

export const SITE = "https://news.ujjalb.com";

const MAX = 30;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const xml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** Day of month of the nth Sunday (n >= 1) of a month. */
const nthSunday = (y: number, m: number, n: number) => {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  return 1 + ((7 - first) % 7) + 7 * (n - 1);
};

/** RFC 822 date at noon New York time (US daylight time rules since 2007). */
export function noonET(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number) as [number, number, number];
  const dst = (m > 3 && m < 11) || (m === 3 && d >= nthSunday(y, 3, 2)) || (m === 11 && d < nthSunday(y, 11, 1));
  const dow = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
  return `${dow}, ${String(d).padStart(2, "0")} ${MONTHS[m - 1]} ${y} 12:00:00 ${dst ? "-0400" : "-0500"}`;
}

interface Entry {
  sort: string;
  title: string;
  link: string;
  pub: string;
  description: string;
}

export function renderFeed(items: readonly PublicItem[], articles: readonly PublicArticle[], site: string = SITE): string {
  const entries: Entry[] = [];
  for (const a of articles) {
    const p = slugParts(a.slug);
    if (!p) continue;
    const meta = (() => {
      try {
        return articleMeta(a.markdown) ?? {};
      } catch {
        return {};
      }
    })() as Record<string, unknown>;
    entries.push({
      sort: `${p.date}T${p.hhmm ? `${p.hhmm.slice(0, 2)}:${p.hhmm.slice(2)}` : "00:00"}`,
      title: articleTitle(a.markdown) ?? a.slug,
      link: `${site}/#s/${a.slug}`,
      pub: noonET(p.date),
      description: typeof meta["point"] === "string" ? meta["point"] : "",
    });
  }
  for (const r of items) {
    entries.push({ sort: r.filed_date, title: r.tab_title, link: r.article_url, pub: noonET(r.published_date), description: r.summary });
  }
  entries.sort((a, b) => (a.sort < b.sort ? 1 : a.sort > b.sort ? -1 : 0));
  const newest = items.reduce((m, r) => (r.filed_date > m ? r.filed_date : m), "");
  const body = entries
    .slice(0, MAX)
    .map((x) => `<item>\n<title>${xml(x.title)}</title>\n<link>${xml(x.link)}</link>\n<guid>${xml(x.link)}</guid>\n<pubDate>${x.pub}</pubDate>\n<description>${xml(x.description)}</description>\n</item>`)
    .join("\n");
  return (
    `<?xml version='1.0' encoding='UTF-8'?>\n<rss version="2.0">\n<channel>\n<title>Agent Hacker</title>\n<link>${site}/</link>\n` +
    `<description>What helped in AI and agents.</description>\n<language>en</language>\n` +
    (newest ? `<lastBuildDate>${noonET(newest)}</lastBuildDate>\n` : "") +
    body + "\n</channel>\n</rss>\n"
  );
}
