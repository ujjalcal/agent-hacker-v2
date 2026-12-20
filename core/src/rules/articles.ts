// Article (synthesis) rules, ported from v1 scripts/check.py. Articles are
// kept as their full markdown source, exactly as v1 files hold them, so the
// rules read the same text v1 reads.

import type { Article, Item } from "../types.ts";
import type { Errors } from "./errors.ts";
import { cleanLink } from "./urls.ts";
import { pyRepr, pySlice, pySplit } from "./py.ts";

const SLUG = /^(\d{4}-\d{2}-\d{2})(?:-(\d{4}))?(?:-(.+))?$/;
const META = /<!-- agent-hacker (\{.*\}) -->/;
const KINDS = ["Update", "Deep dive", "Weekly", "Daily"];
const SP_BULLET =
  /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}: (Continued in|Confirmed by|Contradicted by|Corrected:|Revised at the editor's request:)/;
const EXT_LINK = /\]\((https:\/\/[^)\s]+)\)/g;
const SLUG_LINK = /\]\(#s\/([a-z0-9-]+)\)/g;

export interface SlugParts {
  date: string;
  hhmm: string | undefined;
  topic: string | undefined;
}

/** Split a slug into date, HHMM and topic, as v1 does with filenames. */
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

/** External links before "## Since published": the evidence an article cites. */
export function evidenceLinks(markdown: string): string[] {
  const head = markdown.split("## Since published")[0] ?? "";
  return [...head.matchAll(EXT_LINK)].map((m) => m[1]!);
}

/** Item URLs an article cites, in order, unique (v1 build.citations). */
export function citedUrls(markdown: string, items: readonly Item[]): string[] {
  const byKey = new Map(items.map((r) => [cleanLink(r.article_url), r.article_url]));
  const out: string[] = [];
  for (const link of evidenceLinks(markdown)) {
    const u = byKey.get(cleanLink(link));
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
}

const tupleGt = (a: [string, string], b: [string, string]) => (a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1]);

function wordCount(s: string): number {
  return pySplit(s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replaceAll("==", "")).length;
}

function stripForCount(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, "").replace(/```mermaid[\s\S]*?```/g, "");
}

interface Parsed {
  meta: Record<string, unknown>;
  parts: SlugParts;
  text: string;
}

