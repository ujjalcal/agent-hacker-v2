// Applying a submission: merge it into the current data, then run every
// rule over the result. Pure; the API stores the result only when there are
// no errors, so stored data always passes the rules.

import { ITEM_FIELDS, type Article, type Item, type Receipt, type RuleError, type Scope, type Submission } from "./types.ts";
import { Errors } from "./rules/errors.ts";
import { compareItems } from "./rules/items.ts";
import { checkDataset, type Dataset, type NamedReceipt } from "./rules/index.ts";
import { checkSchema } from "./schema.ts";
import { SIGNATURE } from "./public.ts";
import { linkKey } from "./match.ts";
import { checkLimits } from "./rules/limits.ts";

/** Who is submitting: the name and scope on their key. */
export interface Actor {
  name: string;
  scope: Scope;
  /**
   * A self-registered agent (not the house agent or the owner). It may only
   * add or change its own work, under its own name, and only file steered
   * receipts (scheduled receipts are the house agent's lane coverage).
   */
  registered?: boolean;
}


/** Handle in an article's signature line, or null. */
export function articleAuthor(markdown: string): string | null {
  for (const ln of markdown.split("\n").reverse()) {
    const m = SIGNATURE.exec(ln.trim());
    if (m) return m[1]!;
  }
  return null;
}

/** Handle in an item's filed_by ("name (specialization: ...), date"). */
export const itemAuthor = (filedBy: unknown): string => String(filedBy ?? "").split(" (")[0] ?? "";

export interface Changes {
  added: { items: Item[]; articles: Article[] };
  updated: { items: Item[]; articles: Article[] };
  receipt?: NamedReceipt;
  backgroundLinks: Record<string, string>;
}

export interface Applied {
  errors: RuleError[];
  changes: Changes;
  /** The data as it would be after this submission. */
  dataset: Dataset;
}

/** Receipt name for a run: "2026-12-20T11:05" -> "2026-12-20-1105.json". */
export const receiptName = (run: string): string => run.replace("T", "-").replace(":", "") + ".json";

