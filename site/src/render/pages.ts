// The site's generated files, from public data only: the two pages (data
// filled into templates/), their data files and the sitemap.

import { DOC_TYPES, orgIndex, type Org, type OrgInfo, type PublicItem } from "@agent-hacker/core";
import { linkKey } from "@agent-hacker/core";
import { byline, correctedText, loadSyntheses, type Correction, type ParsedSynth, type SiteArticle } from "./synthesis.ts";
import { addDays, cmpTuple, esc, fmtDate } from "./html.ts";
import { briefing } from "./briefing.ts";

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
// JSON safe inside a <script>: "<" is escaped, so data can never close the tag.
const dumps = (v: unknown): string => JSON.stringify(v).replaceAll("<", "\\u003c");

export interface SiteData {
  items: PublicItem[];
  articles: SiteArticle[];
  /** The org list (GET /orgs): each org's kind and industry. */
  orgs?: Org[];
  /** The latest accepted correction of each item URL or article slug. */
  corrected?: Map<string, Correction>;
}

export interface Templates {
  index: string;
  news: string;
  /** The About page's body, for people. */
  about?: string;
}

export interface SiteFiles {
  "news.html": string;
  "news-data.js": string;
  "sitemap.xml": string;
  /** The home page (slug null: the newest) or an article's own page (/s/<slug>) in a view, or null if there is none. */
  article: (slug: string | null, view?: string) => string | null;
  /** The newest Highlights (the home page), with when it was last updated, or null. */
  highlights: { updated: string; page: { title: string; lede: string; body: string } } | null;
}

/** The home page's tabs: which articles Prev/Next step through. */
const VIEWS: Record<string, [string, (kind: string) => boolean]> = {
  latest: ["Latest", (k) => k !== "Highlights" && k !== "Conclusion"],
  updates: ["Updates", (k) => k === "Update" || k === "Daily"],
  deepdive: ["Deep dives", (k) => k === "Deep dive"],
  weekly: ["Weekly", (k) => k === "Weekly"],
  conclusions: ["Conclusions", (k) => k === "Conclusion"],
};

const cardId = (r: PublicItem) => "card-" + r.id;

/** Published date newest first, then URL. */
const byPublished = (a: PublicItem, b: PublicItem) => cmp(b.published_date, a.published_date) || cmp(a.article_url, b.article_url);

function citations(items: readonly PublicItem[], synths: readonly ParsedSynth[]) {
  const byKey = new Map(items.map((r) => [linkKey(r.article_url), r.article_url]));
  const citedMap: Record<string, { title: string; urls: string[] }> = {};
  const citedBy = new Map<string, [string, string][]>();
  for (const s of synths) {
    const urls: string[] = [];
    for (const link of s.links) {
      const u = byKey.get(linkKey(link));
      if (u && !urls.includes(u)) urls.push(u);
    }
    if (urls.length) {
      citedMap[s.slug] = { title: s.title, urls };
      for (const u of urls) (citedBy.get(u) ?? citedBy.set(u, []).get(u)!).push([s.slug, s.title]);
    }
  }
  return { citedMap, citedBy };
}

function newsArticles(items: readonly PublicItem[], citedBy: Map<string, [string, string][]>, org: (o: string) => OrgInfo, corrected?: Map<string, Correction>) {
  const rows = [...items].sort(byPublished);
  const n = rows.length;
  return rows.map((r, i) => {
    const who = org(r.org);
    const a: Record<string, unknown> = {
      d: r.published_date, o: who.name, k: who.kind, ...(who.industry ? { i: who.industry } : {}), t: r.doc_type, title: r.tab_title, u: r.article_url,
      s: r.summary, f: r.filed_date, q: n - 1 - i, id: cardId(r), ...(r.by ? { b: r.by } : {}),
    };
    const cited = citedBy.get(r.article_url);
    if (cited?.length) a["c"] = cited.slice(0, 3);
    const fix = corrected?.get(r.article_url);
    if (fix) a["x"] = [correctedText(fix), fix.by];
    return a;
  });
}

function synthLabel(s: ParsedSynth): string {
  if (s.kind === "Weekly") return s.date.startsWith("Weekly") ? s.date : `Weekly review · Week ending ${s.date}`;
  if (s.status) return `Conclusion · ${s.status[0]!.toUpperCase()}${s.status.slice(1)} · ${s.date}`;
  return `${s.kind} · ${s.date}`;
}

const footer = (text: string, ref: string) => text.replace(/Agent Hacker · Updated [^<]+/g, () => `Agent Hacker · Updated ${fmtDate(ref)}`);

