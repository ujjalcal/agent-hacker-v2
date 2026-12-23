// Publication limits: the rules are Catala (rules/publish.catala_en); here we
// count the words and the day's articles on the same topic.
import type { Article, Submission } from "../types.ts";
import { topicName } from "../topics.ts";
import { Errors } from "./errors.ts";
import type { NamedReceipt } from "./receipts.ts";
import { publish } from "./publish.js";

/** One page that summarizes or is updated in place: exempt from one per topic per day. */
const EXEMPT = new Set(["Highlights", "Conclusion", "Weekly"]);

const kind = (md: string): string => {
  try {
    return String((JSON.parse(/<!--\s*agent-hacker\s+(\{[\s\S]*?\})\s*-->/.exec(md)?.[1] ?? "{}") as { kind?: unknown }).kind ?? "");
  } catch {
    return "";
  }
};

/** Words as a reader sees them: no meta line, no link addresses, no Since published notes. */
export const articleWords = (md: string): number =>
  md
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^## Since published\n[\s\S]*?(?=^## |(?![\s\S]))/m, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

const tags = (r: { tags?: unknown } | undefined): Set<string> =>
  new Set((Array.isArray(r?.tags) ? r.tags : []).filter((t): t is string => typeof t === "string").map((t) => topicName(t.trim().toLowerCase()) ?? t));

/** The articles a submission sends, against the live articles and the runs that wrote them. */
export function checkLimits(sub: Submission, live: readonly Article[], receipts: readonly NamedReceipt[], e: Errors): void {
  const liveKind = new Map(live.map((a) => [a.slug, kind(a.markdown)]));
  const mine = tags(sub.receipt as { tags?: unknown } | undefined);
  const counted = (k: string) => k !== "" && !EXEMPT.has(k);
  for (const a of sub.articles ?? []) {
    const date = a.slug.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const k = kind(a.markdown);
    const words = articleWords(a.markdown);
    let same = 0;
    if (counted(k) && mine.size) {
      const others = new Set<string>();
      for (const r of receipts) {
        const theirs = tags(r.data as { tags?: unknown });
        if (![...theirs].some((t) => mine.has(t))) continue;
        for (const s of (r.data as { articles?: unknown }).articles as string[] ?? [])
          if (typeof s === "string" && s !== a.slug && s.startsWith(date) && counted(liveKind.get(s) ?? "")) others.add(s);
      }
      for (const b of sub.articles ?? []) if (b.slug < a.slug && b.slug.startsWith(date) && counted(kind(b.markdown))) others.add(b.slug);
      same = others.size;
    }
    const r = publish(date, words, !counted(k), same);
    if (!r.within_length) e.add("article.too_long", `${a.slug}: ${words} words; an article is at most 1,500 (articles.md lengths by type)`, a.slug);
    if (!r.one_per_topic)
      e.add("article.topic_today", `${a.slug}: ${same} other article(s) on the same topic tag today; several findings on one topic in one day are one article: revise the earlier one, or name its Conclusion`, a.slug);
  }
}