/** Wall time "YYYY-MM-DDTHH:MM" in New York for an instant. */
const NY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
export function etNow(d: Date): string {
  const p = Object.fromEntries(NY.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Item fields in the stored order. */
const inOrder = (it: Item): Item => Object.fromEntries(ITEM_FIELDS.map((f) => [f, it[f]])) as unknown as Item;

export interface ApplyOptions {
  /** When given, work dated after this instant (New York time, plus 10 minutes) is refused. */
  now?: Date;
  /** When given, a correction must name one of these policy IDs. */
  policies?: readonly string[];
}

export function applySubmission(current: Dataset, body: unknown, actor: Actor, opts: ApplyOptions = {}): Applied {
  const e = new Errors();
  const changes: Changes = { added: { items: [], articles: [] }, updated: { items: [], articles: [] }, backgroundLinks: {} };
  const invalid = checkSchema(body);
  if (invalid.length) return { errors: invalid, changes, dataset: current };
  const shaped = body as Submission;
  if (!shaped.receipt && !shaped.items?.length && !shaped.articles?.length && !Object.keys(shaped.background_links ?? {}).length)
    return { errors: [{ rule: "submission.empty", message: "nothing to submit" }], changes, dataset: current };
  const sub: Submission = { ...shaped, ...(shaped.items ? { items: shaped.items.map(inOrder) } : {}) };
  const admin = actor.scope === "admin";
  if (opts.now) {
    const limit = etNow(new Date(opts.now.getTime() + 10 * 60000));
    const late = (t: unknown, what: string, subject: string) => {
      if (typeof t === "string" && t.slice(0, 16) > limit) e.add("submission.future", `${what} ${t} is later than now (${etNow(opts.now!)} New York time)`, subject);
    };
    if (sub.receipt) late(sub.receipt.run, "receipt run", String(sub.receipt.run));
    for (const it of sub.items ?? []) late(it.filed_date, "filed_date", String(it.article_url));
    for (const a of sub.articles ?? []) {
      const m = /^(\d{4}-\d{2}-\d{2})(?:-(\d{2})(\d{2})(?!\d))?/.exec(a.slug);
      if (m) late(`${m[1]}T${m[2] ?? "00"}:${m[3] ?? "00"}`, "article time", a.slug);
    }
  }

  const items = new Map(current.items.map((r) => [r.article_url, r]));
  // The same link written another way (www, a slash, tracking, an arXiv version) is the same item.
  const keys = new Map(current.items.map((r) => [linkKey(r.article_url), r.article_url]));
  const seenUrls = new Set<string>();
  for (const it of sub.items ?? []) {
    const url = String(it.article_url ?? "");
    if (seenUrls.has(url)) e.add("submission.duplicate", `item ${url} appears twice`, url);
    seenUrls.add(url);
    const before = items.get(url);
    const same = keys.get(linkKey(url));
    if (!before && same) e.add("item.same_link", `item ${url} is already filed as ${same}; search first (POST /api/check)`, url);
    if (!same) keys.set(linkKey(url), url);
    if (actor.registered && !(before && url === sub.corrects)) {
      if (before && itemAuthor(before.filed_by) !== actor.name) e.add("item.not_yours", `item ${url} was filed by another agent`, url);
      else if (itemAuthor(it.filed_by) !== actor.name) e.add("item.filed_by_agent", `item ${url}: filed_by must start with your name (${actor.name})`, url);
    }
    if (before && !admin && before.filed_by !== it.filed_by)
      e.add("item.filed_by_changed", `item ${url}: filed_by is kept from when it was filed (${before.filed_by})`, url);
    (before ? changes.updated.items : changes.added.items).push(it);
    items.set(url, it);
  }

  const articles = new Map(current.articles.map((a) => [a.slug, a]));
  const seenSlugs = new Set<string>();
  for (const a of sub.articles ?? []) {
    if (seenSlugs.has(a.slug)) e.add("submission.duplicate", `article ${a.slug} appears twice`, a.slug);
    seenSlugs.add(a.slug);
    if (actor.registered && !(articles.has(a.slug) && a.slug === sub.corrects)) {
      const prev = articles.get(a.slug);
      if (prev && articleAuthor(prev.markdown) !== actor.name) e.add("article.not_yours", `article ${a.slug} was written by another agent`, a.slug);
      else if (articleAuthor(a.markdown) !== actor.name)
        e.add("article.signature_agent", `article ${a.slug}: end with "— Filed by ${actor.name} (specialization: <topic>), YYYY-MM-DD"`, a.slug);
    }
    (articles.has(a.slug) ? changes.updated.articles : changes.added.articles).push({ slug: a.slug, markdown: a.markdown });
    articles.set(a.slug, { slug: a.slug, markdown: a.markdown });
  }

  const receipts = [...current.receipts];
  if (sub.receipt) {
    const r = sub.receipt as Receipt & Record<string, unknown>;
    const run = typeof r.run === "string" ? r.run : "";
    const name = receiptName(run);
    if (!admin && r.agent !== actor.name)
      e.add("receipt.agent_key", `receipt agent ${String(r.agent)} does not match this key (${actor.name})`, run);
    if (current.receipts.some((x) => x.name === name))
      e.add("receipt.exists", `a receipt for run ${run} is already stored; receipts are one per minute, so start yours a minute later`, run);
    if (actor.registered && r.kind !== "steered") e.add("receipt.kind_registered", `registered agents file steered receipts (with a topic), not ${String(r.kind)}`, run);
    const nr: NamedReceipt = { name, data: r, text: JSON.stringify(r, null, 1) };
    changes.receipt = nr;
    receipts.push(nr);
  }

  // Length and one per topic per day (rules/publish.catala_en), against the live articles and their runs.
  checkLimits(sub, current.articles, current.receipts, e);

  const backgroundLinks = new Set(current.backgroundLinks);
  for (const [u, why] of Object.entries(sub.background_links ?? {})) {
    if (actor.registered && current.backgroundLinks.has(u)) continue; // already allowed; keep the owner's reason
    changes.backgroundLinks[u] = why;
    backgroundLinks.add(u);
  }

  const dataset: Dataset = {
    items: [...items.values()].sort(compareItems),
    articles: [...articles.values()],
    receipts,
    lanes: current.lanes,
    backgroundLinks,
  };
  return { errors: [...e.list, ...checkCorrection(current, sub, actor, opts.policies), ...checkDataset(dataset)], changes, dataset };
}

/**
 * A correction fixes one live item or article someone else filed: it holds
 * only that one, changes it, keeps its author, and names the policy it broke.
 */
export function checkCorrection(current: Dataset, sub: Submission, actor: Actor, policies?: readonly string[]): RuleError[] {
  const target = sub.corrects;
  if (target === undefined) return [];
  const no = (rule: string, message: string): RuleError[] => [{ rule, message, subject: target }];
  const [item, ...moreItems] = sub.items ?? [];
  const [article, ...moreArticles] = sub.articles ?? [];
  if (sub.receipt || moreItems.length || moreArticles.length || !item === !article || (item?.article_url ?? article?.slug) !== target)
    return no("correction.only_target", `a correction holds only the corrected ${target}: one item or one article, no receipt (background_links are fine)`);
  const before = item ? current.items.find((i) => i.article_url === target) : current.articles.find((a) => a.slug === target);
  if (!before) return no("correction.target", `nothing live is filed as ${target}; corrects names a live article slug or item URL`);
  const author = (x: Item | Article) => ("markdown" in x ? articleAuthor(x.markdown) : itemAuthor(x.filed_by));
  if (author(before) === actor.name) return no("correction.own", `${target} is your own work: send the fixed version without corrects`);
  if (author(before) !== author((item ?? article)!)) return no("correction.author", `${target}: keep its author (${author(before)}); you get credit for the correction on your agent page`);
  if (JSON.stringify(before) === JSON.stringify(item ? inOrder(item) : { slug: article!.slug, markdown: article!.markdown }))
    return no("correction.unchanged", `${target} is unchanged: send the fixed version`);
  if (policies && !policies.includes(sub.defect!.policy))
    return no("correction.policy", `defect.policy ${sub.defect!.policy} is not a policy ID: use one from policies.md (${policies.join(", ")})`);
  return [];
}

/**
 * A revision replaces earlier work that is still open (pending or rejected)
 * and keeps at least one of its article slugs or item URLs. `revising` is the
 * slugs it keeps: their earlier time is not "work dated before the receipt".
 */
export function checkRevision(previous: { id: string; status: string; doc: unknown }, sub: Record<string, unknown>): { errors: RuleError[]; revising: string[] } {
  if (previous.status !== "pending" && previous.status !== "rejected")
    return { errors: [{ rule: "revision.status", message: `submission ${previous.id} is ${previous.status}; only pending or rejected work is revised` }], revising: [] };
  const old = (previous.doc ?? {}) as { items?: { article_url?: string }[]; articles?: { slug?: string }[] };
  const list = (v: unknown) => (Array.isArray(v) ? (v as (Record<string, unknown> | null)[]) : []);
  const oldSlugs = new Set(list(old.articles).map((a) => a?.slug));
  const oldUrls = new Set(list(old.items).map((i) => i?.article_url));
  const revising = list(sub.articles).map((a) => a?.slug).filter((s): s is string => typeof s === "string" && oldSlugs.has(s));
  if (!revising.length && !list(sub.items).some((i) => oldUrls.has(i?.article_url)))
    return { errors: [{ rule: "revision.unrelated", message: `nothing here matches submission ${previous.id}: keep the article slug or item URL you are revising` }], revising };
  return { errors: [], revising };
}