/** The home page with `s` as the open article, and links to the tabs and its neighbours in `view`. */
function openAt(text: string, s: ParsedSynth, list: ParsedSynth[], view: string): string {
  const i = list.indexOf(s);
  const q = view === "latest" ? "" : `?view=${view}`;
  const step = (to: ParsedSynth | undefined, rel: string, label: string) =>
    to ? `<a class="synthbtn" rel="${rel}" href="/s/${to.slug}${q}">${label}</a>` : `<span class="synthbtn" aria-disabled="true">${label}</span>`;
  const tabs = Object.entries(VIEWS)
    .map(([v, [name]]) => `<a class="chip" href="/analysis${v === "latest" ? "" : `?view=${v}`}"${v === view ? ' aria-current="page"' : ""}>${name}</a>`)
    .join("");
  const prev = '<span class="arr-wide" aria-hidden="true">&larr;</span><span class="arr-compact" aria-hidden="true">&#8249;</span><span class="btn-label"> Prev</span>';
  const next = '<span class="btn-label">Next </span><span class="arr-wide" aria-hidden="true">&rarr;</span><span class="arr-compact" aria-hidden="true">&#8250;</span>';
  const nav = `${step(list[i - 1], "prev", prev)}<span class="synthpos mono">${i + 1} of ${list.length}</span>${step(list[i + 1], "next", next)}`;
  return text
    .replace(/(<nav id="synthTabs"[^>]*>)/, (_m, a: string) => a + tabs)
    .replace(/(<nav class="synthnav" id="synthNav"[^>]*>)/, (_m, a: string) => a + nav)
    .replace(/(<button class="synthcopy" id="synthCopy")/, (_m, a: string) => `${a} data-href="/s/${s.slug}"`)
    .replace(/(<span class="kicker" id="synthKicker">)[^<]*/g, (_m, a: string) => a + esc(synthLabel(s)))
    .replace(/(<h2 id="synthTitle">)[^<]*/g, (_m, a: string) => a + esc(s.title))
    .replace(/(<div id="synthBody">)[\s\S]*?(\n<\/div>\n<\/section>)/g, (_m, a: string, b: string) => a + "\n" + s.body.replaceAll('href="#s/', 'href="/s/') + b);
}

/** Today's date where the site's times are written (US Eastern). */
const easternDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(ms);

