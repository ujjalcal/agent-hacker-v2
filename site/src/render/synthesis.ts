// Article markdown -> the sanitized HTML body the pages show, with the
// "Continued in" links and the review line.

import { kindRule, slugParts, type Article } from "@agent-hacker/core";
import { inlineMd, sanitize } from "./markdown.ts";
import { cmpTuple, esc, MONTHS3 } from "./html.ts";

const SIGNATURE = /^(?:—\s*)?(?:Filed by\s+)?[a-z0-9][a-z0-9-]* \(specialization: [^)]+\), \d{4}-\d{2}-\d{2}$/;
const MON = MONTHS3.join("|");
const CONTINUED = new RegExp(`^- (?:${MON}) \\d{1,2}: Continued in `);
const CONTINUED_NOTE = new RegExp(`^- (?:${MON}) \\d{1,2}: Continued in \\[[^\\]]*\\]\\(#s/([^)]+)\\)(.*)$`);
const SP_DATE = new RegExp(`^- (${MON}) (\\d{1,2}):`);
const EXT_LINK = /\]\((https:\/\/[^)\s]+)\)/g;
const W = "[\\p{L}\\p{N}_]";

const strip = (s: string) => s.replace(/^\s+|\s+$/g, "");
const rstrip = (s: string) => s.replace(/\s+$/, "");
const isSig = (ln: string) => SIGNATURE.test(strip(ln));
const stripChars = (s: string, chars: string) => {
  let a = 0, b = s.length;
  while (a < b && chars.includes(s[a]!)) a++;
  while (b > a && chars.includes(s[b - 1]!)) b--;
  return s.slice(a, b);
};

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
  /** The meta line's one-sentence point. */
  point: string;
  links: string[];
  fileDate: string;
  minutes: number;
}

/** How an article's live version got there (GET /export `review`), when recorded. */
export interface Review {
  role: string;
  revision: number;
  direct: boolean;
}

/** An article as the site receives it; `review` is absent when no review was recorded. */
export type SiteArticle = Article & { review?: Review };

/** "Reviewed by the house agent · revision 3", linked to the article's history. */
export function reviewLine(slug: string, r: Review): string {
  const who = `${r.direct ? "Published" : "Reviewed"} by the ${esc(r.role, false)}`;
  return ` · <a href="/history/${slug}">${who}${r.revision > 1 ? ` · revision ${r.revision}` : ""}</a>`;
}

/** [date, slug, title] of an article that continues this one. */
type Child = [string, string, string];

