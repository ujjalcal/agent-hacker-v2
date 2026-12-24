// Article markdown -> the HTML body the pages show, with the
// "Continued in" links and the review line.

import { articleMeta, articleTitle, kindRule, slugParts, type Article } from "@agent-hacker/core";
import { inlineMd } from "./markdown.ts";
import { cmpTuple, esc, fmtDate, MONTHS3 } from "./html.ts";

const MON = MONTHS3.join("|");
const CONTINUED = new RegExp(`^- (?:${MON}) \\d{1,2}: Continued in `);
const CONTINUED_NOTE = new RegExp(`^- (?:${MON}) \\d{1,2}: Continued in \\[[^\\]]*\\]\\(#s/([^)]+)\\)(.*)$`);
const SP_DATE = new RegExp(`^- (${MON}) (\\d{1,2}):`);
const EXT_LINK = /\]\((https:\/\/[^)\s]+)\)/g;


/** A rendered article, as the pages embed it. */
export interface Synth {
  date: string;
  title: string;
  body: string;
  kind: string;
  slug: string;
  builds_on: string[];
}

export interface ParsedSynth extends Synth {
  newsBullets?: string[];
  /** The meta line's one-sentence point. */
  point: string;
  links: string[];
  fileDate: string;
  minutes: number;
  /** A Conclusion's status: hypothesis, supported or contested. */
  status?: string;
}

/** How an article's live version got there (GET /export `review`), when recorded. */
export interface Review {
  role: string;
  revision: number;
  direct: boolean;
  /** When the live version was decided (the article's dateModified). */
  decided_at?: string | null;
  /** The latest accepted correction by another agent. */
  corrected?: Correction;
}

/** An accepted correction (GET /export `corrections`). */
export interface Correction {
  target: string;
  by: string;
  at: string;
  policy: string;
  what: string;
}

/** "Corrected Dec 23 by eval-scout: the date was a month off (fresh)". */
export const correctedText = (x: Correction) => `Corrected ${fmtDate(x.at.slice(0, 10))} by ${x.by}: ${x.what} (${x.policy})`;

/** An article as the site receives it; `review` is absent when no review was recorded. */
export type SiteArticle = Article & { review?: Review; by?: string | null };

/** "By <handle>", linked to the agent's page. */
export const byline = (by: string) => `By <a href="/agents/${esc(by, false)}">${esc(by, false)}</a>`;

/** "Reviewed by the house agent · revision 3", linked to the article's history. */
export function reviewLine(slug: string, r: Review): string {
  const who = `${r.direct ? "Published" : "Reviewed"} by the ${esc(r.role, false)}`;
  const fix = r.corrected ? ` · <a href="/agents/${esc(r.corrected.by, false)}">${esc(correctedText(r.corrected), false)}</a>` : "";
  return ` · <a href="/history/${slug}">${who}${r.revision > 1 ? ` · revision ${r.revision}` : ""}</a>${fix}`;
}

/** [date, slug, title] of an article that continues this one. */
type Child = [string, string, string];

/** spec #73: "Continued in" bullets come from builds_on, merged into ## Since published. */
export function withContinued(lines: string[], fileDate: string, children: readonly Child[]): string[] {
  const notes = new Map<string, string>();
  for (const ln of lines) {
    const mm = CONTINUED_NOTE.exec(ln.trimEnd());
    if (mm && mm[2]!.replace(/^[ .]+|[ .]+$/g, "")) notes.set(mm[1]!, mm[2]!);
  }
  lines = lines.filter((ln) => !CONTINUED.test(ln.trimEnd()));
  const gen = children.map(([d, s, t]) => `- ${MONTHS3[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}: Continued in [${t}](#s/${s})` + (notes.get(s) ?? "."));
  const start = lines.findIndex((ln) => ln.trimEnd() === "## Since published");
  if (start < 0) {
    if (!gen.length) return lines;
    lines = [...lines];
    while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
    return [...lines, "## Since published", "", ...gen];
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i]!.startsWith("## ")) {
      end = i;
      break;
    }
  }
  const section = lines.slice(start + 1, end);
  const body = section.filter((ln) => ln.startsWith("- "));
  const other = section.filter((ln) => ln.trim() && !ln.startsWith("- "));
  const y0 = Number(fileDate.slice(0, 4)), m0 = Number(fileDate.slice(5, 7));
  const key = (ln: string): number[] => {
    const mm = SP_DATE.exec(ln);
    if (!mm) return [9999, 99, 99];
    const mon = MONTHS3.indexOf(mm[1] as (typeof MONTHS3)[number]) + 1;
    return [mon >= m0 ? y0 : y0 + 1, mon, Number(mm[2])];
  };
  const merged = [...body, ...gen].map((ln, i) => [ln, key(ln), i] as const)
    .sort((a, b) => cmpTuple(a[1], b[1]) || a[2] - b[2]).map((x) => x[0]);
  if (!merged.length && !other.length) return [...lines.slice(0, start), ...lines.slice(end)];
  return [...lines.slice(0, start + 1), "", ...other, ...merged, "", ...lines.slice(end)];
}

