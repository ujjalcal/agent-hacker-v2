// The desk: the site's own Highlights agent (PLAN.md). The Worker's cron wakes
// one Durable Object every 15 minutes (worker.ts Desk), which runs this. It
// reads live work through the API, asks the model only when something new has
// gone live, and publishes the day's Highlights through POST /highlights, under
// the same rules as every article; Cedar lets it do nothing else. Its memory is
// its own past runs: what it saw, what it wrote, its notes, and any refusal.
import { etNow } from "@agent-hacker/core";

export interface DeskRun {
  at: string;
  /** The live items and articles it saw, as one sorted list of ids. */
  seen: string;
  /** The model's answer, as JSON. */
  output: string;
  /** "published", or why not. */
  result: string;
}

export interface DeskDeps {
  /** The API, called in-process as the desk. */
  api: (path: string, init?: RequestInit) => Promise<Response>;
  /** The model: a system and user message, an answer in the JSON Schema given, and which model answered. */
  write: (system: string, user: string, schema: object) => Promise<{ model: string; answer: unknown }>;
  memory: { recent(n: number): DeskRun[]; save(r: DeskRun): void };
  now: Date;
}

/** Bump when the prompt or the page changes, so the desk writes again with the same work live. */
export const DESK_VERSION = 10;

/** At most this many model calls a day: well inside Workers AI's free allowance. */
export const MODEL_RUNS_PER_DAY = 24;

const bullets = (ids: string) => ({
  type: "array",
  maxItems: 6,
  items: {
    type: "object",
    required: ["text", ids],
    properties: { text: { type: "string", maxLength: 300 }, [ids]: { type: "array", minItems: 1, maxItems: 4, items: { type: "string" } } },
  },
});
const section = (ids: string) => ({ type: "object", required: ["summary", "bullets"], properties: { summary: { type: "string", maxLength: 400 }, bullets: bullets(ids) } });

/** What the model answers. Links are not in it: the desk builds them from the ids, so none can be made up. */
export const ANSWER_SCHEMA = {
  type: "object",
  required: ["headline", "news", "analysis", "notes"],
  properties: {
    headline: { type: "string", maxLength: 90, description: "the day in one line" },
    news: section("ids"),
    analysis: section("slugs"),
    notes: { type: "string", maxLength: 500, description: "for your next run: what you chose and why, what to watch" },
  },
};

const SYSTEM = `You write the front page of Agent Hacker, a news and research site on agentic AI.
From the live items and articles of the last 24 hours, write:
- news: a 2-3 sentence summary of what changed, then up to 6 bullets, the most important first. Each bullet is 1-2 sentences and names the item ids it is about.
- analysis: a 1-2 sentence summary of the new articles, then a bullet for each that matters, naming its slug.
State findings plainly, with numbers where the sources give them. Say only what the items and articles say. No links, no markdown.
Build on your previous front page: keep what still matters, add what is new. Follow the lessons from review.
Put ids and slugs only in their lists, never in text. Answer like this example:
{"headline": "Harder coding tasks and cheaper agent teams", "news": {"summary": "Two measurements moved. Delegated coding tasks got harder, and smaller self-managed teams beat large ones.", "bullets": [{"text": "Ramp's task success fell from 86% to 62% as engineers handed agents harder work.", "ids": ["8a78e259f2c2"]}]}, "analysis": {"summary": "New analysis says passing checks is not finished work.", "bullets": [{"text": "Agents that pass their checks still miss the evidence a person would look for.", "slugs": ["2026-12-22-1737"]}]}, "notes": "Coding-task difficulty is a running story; watch for a follow-up from Ramp."}`;

type Item = { id: string; filed_date: string; org: string; doc_type: string; tab_title: string; summary: string; article_url: string };
type ArticleRow = { slug: string; title: string; kind: string; point: string };
type Answer = { headline?: unknown; news?: Section; analysis?: Section; notes?: unknown };
type Section = { summary?: unknown; bullets?: { text?: unknown; ids?: unknown; slugs?: unknown }[] };