/** spec #73: "Continued in" bullets come from builds_on, merged into ## Since published. */
export function withContinued(lines: string[], fileDate: string, children: readonly Child[]): string[] {
  const notes = new Map<string, string>();
  for (const ln of lines) {
    const mm = CONTINUED_NOTE.exec(rstrip(ln));
    if (mm && stripChars(mm[2]!, " .")) notes.set(mm[1]!, mm[2]!);
  }
  lines = lines.filter((ln) => !CONTINUED.test(rstrip(ln)));
  const gen = children.map(([d, s, t]) => `- ${MONTHS3[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}: Continued in [${t}](#s/${s})` + (notes.get(s) ?? "."));
  const start = lines.findIndex((ln) => rstrip(ln) === "## Since published");
  if (start < 0) {
    if (!gen.length) return lines;
    lines = [...lines];
    while (lines.length && !strip(lines[lines.length - 1]!)) lines.pop();
    const sig = lines.map((ln, i) => (isSig(ln) ? i : -1)).filter((i) => i >= 0);
    const at = sig.length ? sig[sig.length - 1]! : lines.length;
    return [...lines.slice(0, at), "## Since published", "", ...gen, "", ...lines.slice(at)];
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i]!.startsWith("## ") || isSig(lines[i]!)) {
      end = i;
      break;
    }
  }
  const section = lines.slice(start + 1, end);
  const body = section.filter((ln) => ln.startsWith("- "));
  const other = section.filter((ln) => strip(ln) && !ln.startsWith("- "));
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
  if (hhmm && (Number(hhmm.slice(0, 2)) > 23 || Number(hhmm.slice(2)) > 59)) throw new Error(`${a.slug}: bad HHMM timestamp ${hhmm}`);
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
    const line = rstrip(lines[i]!);
    i++;
    if (line.startsWith("```")) {
      const fence: string[] = [];
      while (i < lines.length && !lines[i]!.startsWith("```")) fence.push(lines[i++]!);
      i++;
      ensure()[1].push(["pre", fence.join("\n")]);
    } else if (line.startsWith("# ")) title = strip(line.slice(2));
    else if (line.startsWith("<!-- agent-hacker ")) meta = JSON.parse(line.slice("<!-- agent-hacker ".length, -" -->".length));
    else if (line.startsWith("## ")) blocks.push((cur = [strip(line.slice(3)), []]));
    else if (line.startsWith("- ")) ensure()[1].push(["li", strip(line.slice(2))]);
    else if (isSig(line)) continue;
    else if (strip(line)) ensure()[1].push(["p", strip(line)]);
  }
  if (!title || !meta || !blocks.length) throw new Error(`${a.slug}: need # title, agent-hacker meta comment, and bullets`);
  // ## Since published always renders last (stable)
  blocks.sort((x, y) => Number(x[0] === "Since published") - Number(y[0] === "Since published"));
  const point = typeof meta["point"] === "string" ? meta["point"] : "";
  const label = point.startsWith("Hypothesis:") ? "Hypothesis \u00b7 " : point.startsWith("Proposal:") ? "Proposal \u00b7 " : "";
  let metaText = String(meta["meta"]);
  metaText = metaText.replace(new RegExp(`(?<!${W})articles(?!${W})`, "gu"), "items");
  metaText = metaText.replace(new RegExp(`(?<!${W})article(?!${W})`, "gu"), "item");
  let metaHtml = esc(metaText, false);
  if (links.length) metaHtml = metaHtml.replace(/(Based on \d+ (?:cited )?items?)/, (m) => `<a href="/news?s=${a.slug}">${m}</a>`);
  const parts = [`<p class="synth-meta">${label}${metaHtml}${a.review ? reviewLine(a.slug, a.review) : ""}</p>`];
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
    date: String(meta["date"]),
    title,
    body: sanitize(parts.join("\n")),
    kind: String(meta["kind"]),
    slug: a.slug,
    builds_on: Array.isArray(meta["builds_on"]) ? (meta["builds_on"] as string[]) : [],
    point,
    links,
    fileDate: p.date,
    minutes: hhmm ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2)) : -1,
  };
}

const HEAD_META = /^<!-- agent-hacker (\{.*\}) -->$/m;

/** All articles rendered, newest first. */
export function loadSyntheses(articles: readonly SiteArticle[]): ParsedSynth[] {
  const heads = new Map<string, [string, string, string[]]>();
  for (const a of articles) {
    const p = slugParts(a.slug);
    if (!p) continue;
    const t = /^# (.+)$/m.exec(a.markdown);
    const mt = HEAD_META.exec(a.markdown);
    const builds = mt ? ((JSON.parse(mt[1]!) as { builds_on?: string[] }).builds_on ?? []) : [];
    heads.set(a.slug, [p.date, t ? strip(t[1]!) : a.slug, builds]);
  }
  const kids = new Map<string, Child[]>();
  for (const slug of [...heads.keys()].sort((x, y) => cmpTuple([x], [y]))) {
    const [d, t, builds] = heads.get(slug)!;
    for (const b of builds) (kids.get(b) ?? kids.set(b, []).get(b)!).push([d, slug, t]);
  }
  // One malformed article is left out and logged; it never takes the site down.
  const out = articles.flatMap((a) => {
    try {
      return [parseSynthesis(a, kids.get(a.slug) ?? [])];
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