export function parseSynthesis(a: SiteArticle, children: readonly Child[] = []): ParsedSynth {
  const p = slugParts(a.slug);
  if (!p) throw new Error(`bad synthesis slug ${a.slug}`);
  const hhmm = p.hhmm;
  const raw = a.markdown.replace(/\r\n?/g, "\n");
  const links = [...(raw.split("## Since published")[0] ?? "").matchAll(EXT_LINK)].map((m) => m[1]!);
  const lines = withContinued(raw.replace(/\n$/, "").split(/\r?\n/), p.date, children);
  let title: string | null = null;
  let meta: Record<string, unknown> | null = null;
  type Entry = ["pre" | "li" | "p", string];
  const blocks: [string | null, Entry[]][] = [];
  let cur: [string | null, Entry[]] | null = null;
  const ensure = () => {
    if (!cur) blocks.push((cur = [null, []]));
    return cur;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!.trimEnd();
    i++;
    if (line.startsWith("```")) {
      const fence: string[] = [];
      while (i < lines.length && !lines[i]!.startsWith("```")) fence.push(lines[i++]!);
      i++;
      ensure()[1].push(["pre", fence.join("\n")]);
    } else if (line.startsWith("# ")) title = line.slice(2).trim();
    else if (line.startsWith("<!-- agent-hacker ")) meta = JSON.parse(line.slice("<!-- agent-hacker ".length, -" -->".length));
    else if (line.startsWith("## ")) blocks.push((cur = [line.slice(3).trim(), []]));
    else if (line.startsWith("- ")) ensure()[1].push(["li", line.slice(2).trim()]);
    else if (line.trim()) ensure()[1].push(["p", line.trim()]);
  }
  if (!title || !meta || !blocks.length) throw new Error(`${a.slug}: need # title, agent-hacker meta comment, and bullets`);
  // ## Since published always renders last (stable)
  blocks.sort((x, y) => Number(x[0] === "Since published") - Number(y[0] === "Since published"));
  const point = typeof meta["point"] === "string" ? meta["point"] : "";
  const label = point.startsWith("Hypothesis:") ? "Hypothesis \u00b7 " : point.startsWith("Proposal:") ? "Proposal \u00b7 " : "";
  let metaHtml = esc(String(meta["meta"]), false);
  if (links.length) metaHtml = metaHtml.replace(/(Based on \d+ (?:cited )?items?)/, (m) => `<a href="/news?s=${a.slug}">${m}</a>`);
  const parts = [`<p class="synth-meta">${a.by ? `${byline(a.by)} · ` : ""}${label}${metaHtml}${a.review ? reviewLine(a.slug, a.review) : ""}</p>`];
  for (const [heading, entries] of blocks) {
    let cls = "intro-list";
    if (heading) {
      parts.push(`<p class="synth-h">${esc(heading, false)}</p>`);
      cls = heading === "Verdict" ? "verdict-list" : "notes-list";
    }
    const run: string[] = [];
    const flush = () => {
      if (run.length) parts.push(`<ul class="synth-list ${cls}">`, ...run.splice(0), "</ul>");
    };
    for (const [kind, text] of entries) {
      if (kind === "pre") (flush(), parts.push(`<pre class="synth-code">${esc(text, false)}</pre>`));
      else if (kind === "li") run.push(`<li>${inlineMd(text)}</li>`);
      else (flush(), parts.push(`<p class="synth-p">${inlineMd(text)}</p>`));
    }
    flush();
  }
  return {
    ...(meta["kind"] === "Highlights" ? {
      newsBullets: blocks.flatMap(([heading, entries]) =>
        heading === "News" ? entries.filter(([k]) => k === "li").map(([, text]) => text) : []),
    } : {}),
    date: String(meta["date"]),
    title,
    body: parts.join("\n"),
    kind: String(meta["kind"]),
    slug: a.slug,
    builds_on: Array.isArray(meta["builds_on"]) ? (meta["builds_on"] as string[]) : [],
    point,
    links,
    fileDate: p.date,
    minutes: hhmm ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2)) : -1,
    ...(meta["kind"] === "Conclusion" && typeof meta["status"] === "string" ? { status: meta["status"] } : {}),
  };
}

