// RSS from public data: the newest articles and items together, newest
// filed first. Dates are noon America/New_York.

import { articleMeta, articleTitle, slugParts, type PublicItem } from "@agent-hacker/core";
import type { PublicArticle } from "./store.ts";

const MAX = 30;
const xml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const OFFSET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "longOffset" });

/** RFC 822 date at noon New York time. */
export function noonET(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T17:00:00Z`);
  const off = OFFSET.formatToParts(d).find((p) => p.type === "timeZoneName")!.value; // "GMT-05:00"
  return `${d.toUTCString().slice(0, 17)}12:00:00 ${off.slice(3).replace(":", "")}`;
}

interface Entry {
  sort: string;
  title: string;
  link: string;
  pub: string;
  description: string;
}

export function renderFeed(items: readonly PublicItem[], articles: readonly PublicArticle[], site: string): string {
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
      link: `${site}/s/${a.slug}`,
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