/**
 * Every rule v1 applies to articles. `backgroundLinks` are external links an
 * article may cite without an item (v1 data/background_links.json keys).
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
    if (slugs.has(a.slug)) e.add("article.duplicate", `duplicate synthesis slug ${a.slug}`, a.slug);
    slugs.add(a.slug);

    const title = articleTitle(a.markdown);
    if (title === null) e.add("article.title_missing", `${name}: missing H1 headline`, a.slug);
    else {
      const words = pySplit(title.replace(/\?+$/, ""));
      if (words.length < 2 || words.length > 6)
        e.add("article.title_words", `${name}: headline ${pyRepr(title)} is ${words.length} words; want 2-6 simple words`, a.slug);
      if (/[.;:]/.test(title))
        e.add("article.title_punct", `${name}: headline ${pyRepr(title)} has sentence punctuation; use simple words only`, a.slug);
    }

    if (!META.test(a.markdown)) continue;
    let meta: Record<string, unknown>;
    try {
      meta = articleMeta(a.markdown)!;
    } catch {
      e.add("article.meta_json", `${name}: bad agent-hacker meta JSON`, a.slug);
      continue;
    }
    const kind = meta.kind;
    const topic = parts.topic;
    if ("order" in meta) e.add("article.order_field", `${name}: legacy order field removed; sort is date+HHMM+kind`, a.slug);
    if (typeof kind !== "string" || !KINDS.includes(kind)) {
      const k = typeof kind === "string" ? pyRepr(kind) : kind === undefined ? "None" : JSON.stringify(kind);
      e.add("article.kind", `${name}: kind ${k} not Update/Deep dive/Weekly/Daily`, a.slug);
    } else if (kind === "Update" && (!parts.hhmm || topic)) {
      e.add("article.kind_shape", `${name}: Update must be -HHMM with no topic`, a.slug);
    } else if (kind === "Deep dive" && !topic) {
      e.add("article.kind_shape", `${name}: Deep dive must carry a -TOPIC suffix`, a.slug);
    } else if (kind === "Weekly" && parts.hhmm) {
      e.add("article.kind_shape", `${name}: Weekly must not be timestamped`, a.slug);
    } else if (kind === "Daily" && (parts.hhmm || topic)) {
      e.add("article.kind_shape", `${name}: Daily is legacy date-only, never new`, a.slug);
    }
    if ((parts.hhmm || topic?.toUpperCase() === "WEEKLY") && !meta.point)
      e.add("article.point", `${name}: new synthesis must carry a one-sentence point`, a.slug);
    parsed.set(a.slug, { meta, parts, text: a.markdown });
    const heads = [...a.markdown.matchAll(/^## (.+)$/gm)].map((m) => m[1]!);
    if (heads.includes("See also"))
      e.add(
        "article.see_also",
        `${name}: See also retired (spec v12 #43); use builds_on + opening links, and ## Since published on the earlier synthesis`,
        a.slug,
      );
    if (heads.includes("Since published") && heads[heads.length - 1] !== "Since published")
      e.add("article.since_last", `${name}: Since published must be the last section`, a.slug);
  }

  const catalogKeys = new Set(items.map((r) => cleanLink(r.article_url)));
  for (const [slug, { meta, parts, text }] of parsed) {
    const name = `synthesis ${slug}`;
    const stamp: [string, string] = [parts.date, parts.hhmm ?? "9999"];
    for (const m of text.matchAll(SLUG_LINK))
      if (!slugs.has(m[1]!)) e.add("article.slug_link", `${name}: #s/${m[1]} link has no synthesis`, slug);
    for (const link of [...new Set([...text.matchAll(EXT_LINK)].map((m) => m[1]!))].sort()) {
      const k = cleanLink(link);
      if (!catalogKeys.has(k) && !backgroundLinks.has(k))
        e.add("article.unfiled_link", `${name}: external link not filed and not on BACKGROUND_LINKS (spec #59): ${link}`, slug);
    }
    const builds = meta.builds_on;
    const isNew = tupleGt(stamp, ["2026-12-15", "1132"]);
    if (builds === undefined && isNew)
      e.add("article.builds_on_missing", `${name}: new synthesis must carry builds_on (empty list allowed for Updates)`, slug);
    if (builds !== undefined && builds !== null) {
      if (!Array.isArray(builds) || !builds.every((b) => typeof b === "string")) {
        e.add("article.builds_on_type", `${name}: builds_on must be a list of synthesis ids`, slug);
      } else {
        for (const b of builds as string[]) {
          if (!slugs.has(b)) e.add("article.builds_on_unknown", `${name}: builds_on unknown id ${b}`, slug);
          if (b === slug) e.add("article.builds_on_self", `${name}: builds_on must not include itself`, slug);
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
            `${name}: Since published bullet must start 'Mon D: Continued in|Confirmed by|Contradicted by|Corrected:|Revised at the editor's request:': ${pySlice(bullet, 70)}`,
            slug,
          );
        if (!bullet.includes("Revised at the editor's request:") && !/\]\((https:\/\/|#s\/)/.test(bullet))
          e.add("article.since_link", `${name}: Since published bullet needs a link: ${pySlice(bullet, 70)}`, slug);
      }
    }
    const metaText = typeof meta.meta === "string" ? meta.meta : "";
    if (/rotated|folded in|\bthin\b|\brun\b|angle|lane/i.test(metaText))
      e.add(
        "article.meta_notes",
        `${name}: meta carries run notes (spec #57): ${pyRepr(pySlice(metaText, 80))}; meta is 'Based on N items' plus an optional plain topic phrase`,
        slug,
      );
    if (tupleGt(stamp, ["2026-12-16", "1050"])) {
      for (const block of stripForCount(text).split(/\n\s*\n/)) {
        const b = block.trim();
        if (!b || b.startsWith("#") || b.startsWith("Filed by") || b === "---") continue;
        const lines = b.split(/\r\n|\r|\n/);
        if (lines.some((ln) => ln.startsWith("- "))) {
          const units: string[] = [];
          for (const ln of lines) {
            if (ln.startsWith("- ")) units.push(ln.slice(2));
            else if (units.length) units[units.length - 1] += " " + ln.trim();
          }
          for (const u of units) {
            const n = wordCount(u);
            if (n > 45) e.add("article.bullet_words", `${name}: bullet ${n} words > 45 (spec #55): ${pySlice(u, 70)}`, slug);
          }
        } else {
          const n = wordCount(b);
          if (n > 70) e.add("article.paragraph_words", `${name}: paragraph ${n} words > 70 (spec #55): ${pySlice(b, 70)}`, slug);
        }
      }
    }
    if (meta.kind === "Deep dive" && tupleGt(stamp, ["2026-12-16", "1418"])) {
      const body = stripForCount(text)
        .replace(/^# .*$/gm, "")
        .replace(/^Filed by .*$/gm, "")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
      const n = pySplit(body.replaceAll("==", "")).length;
      if (n > 1500) e.add("article.deep_dive_words", `${name}: Deep dive ${n} words > 1500 (spec #62)`, slug);
    }
    if (typeof meta.point === "string" && meta.point.startsWith("Proposal:")) {
      const opening = pySlice(text, 3000).toLowerCase();
      if (!opening.includes("observed") || !opening.includes("composed"))
        e.add("article.proposal_opening", `${name}: Proposal point but opening does not separate observed from composed (spec #62)`, slug);
    }
  }

  // "Based on N items" must equal the items linked in the body
  for (const [slug, { meta, text }] of parsed) {
    const kind = meta.kind;
    const metaText = typeof meta.meta === "string" ? meta.meta : "";
    const citedN = citedUrls(text, items).length;
    const mm =
      kind === "Weekly"
        ? /^Based on (\d+) cited items? · (\d+) filed that week(?: · .+)?$/.exec(metaText)
        : kind === "Daily"
          ? /^Based on (\d+) cited items? · (\d+) (?:signal items? filed that day|filed in that period)(?: · .+)?$/.exec(metaText)
          : /^Based on (\d+) items?(?: · .+)?$/.exec(metaText);
    if (!mm) {
      e.add(
        "article.meta_count_shape",
        `synthesis ${slug}: meta must state cited count ('Based on N items', Weekly/Daily 'Based on N cited items · P filed ...'): ${pyRepr(pySlice(metaText, 80))}`,
        slug,
      );
      continue;
    }
    if (+mm[1]! !== citedN)
      e.add(
        "article.meta_count",
        `synthesis ${slug}: meta cited ${mm[1]} != ${citedN} catalog rows linked in body (/news?s=${slug} count)`,
        slug,
      );
    if (kind === "Weekly" || kind === "Daily") {
      const periodN = +mm[2]!;
      if (periodN < citedN) e.add("article.meta_period", `synthesis ${slug}: meta period count ${periodN} < cited ${citedN}`, slug);
    }
  }
}