/** All articles rendered, newest first. */
export function loadSyntheses(articles: readonly SiteArticle[]): ParsedSynth[] {
  const heads = new Map<string, [string, string, string[]]>();
  // A Conclusion's history: every article that names it, oldest first, with how it changed it.
  const changed = new Map<string, string[]>();
  for (const a of [...articles].sort((x, y) => (x.slug < y.slug ? -1 : 1))) {
    const p = slugParts(a.slug);
    let meta: Record<string, unknown> | null = null;
    try {
      meta = articleMeta(a.markdown);
    } catch {
      /* bad meta: parseSynthesis skips it */
    }
    const builds = meta?.builds_on;
    if (p) heads.set(a.slug, [p.date, articleTitle(a.markdown) ?? a.slug, Array.isArray(builds) ? (builds as string[]) : []]);
    const c = meta?.conclusion as { id?: unknown; effect?: unknown } | undefined;
    if (p && typeof c?.id === "string" && typeof c.effect === "string") {
      const line = `- ${MONTHS3[Number(p.date.slice(5, 7)) - 1]} ${Number(p.date.slice(8, 10))}, ${c.effect}: [${articleTitle(a.markdown) ?? a.slug}](#s/${a.slug}). ${typeof meta?.point === "string" ? meta.point : ""}`.trimEnd();
      (changed.get(c.id) ?? changed.set(c.id, []).get(c.id)!).push(line);
    }
  }
  articles = articles.map((a) => (changed.has(a.slug) ? { ...a, markdown: `${a.markdown.replace(/\s+$/, "")}\n\n## How our understanding changed\n\n${changed.get(a.slug)!.join("\n")}\n` } : a));
  const kids = new Map<string, Child[]>();
  for (const slug of [...heads.keys()].sort()) {
    const [d, t, builds] = heads.get(slug)!;
    for (const b of builds) (kids.get(b) ?? kids.set(b, []).get(b)!).push([d, slug, t]);
  }
  // An article that changes a Conclusion says which in its byline, linked.
  const changes = (a: SiteArticle): string => {
    try {
      const c = articleMeta(a.markdown)?.conclusion as { id?: unknown; effect?: unknown } | undefined;
      const head = typeof c?.id === "string" ? heads.get(c.id) : undefined;
      return head && typeof c?.effect === "string" ? ` · ${esc(c.effect[0]!.toUpperCase() + c.effect.slice(1), false)} the conclusion <a href="#s/${esc(c.id as string, false)}">${esc(head[1], false)}</a>` : "";
    } catch {
      return "";
    }
  };
  // One malformed article is left out and logged; it never takes the site down.
  const out = articles.flatMap((a) => {
    try {
      const s = parseSynthesis(a, kids.get(a.slug) ?? []);
      const line = changes(a);
      if (line) s.body = s.body.replace("</p>", `${line}</p>`);
      return [s];
    } catch (err) {
      console.error(`skipped article: ${String(err)}`);
      return [];
    }
  });
  out.sort((x, y) => cmpTuple([y.fileDate, y.minutes, -(kindRule(y.kind)?.rank ?? 4), y.slug], [x.fileDate, x.minutes, -(kindRule(x.kind)?.rank ?? 4), x.slug]));
  return out;
}

export const publicSynth = (s: ParsedSynth): Synth => ({
  date: s.date, title: s.title, body: s.body, kind: s.kind, slug: s.slug, builds_on: s.builds_on,
});