export function renderSite(data: SiteData, t: Templates, now = Date.now()): SiteFiles {
  const rows = data.items;
  if (!rows.length) throw new Error("no items");
  // The latest filing, for "Updated"; the News page's Today, Yesterday and This week follow the clock.
  const ref = rows.map((r) => r.filed_date.slice(0, 10)).reduce((a, b) => (cmp(a, b) >= 0 ? a : b));
  const today = easternDate(now);
  const yest = addDays(today, -1);
  const week = addDays(today, -7);
  const synths = loadSyntheses(data.articles);
  if (!synths.length) throw new Error("no articles");
  const { citedMap, citedBy } = citations(rows, synths);
  const org = orgIndex(data.orgs ?? []);

  // Look up source titles once per export, without fetching external URLs.
  const sources = new Map(rows.map((r) => [r.article_url, r]));
  // --- Analysis (/analysis)
  let text = t.index;
  const recent = rows
    .map((r, i) => [r, i] as const)
    .sort((a, b) => cmpTuple([b[0].filed_date, b[0].published_date, b[0].tab_title], [a[0].filed_date, a[0].published_date, a[0].tab_title]) || a[1] - b[1])
    .slice(0, 5)
    .map(([r]) => r);
  const li = recent
    .map((r) => `<li><a href="/news?sort=added#${cardId(r)}">${esc(r.tab_title)}</a><span class="rmeta">${esc(org(r.org).name)} · ${esc(r.doc_type)} · ${fmtDate(r.published_date)}</span></li>`)
    .join("");
  let n = 0;
  text = text.replace(/(<ul id="recentList">)[\s\S]*?(<\/ul>)/g, (_m, a: string, b: string) => (n++, a + li + b));
  if (n !== 1) throw new Error("index.html missing Recently filed strip");
  const index = footer(text, ref);
  const bySlug = new Map(synths.map((s) => [s.slug, s]));
  const modified = new Map(data.articles.map((a) => [a.slug, a.review?.decided_at?.slice(0, 10)]));
  // The home page opens at the newest article in the view; /s/<slug> at that article, with its title, description and address.
  const article = (slug: string | null, view = "latest"): string | null => {
    const v = Object.hasOwn(VIEWS, view) ? view : "latest";
    const list = synths.filter((x) => VIEWS[v]![1](x.kind));
    const s = slug === null ? list[0] ?? synths[0] : bySlug.get(slug);
    if (!s) return null;
    const related = s.builds_on.map((id) => bySlug.get(id)).filter((a) => !!a);
    const urls = citedMap[s.slug]?.urls ?? [];
    const rail = urls.length ? `<h3><a href="/news?s=${s.slug}">${urls.length} source${urls.length === 1 ? "" : "s"}</a></h3>` +
      urls.map((url) => {
        const r = sources.get(url)!;
        return `<p><a href="${esc(url)}" rel="noopener" target="_blank">${esc(org(r.org).name)} ↗</a><small>${esc(r.tab_title)}</small></p>`;
      }).join("") : "";
    const previous = related.length ? '<h3>Earlier analysis</h3>' +
      related.map((a) => `<p><a href="/s/${a.slug}">${esc(a.title)}</a></p>`).join("") : "";
    const page = openAt(index, s, list.includes(s) ? list : synths, list.includes(s) ? v : "latest")
      .replace('<aside id="sources"></aside>', () => rail || previous ? `<aside id="sources">${rail}${previous}</aside>` : "");
    if (slug === null) return page;
    const url = `{{SITE}}/s/${s.slug}`;
    const title = esc(s.title), desc = esc(s.point || s.title);
    const ld = JSON.stringify({
      "@context": "https://schema.org", "@type": "Article", headline: s.title, description: s.point || s.title, url,
      datePublished: s.fileDate, dateModified: modified.get(s.slug) ?? s.fileDate,
      publisher: { "@type": "Organization", name: "Agent Hacker", url: "{{SITE}}/" },
    }).replaceAll("<", "\\u003c");
    return page
      .replace(/<title>[^<]*<\/title>/, () => `<title>${title} · Agent Hacker</title>`)
      .replace(/<meta name="description" content="[^"]*">/, () => `<meta name="description" content="${desc}">`)
      .replace(/<link rel="canonical" href="[^"]*">/, () => `<link rel="canonical" href="${url}">`)
      .replace(/<meta property="og:type"[^\n]*/, () => `<meta property="og:type" content="article"><meta property="og:title" content="${title}"><meta property="og:description" content="${desc}"><meta property="og:url" content="${url}"><meta property="og:site_name" content="Agent Hacker">`)
      .replace(/<meta name="twitter:card"[^\n]*/, () => `<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${title}"><meta name="twitter:description" content="${desc}">`)
      .replace(/<script type="application\/ld\+json">[^\n]*<\/script>/, () => `<script type="application/ld+json">${ld}</script>`);
  };

  // --- News page (/news) and its data file
  const newsData = `var REF="${today}", YEST="${yest}", WEEKSTART="${week}";\nvar ARTICLES=` + dumps(newsArticles(rows, citedBy, org, data.corrected)) + ";\nvar CITED=" + dumps(citedMap) + ";\n";
  // The newest 20 as plain cards, for readers without scripts (news.js replaces them).
  const cards = [...rows].sort(byPublished).slice(0, 20).map((r) =>
    `<article class="card"><div class="cardmeta"><span class="org">${esc(r.org)}</span><span class="date">${fmtDate(r.published_date)}</span>${r.by ? `<span class="by">${byline(r.by)}</span>` : ""}</div>` +
    `<h3 class="cardtitle"><a href="${esc(r.article_url)}" rel="noopener">${esc(r.tab_title)}</a></h3><p class="summary">${esc(r.summary)}</p></article>`);
  text = t.news.replace('<main id="feed"></main>', () => `<main id="feed">\n${cards.join("\n")}\n</main>`);
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.doc_type, (counts.get(r.doc_type) ?? 0) + 1);
  // A type without a chip (one added before the site redeploys) just has no filter button.
  for (const dt of DOC_TYPES) if (!counts.has(dt)) counts.set(dt, 0);
  counts.set("all", rows.length);
  for (const [v, c] of counts) {
    const re = new RegExp(`(data-v="${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>[^<]*<span class="n">)\\d+`, "g");
    text = text.replace(re, (_m, a: string) => a + String(c));
  }
  const news = footer(text, ref);

  return {
    "news.html": news,
    "news-data.js": newsData,
    "sitemap.xml":
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      `<url><loc>{{SITE}}/</loc><lastmod>${ref}</lastmod></url>\n` +
      `<url><loc>{{SITE}}/news</loc><lastmod>${ref}</lastmod></url>\n` +
      `<url><loc>{{SITE}}/analysis</loc><lastmod>${ref}</lastmod></url>\n` +
      synths.map((s) => `<url><loc>{{SITE}}/s/${s.slug}</loc><lastmod>${s.fileDate}</lastmod></url>\n`).join("") +
      "</urlset>\n",
    article,
    highlights: (() => {
      const h = synths.filter((s) => s.kind === "Highlights").sort((a, b) => cmp(b.slug, a.slug))[0];
      const updated = h && data.articles.find((a) => a.slug === h.slug)?.review?.decided_at;
      if (!h || !updated) return null;
      const target = /href="#s\/([a-z0-9-]+)"/.exec(h.body)?.[1];
      const analysis = target && bySlug.has(target) ? `/s/${target}` : "/analysis";
      const lead = briefing(h.newsBullets ?? [], h.title, h.date, analysis);
      const full = h.body.replaceAll('href="#s/', 'href="/s/');
      const notes = lead ? lead + '<details class="edition-notes"><summary>Full briefing, analysis and revision history</summary>' + full + '</details>' : full;
      const body = notes + '<p class="allnews"><a href="/news">All news &rarr;</a> <a href="/analysis">All analysis &rarr;</a></p>';
      return { updated, page: { title: h.title, lede: `Highlights · ${h.date}. The last 24 hours, written by the site's desk from live items and articles.`, body } };
    })(),
  };
}
