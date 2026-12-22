// The site's generated files, from public data only: the two pages (data
// filled into templates/), their data files and the sitemap.

import { DOC_TYPES, orgIndex, type Article, type Org, type OrgInfo, type PublicItem } from "@agent-hacker/core";
import { cleanLink } from "@agent-hacker/core";
import { loadSyntheses, publicSynth, type ParsedSynth, type SiteArticle } from "./synthesis.ts";
import { addDays, cmpTuple, esc, fmtDate } from "./html.ts";

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dumps = (v: unknown): string => JSON.stringify(v);

export const EMBED_MAX = 60;
export const EMBED_DAYS = 30;
export const ARCHIVE_FILE = "syntheses-archive.json";

export interface SiteData {
  items: PublicItem[];
  articles: SiteArticle[];
  /** The org list (GET /orgs): each org's kind and industry. */
  orgs?: Org[];
}

export interface Templates {
  index: string;
  news: string;
}

export interface SiteFiles {
  "index.html": string;
  "news.html": string;
  "news-data.js": string;
  "syntheses-archive.json": string;
  "sitemap.xml": string;
  /** An article's own page (/s/<slug>): the home page opened at it, or null if there is none. */
  article: (slug: string) => string | null;
}

const cardId = (r: PublicItem) => "card-" + r.id;

/** Published date newest first, then URL. */
const byPublished = (a: PublicItem, b: PublicItem) => cmp(b.published_date, a.published_date) || cmp(a.article_url, b.article_url);

function citations(items: readonly PublicItem[], synths: readonly ParsedSynth[]) {
  const byKey = new Map(items.map((r) => [cleanLink(r.article_url), r.article_url]));
  const citedMap: Record<string, { title: string; urls: string[] }> = {};
  const citedBy = new Map<string, [string, string][]>();
  for (const s of synths) {
    const urls: string[] = [];
    for (const link of s.links) {
      const u = byKey.get(cleanLink(link));
      if (u && !urls.includes(u)) urls.push(u);
    }
    if (urls.length) {
      citedMap[s.slug] = { title: s.title, urls };
      for (const u of urls) (citedBy.get(u) ?? citedBy.set(u, []).get(u)!).push([s.slug, s.title]);
    }
  }
  return { citedMap, citedBy };
}

function newsArticles(items: readonly PublicItem[], citedBy: Map<string, [string, string][]>, org: (o: string) => OrgInfo) {
  const rows = [...items].sort(byPublished);
  const n = rows.length;
  return rows.map((r, i) => {
    const who = org(r.org);
    const a: Record<string, unknown> = {
      d: r.published_date, o: who.name, k: who.kind, ...(who.industry ? { i: who.industry } : {}), t: r.doc_type, title: r.tab_title, u: r.article_url,
      s: r.summary, f: r.filed_date, q: n - 1 - i, id: cardId(r),
    };
    const cited = citedBy.get(r.article_url);
    if (cited?.length) a["c"] = cited.slice(0, 3);
    return a;
  });
}

function splitSyntheses(synths: ParsedSynth[]): [ParsedSynth[], ParsedSynth[]] {
  if (!synths.length) return [[], []];
  const cutoff = addDays(synths[0]!.fileDate, -(EMBED_DAYS - 1));
  let embedded = synths.filter((s, i) => i < EMBED_MAX && s.fileDate >= cutoff);
  if (!embedded.length) embedded = synths.slice(0, 1);
  return [embedded, synths.slice(embedded.length)];
}

function synthLabel(s: ParsedSynth): string {
  if (s.kind === "Weekly") return s.date.startsWith("Weekly") ? s.date : `Weekly review · Week ending ${s.date}`;
  return `${s.kind} · ${s.date}`;
}

const footer = (text: string, ref: string) => text.replace(/Agent Hacker · Updated [^<]+/g, () => `Agent Hacker · Updated ${fmtDate(ref)}`);

/** Replace the JSON value after `var NAME=` in a template. */
function replaceVar(text: string, name: string, json: string): string {
  const start = text.indexOf(`var ${name}=`);
  if (start < 0) throw new Error(`template missing var ${name}`);
  const i = start + name.length + 5;
  let depth = 0, j = i, inStr = false;
  for (; j < text.length; j++) {
    const ch = text[j]!;
    if (inStr) {
      if (ch === "\\") j++;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") {
      if (--depth === 0) break;
    }
  }
  return text.slice(0, i) + json + text.slice(j + 1);
}

/** The home page with `s` as the open article. */
function openAt(text: string, s: ParsedSynth, body: string): string {
  return text
    .replace(/(<span class="kicker" id="synthKicker">)[^<]*/g, (_m, a: string) => a + synthLabel(s))
    .replace(/(<h2 id="synthTitle">)[^<]*/g, (_m, a: string) => a + esc(s.title))
    .replace(/(<div id="synthBody">)[\s\S]*?(\n<\/div>\n<\/section>)/g, (_m, a: string, b: string) => a + "\n" + body + b);
}

