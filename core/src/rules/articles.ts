// Article rules: format the site needs, citations and links that keep the
// site connected, and who wrote what. Style (length, headline words, tone)
// is judged at review against articles.md, not here.

import { ARTICLE_KINDS, type Article, type Item } from "../types.ts";
import { kindRule } from "./kinds.ts";
import type { Errors } from "./errors.ts";
import { cleanLink } from "./urls.ts";

const cut = (s: string, n: number): string => [...s].slice(0, n).join("");

const SLUG = /^(\d{4}-\d{2}-\d{2})(?:-(\d{4}))?(?:-(.+))?$/;
const META = /<!-- agent-hacker (\{.*\}) -->/;
const SP_BULLET =
  /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}: (Continued in|Confirmed by|Contradicted by|Corrected:|Revised at the editor's request:)/;
// Every outside link markdown can make: inline [x](url "title"), autolink <url>, reference definition [x]: url.
const EXT_LINK = /\]\(\s*<?(https?:\/\/(?:[^\s()<>]|\([^\s()]*\))+)>?(?:\s+["'(][^)]*)?\)|<(https?:\/\/[^\s>]+)>|^ {0,3}\[[^\]]+\]:\s*<?(https?:\/\/[^\s>]+)/gm;
const SLUG_LINK = /\]\(#s\/([a-z0-9-]+)\)/g;

export interface SlugParts {
  date: string;
  hhmm: string | undefined;
  topic: string | undefined;
}

/** Split a slug into date, HHMM and topic. */
export function slugParts(slug: string): SlugParts | null {
  const m = SLUG.exec(slug);
  if (!m) return null;
  return { date: m[1]!, hhmm: m[2], topic: m[3] };
}

/** Title (first "# " line) of an article's markdown. */
export function articleTitle(markdown: string): string | null {
  const m = /^# (.+)$/m.exec(markdown);
  return m ? m[1]!.trim() : null;
}

/** Parsed meta line, or null when missing; throws on bad JSON. */
export function articleMeta(markdown: string): Record<string, unknown> | null {
  const m = META.exec(markdown);
  return m ? (JSON.parse(m[1]!) as Record<string, unknown>) : null;
}

const kindOf = (a: { markdown: string }): unknown => {
  try {
    return articleMeta(a.markdown)?.kind;
  } catch {
    return undefined;
  }
};

/** Is this the day's Highlights? */
export const isHighlights = (a: { markdown: string }): boolean => kindOf(a) === "Highlights";

/** A summary of the site's own live work (Highlights, a Conclusion): no receipt, and only filed links. */
export const isSummary = (a: { markdown: string }): boolean => kindOf(a) === "Highlights" || kindOf(a) === "Conclusion";

/** How a Conclusion stands, and how an article changes one. */
export const CONCLUSION_STATUS = ["hypothesis", "supported", "contested"] as const;
export const CONCLUSION_EFFECT = ["strengthens", "weakens", "extends", "contradicts"] as const;

const tupleGt = (a: [string, string], b: [string, string]) => (a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1]);

interface Parsed {
  meta: Record<string, unknown>;
  parts: SlugParts;
  text: string;
}

/**
 * Every article rule. `backgroundLinks` are external links an
 * article may cite without an item.
 */
export function checkArticles(
  articles: readonly Article[],
  items: readonly Item[],
  backgroundLinks: ReadonlySet<string>,
  e: Errors,
): void {
  const slugs = new Set<string>();
  const parsed = new Map<string, Parsed>();

  for (const a of articles) {
    const parts = slugParts(a.slug);
    if (!parts) {
      e.add("article.slug", `bad article slug ${a.slug}; want YYYY-MM-DD-HHMM[-topic] (legacy date-only ok)`, a.slug);
      continue;
    }
    const name = a.slug;
    if (parts.hhmm && (+parts.hhmm.slice(0, 2) > 23 || +parts.hhmm.slice(2) > 59))
      e.add("article.hhmm", `${name}: bad HHMM timestamp ${parts.hhmm}`, a.slug);
    if (slugs.has(a.slug)) e.add("article.duplicate", `duplicate article slug ${a.slug}`, a.slug);
    slugs.add(a.slug);

    const title = articleTitle(a.markdown);
    if (title === null) e.add("article.title_missing", `${name}: missing H1 headline`, a.slug);

    if (!META.test(a.markdown)) {
      e.add("article.meta_missing", `${name}: missing the <!-- agent-hacker {...} --> meta line`, a.slug);
      continue;
    }
    let meta: Record<string, unknown>;
    try {
      meta = articleMeta(a.markdown)!;
    } catch {
      e.add("article.meta_json", `${name}: bad agent-hacker meta JSON`, a.slug);
      continue;
    }
    // Shown as the line above the headline: plain text such as "Dec 21, 2026 · 2:30 PM ET".
    if (meta.date !== undefined && (typeof meta.date !== "string" || !/^[A-Za-z0-9 ,.:·-]{1,80}$/.test(meta.date)))
      e.add("article.meta_date", `${name}: meta date must be plain text like "Dec 21, 2026 · 2:30 PM ET"`, a.slug);
    const kind = meta.kind;
    const topic = parts.topic;
    const rule = kindRule(kind);
    if (!rule) {
      const k = JSON.stringify(kind ?? null);
      e.add("article.kind", `${name}: kind ${k} not ${ARTICLE_KINDS.join("/")}`, a.slug);
    } else if (!rule.slugOk(parts.hhmm, topic)) {
      e.add("article.kind_shape", rule.slugError(name), a.slug);
    }
    parsed.set(a.slug, { meta, parts, text: a.markdown });
    const heads = [...a.markdown.matchAll(/^## (.+)$/gm)].map((m) => m[1]!);
    if (heads.includes("Since published") && heads[heads.length - 1] !== "Since published")
      e.add("article.since_last", `${name}: Since published must be the last section`, a.slug);
  }

  const catalogKeys = new Set(items.map((r) => cleanLink(r.article_url)));
  const allowedKeys = new Set([...backgroundLinks].map(cleanLink));
  for (const [slug, { meta, parts, text }] of parsed) {
    const name = `article ${slug}`;
    const stamp: [string, string] = [parts.date, parts.hhmm ?? "9999"];
    for (const m of text.matchAll(SLUG_LINK))
      if (!slugs.has(m[1]!)) e.add("article.slug_link", `${name}: #s/${m[1]} link is not an article`, slug);
    for (const link of [...new Set([...text.matchAll(EXT_LINK)].map((m) => (m[1] ?? m[2] ?? m[3])!))].sort()) {
      const k = cleanLink(link);
      // Highlights and Conclusions summarize live work only: every outside link is a filed item.
      if (!catalogKeys.has(k) && (meta.kind === "Highlights" || meta.kind === "Conclusion" || !allowedKeys.has(k)))
        e.add("article.unfiled_link", `${name}: external link is neither a filed item nor an allowed background link: ${link}`, slug);
    }
    if (meta.kind === "Conclusion" && !(CONCLUSION_STATUS as readonly unknown[]).includes(meta.status))
      e.add("article.conclusion_status", `${name}: a Conclusion's meta status is ${CONCLUSION_STATUS.join(", ")}`, slug);
    // An article may name the one Conclusion it changes, and how: {"id": "<conclusion slug>", "effect": "extends"}.
    if (meta.conclusion !== undefined) {
      const c = meta.conclusion as { id?: unknown; effect?: unknown } | null;
      const target = typeof c?.id === "string" ? parsed.get(c.id) : undefined;
      if (meta.kind === "Conclusion" || meta.kind === "Highlights") e.add("article.conclusion_ref", `${name}: only an article names a conclusion it changes`, slug);
      else if (!target || target.meta.kind !== "Conclusion") e.add("article.conclusion_ref", `${name}: conclusion.id must be a Conclusion's slug`, slug);
      if (!(CONCLUSION_EFFECT as readonly unknown[]).includes(c?.effect))
        e.add("article.conclusion_effect", `${name}: conclusion.effect is ${CONCLUSION_EFFECT.join(", ")}`, slug);
    }
    const builds = meta.builds_on;
    const isNew = tupleGt(stamp, ["2026-12-15", "1132"]);
    if (builds === undefined && isNew)
      e.add("article.builds_on_missing", `${name}: new article must carry builds_on (empty list allowed for Updates)`, slug);
    if (builds !== undefined && builds !== null) {
      if (!Array.isArray(builds) || !builds.every((b) => typeof b === "string")) {
        e.add("article.builds_on_type", `${name}: builds_on must be a list of article slugs`, slug);
      } else {
        for (const b of builds as string[]) {
          if (!slugs.has(b)) e.add("article.builds_on_unknown", `${name}: builds_on unknown id ${b}`, slug);
          if (b === slug) e.add("article.builds_on_self", `${name}: builds_on must not include itself`, slug);
          const before = parsed.get(b)?.parts;
          if (before && b !== slug && !tupleGt(stamp, [before.date, before.hhmm ?? "9999"]))
            e.add("article.builds_on_later", `${name}: builds_on ${b} is not earlier than this article`, slug);
          // From 21 Dec 2026, 2:30 PM ET: each predecessor is linked in the story, where its connection is said.
          if (!text.includes(`(#s/${b})`) && tupleGt(stamp, ["2026-12-21", "1430"]))
            e.add("article.builds_on_unlinked", `${name}: builds_on ${b} is not linked in the article; say how this builds on [its title](#s/${b})`, slug);
        }
        if (new Set(builds).size !== builds.length) e.add("article.builds_on_dup", `${name}: builds_on has duplicates`, slug);
      }
    }
    const sec = /^## Since published\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(text);
    if (sec) {
      for (const line of sec[1]!.split(/\r\n|\r|\n/)) {
        if (!line.startsWith("- ")) continue;
        const bullet = line.slice(2).trim();
        if (!SP_BULLET.test(bullet))
          e.add(
            "article.since_bullet",
            `${name}: Since published bullet must start 'Mon D: Continued in|Confirmed by|Contradicted by|Corrected:|Revised at the editor's request:': ${cut(bullet, 70)}`,
            slug,
          );
        if (!bullet.includes("Revised at the editor's request:") && !/\]\((https:\/\/|#s\/)/.test(bullet))
          e.add("article.since_link", `${name}: Since published bullet needs a link: ${cut(bullet, 70)}`, slug);
      }
    }
  }
}