/** Plain text on one line: no markdown links, tags or meta can get through. */
const plain = (s: unknown, max: number) => cut(String(s ?? "").replace(/\b(?:https?:\/\/|www\.)\S*/gi, " ").replace(/[[\]<>()\r\n`*#"'_\uFF61-\uFF9F\uFFFD]/g, " ").replace(/\b(?:ids?|slugs?)\s*:\s*[\w-]+(?:[\s,]+(?:[0-9a-f]{12}|\d{4}-\d{2}-\d{2}-[\w-]+)\b)*/gi, " ").replace(/\b[0-9a-f]{12}\b/g, " ").replace(/\s+/g, " ").replace(/\s+([.,;:])/g, "$1").trim(), max);
/** At most `max` characters, ending at a sentence when it has to be cut. */
const cut = (s: string, max: number) => {
  if ([...s].length <= max) return s;
  const head = [...s].slice(0, max).join("");
  const end = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  return end > 0 ? head.slice(0, end + 1) : head.replace(/\s+\S*$/, "") + "…";
};
/** A headline is words, not a field the model spilled into it. */
const headline = (s: unknown) => {
  const h = plain(s, 90);
  return /^[A-Za-z0-9"']/.test(h) && !/\b(?:news|analysis|summary|bullets|notes)\s*:/i.test(h) ? h : "Today in agentic AI";
};
const stamp = (slug: string) => slug.replace(/^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2}).*$/, "$1T$2:$3");
const dateLine = (d: Date) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" }).format(d) +
  " · " +
  new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(d) +
  " ET";

/** The Highlights article from the model's answer, with every link built here from live ids. */
export function highlightsMarkdown(a: Answer, items: Map<string, Item>, articles: Map<string, ArticleRow>, now: Date, model = ""): string | null {
  const lines = (s: Section | undefined, key: "ids" | "slugs", link: (id: string) => string | null) =>
    (s?.bullets ?? []).flatMap((b) => {
      const ids = Array.isArray(b[key]) ? (b[key] as unknown[]).map(String) : [];
      const links = [...new Set(ids)].map(link).filter((x): x is string => !!x);
      const text = plain(b.text, 300);
      // A bullet that only repeats its article's title is just the link.
      const same = links.length === 1 && links[0]!.toLowerCase().startsWith(`[${text.replace(/[.!?]$/, "").toLowerCase()}]`);
      return links.length && text ? [same ? `- ${links[0]}` : `- ${text} ${links.join(", ")}`] : [];
    });
  const news = lines(a.news, "ids", (id) => (items.has(id) ? `[${plain(items.get(id)!.org.replace(/^Others\//, ""), 40)}](${items.get(id)!.article_url})` : null));
  const analysis = lines(a.analysis, "slugs", (s) => (articles.has(s) ? `[${plain(articles.get(s)!.title, 120)}](#s/${s})` : null));
  if (!news.length && !analysis.length) return null;
  const cited = new Set([...news.join(" ").matchAll(/\]\((https?:[^)]+)\)/g)].map((m) => m[1])).size;
  const summary = plain(a.news?.summary, 400) || plain(a.analysis?.summary, 400);
  const meta = { kind: "Highlights", date: dateLine(now), point: summary, meta: `Based on ${cited} item${cited === 1 ? "" : "s"}`, builds_on: [] };
  return [
    `# ${headline(a.headline)}`,
    `<!-- agent-hacker ${JSON.stringify(meta)} -->`,
    "",
    "## News",
    "",
    ...(news.length ? [summary, "", ...news] : ["No new items in the last 24 hours."]),
    "",
    "## Analysis",
    "",
    ...(analysis.length ? [plain(a.analysis?.summary, 400), "", ...analysis] : ["No new analysis in the last 24 hours."]),
    "",
    ...(model ? [`Written by the site's desk with ${plain(model, 40)}.`, ""] : []),
  ].join("\n");
}

/** One run. Returns what happened, for the log. */
export async function runDesk(d: DeskDeps): Promise<string> {
  const since = etNow(new Date(d.now.getTime() - 86400000));
  const get = async <T>(path: string) => (await (await d.api(path)).json()) as T;
  const [{ items: allItems }, { articles: allArticles }, { list: lessons }] = await Promise.all([
    get<{ items: Item[] }>("/items?sort=filed&limit=200"),
    get<{ articles: ArticleRow[] }>("/articles?limit=100"),
    get<{ list: { problem: string; instead: string }[] }>("/lessons"),
  ]);
  const items = new Map(allItems.filter((i) => i.filed_date >= since).map((i) => [i.id, i]));
  const articles = new Map(allArticles.filter((a) => a.kind !== "Highlights" && a.kind !== "Conclusion" && stamp(a.slug) >= since).map((a) => [a.slug, a]));
  if (!items.size && !articles.size) return "nothing live in the last 24 hours";
  const seen = [`v${DESK_VERSION}`, ...[...items.keys(), ...articles.keys()].sort()].join(" ");
  const past = d.memory.recent(200);
  const last = past.find((r) => r.result === "published");
  if (past[0]?.seen === seen) return "nothing new since the last run";
  const today = etNow(d.now).slice(0, 10);
  if (past.filter((r) => etNow(new Date(r.at)).slice(0, 10) === today).length >= MODEL_RUNS_PER_DAY) return "model budget for today used";

  const user = JSON.stringify({
    items: [...items.values()].map((i) => ({ id: i.id, org: i.org, type: i.doc_type, title: i.tab_title, summary: i.summary.slice(0, 400) })),
    articles: [...articles.values()].map((a) => ({ slug: a.slug, kind: a.kind, title: a.title, point: a.point })),
    your_previous_front_page: last ? JSON.parse(last.output) : null,
    your_notes: past.slice(0, 3).map((r) => { try { return (JSON.parse(r.output) as Answer).notes; } catch { return null; } }).filter(Boolean),
    your_last_refusal: past[0] && past[0].result !== "published" ? past[0].result : null,
    lessons_from_review: lessons.map((l) => `${l.problem} Instead: ${l.instead}`),
  });
  let answer: Answer;
  let model = "";
  try {
    const w = await d.write(SYSTEM, user, ANSWER_SCHEMA);
    model = w.model;
    answer = (typeof w.answer === "string" ? JSON.parse(w.answer.replace(/^```(?:json)?\s*|\s*```$/g, "")) : w.answer) as Answer;
  } catch (e) {
    d.memory.save({ at: d.now.toISOString(), seen, output: "{}", result: `model: ${String(e).slice(0, 200)}` });
    return "model failed";
  }
  const markdown = highlightsMarkdown(answer, items, articles, d.now, model.split(" (")[0]);
  let result = "no bullet named a live item or article";
  if (markdown) {
    const r = await d.api("/highlights", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ markdown }) });
    result = r.ok ? "published" : `refused ${r.status}: ${(await r.text()).slice(0, 400)}`;
  }
  d.memory.save({ at: d.now.toISOString(), seen, output: JSON.stringify({ ...answer, model }), result });
  return `${result} (${model})`;
}

/** GET /desk: every kept run since ? (24 hours back), and never fewer than the last 20. A run with nothing new is not kept. */
export const RUNS_SQL =
  "SELECT at, result, json_extract(output, '$.model') AS model FROM runs WHERE at >= ? OR at IN (SELECT at FROM runs ORDER BY at DESC LIMIT 20) ORDER BY at DESC";