export function renderSite(data: SiteData, t: Templates): SiteFiles {
  const rows = data.items;
  if (!rows.length) throw new Error("no items");
  const ref = rows.map((r) => r.filed_date.slice(0, 10)).reduce((a, b) => (cmp(a, b) >= 0 ? a : b));
  const yest = addDays(ref, -1);
  const week = addDays(ref, -7);
  const synths = loadSyntheses(data.articles);
  if (!synths.length) throw new Error("no articles");
  const { citedMap, citedBy } = citations(rows, synths);
  const org = orgIndex(data.orgs ?? []);

  // --- Analysis home (/)
  let text = t.index;
  const [embedded, archive] = splitSyntheses(synths);
  text = replaceVar(text, "SYNTHeses", dumps(embedded.map(publicSynth)));
  text = text.replace(/var SYNTH_TOTAL=\d+, SYNTH_ARCHIVE="[^"]*";/g, () => `var SYNTH_TOTAL=${synths.length}, SYNTH_ARCHIVE="/${ARCHIVE_FILE}";`);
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
  text = footer(text, ref);
  text = text.replace(/(<span class="synthpos mono" id="synthPos" role="status">)[^<]*/g, (_m, a: string) => a + `1 of ${synths.length}`);
  const index = openAt(text, synths[0]!, synths[0]!.body);
  const bySlug = new Map(synths.map((s) => [s.slug, s]));
  // Same page, opened at one article, with that article's title, description and address.
  const article = (slug: string): string | null => {
    const s = bySlug.get(slug);
    if (!s) return null;
    const url = `{{SITE}}/s/${s.slug}`;
    const title = esc(s.title), desc = esc(s.point || s.title);
    const ld = JSON.stringify({ "@context": "https://schema.org", "@type": "Article", headline: s.title, description: s.point || s.title, datePublished: s.fileDate, url }).replaceAll("<", "\\u003c");
    return openAt(index, s, s.body.replaceAll('href="#s/', 'href="/s/'))
      .replace(/<title>[^<]*<\/title>/, () => `<title>${title} · Agent Hacker</title>`)
      .replace(/<meta name="description" content="[^"]*">/, () => `<meta name="description" content="${desc}">`)
      .replace(/<link rel="canonical" href="[^"]*">/, () => `<link rel="canonical" href="${url}">`)
      .replace(/<meta property="og:type"[^\n]*/, () => `<meta property="og:type" content="article"><meta property="og:title" content="${title}"><meta property="og:description" content="${desc}"><meta property="og:url" content="${url}"><meta property="og:site_name" content="Agent Hacker">`)
      .replace(/<meta name="twitter:card"[^\n]*/, () => `<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${title}"><meta name="twitter:description" content="${desc}">`)
      .replace(/<script type="application\/ld\+json">[^\n]*<\/script>/, () => `<script type="application/ld+json">${ld}</script>`);
  };

  // --- News page (/news) and its data file
  const newsData = "var ARTICLES=" + dumps(newsArticles(rows, citedBy, org)) + ";\nvar CITED=" + dumps(citedMap) + ";\n";
  text = t.news.replace(/var REF="[^"]*", YEST="[^"]*", WEEKSTART="[^"]*";/g, () => `var REF="${ref}", YEST="${yest}", WEEKSTART="${week}";`);
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.doc_type, (counts.get(r.doc_type) ?? 0) + 1);
  const unknown = [...counts.keys()].filter((k) => !(DOC_TYPES as readonly string[]).includes(k));
  if (unknown.length) throw new Error(`unknown doc_type(s) ${unknown.join(", ")}`);
  for (const dt of DOC_TYPES) {
    if (!text.includes(`data-v="${dt}"`)) throw new Error(`news.html missing filter chip for ${dt}`);
    if (!counts.has(dt)) counts.set(dt, 0);
  }
  counts.set("all", rows.length);
  for (const [v, c] of counts) {
    const re = new RegExp(`(data-v="${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>[^<]*<span class="n">)\\d+`, "g");
    text = text.replace(re, (_m, a: string) => a + String(c));
  }
  const news = footer(text, ref);

  return {
    "index.html": index,
    "news.html": news,
    "news-data.js": newsData,
    "syntheses-archive.json": dumps(archive.map(publicSynth)) + "\n",
    "sitemap.xml":
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      `<url><loc>{{SITE}}/</loc><lastmod>${ref}</lastmod></url>\n` +
      `<url><loc>{{SITE}}/news</loc><lastmod>${ref}</lastmod></url>\n` +
      synths.map((s) => `<url><loc>{{SITE}}/s/${s.slug}</loc><lastmod>${s.fileDate}</lastmod></url>\n`).join("") +
      "</urlset>\n",
    article,
  };
}
