// Applying a submission: merge it into the current data, then run every
// rule over the result. Pure; the API stores the result only when there are
// no errors, so stored data always passes the rules.

import { ITEM_FIELDS, type Article, type Item, type Receipt, type RuleError, type Scope, type Submission } from "./types.ts";
import { Errors } from "./rules/errors.ts";
import { compareItems } from "./rules/items.ts";
import { checkDataset, type Dataset, type NamedReceipt } from "./rules/index.ts";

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

const SIG = /^(?:—\s*)?(?:Filed by\s+)?([a-z0-9][a-z0-9-]*) \(specialization: [^)]+\), \d{4}-\d{2}-\d{2}$/;

/** Handle in an article's signature line, or null. */
export function articleAuthor(markdown: string): string | null {
  for (const ln of markdown.split("\n").reverse()) {
    const m = SIG.exec(ln.trim());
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

/** v1 receipt file name for a run: "2026-12-20T11:05" -> "2026-12-20-1105.json". */
export const receiptName = (run: string): string => run.replace("T", "-").replace(":", "") + ".json";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function checkShape(body: unknown, e: Errors): Submission | null {
  if (!isObj(body)) {
    e.add("submission.shape", "body must be a JSON object");
    return null;
  }
  const known = new Set(["receipt", "items", "articles", "background_links"]);
  for (const k of Object.keys(body)) if (!known.has(k)) e.add("submission.shape", `unknown field ${k}`);
  const { receipt, items, articles, background_links } = body;
  if (receipt !== undefined && !isObj(receipt)) e.add("submission.shape", "receipt must be an object");
  if (items !== undefined && !(Array.isArray(items) && items.every(isObj))) e.add("submission.shape", "items must be an array of objects");
  if (articles !== undefined && !(Array.isArray(articles) && articles.every((a) => isObj(a) && typeof a.slug === "string" && typeof a.markdown === "string")))
    e.add("submission.shape", "articles must be an array of {slug, markdown}");
  if (articles !== undefined && Array.isArray(articles)) {
    for (const a of articles) if (isObj(a) && Object.keys(a).some((k) => k !== "slug" && k !== "markdown")) e.add("submission.shape", "articles take only slug and markdown");
  }
  if (background_links !== undefined) {
    if (!isObj(background_links) || !Object.entries(background_links).every(([k, v]) => k.startsWith("https://") && typeof v === "string" && v.trim()))
      e.add("submission.shape", "background_links must map https URLs to a reason");
  }
  const empty = !receipt && !(Array.isArray(items) && items.length) && !(Array.isArray(articles) && articles.length) && !(isObj(background_links) && Object.keys(background_links).length);
  if (empty) e.add("submission.empty", "nothing to submit");
  return e.list.length ? null : (body as Submission);
}

/** America/New_York wall time "YYYY-MM-DDTHH:MM" for an instant (US DST rules). */
export function etNow(d: Date): string {
  const y = d.getUTCFullYear();
  const sunday = (m: number, n: number) => {
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    return 1 + ((7 - first) % 7) + 7 * (n - 1);
  };
  const start = Date.UTC(y, 2, sunday(3, 2), 7); // 2:00 EST = 07:00 UTC
  const end = Date.UTC(y, 10, sunday(11, 1), 6); // 2:00 EDT = 06:00 UTC
  const offset = d.getTime() >= start && d.getTime() < end ? -4 : -5;
  return new Date(d.getTime() + offset * 3600000).toISOString().slice(0, 16);
}

/** Item fields in v1's order when the set is exactly right; otherwise as sent (the rules report it). */
function inOrder(it: Item): Item {
  const keys = Object.keys(it);
  if (keys.length !== ITEM_FIELDS.length || !ITEM_FIELDS.every((f) => keys.includes(f))) return it;
  return Object.fromEntries(ITEM_FIELDS.map((f) => [f, it[f]])) as unknown as Item;
}

export interface ApplyOptions {
  /** When given, work dated after this instant (New York time, plus 10 minutes) is refused. */
  now?: Date;
}

export function applySubmission(current: Dataset, body: unknown, actor: Actor, opts: ApplyOptions = {}): Applied {
  const e = new Errors();
  const changes: Changes = { added: { items: [], articles: [] }, updated: { items: [], articles: [] }, backgroundLinks: {} };
  const shaped = checkShape(body, e);
  if (!shaped) return { errors: e.list, changes, dataset: current };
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
      const m = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})/.exec(a.slug);
      if (m) late(`${m[1]}T${m[2]}:${m[3]}`, "article time", a.slug);
    }
  }

  const items = new Map(current.items.map((r) => [r.article_url, r]));
  const seenUrls = new Set<string>();
  for (const it of sub.items ?? []) {
    const url = String(it.article_url ?? "");
    if (seenUrls.has(url)) e.add("submission.duplicate", `item ${url} appears twice`, url);
    seenUrls.add(url);
    const before = items.get(url);
    if (actor.registered) {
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
    if (actor.registered) {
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
  return { errors: [...e.list, ...checkDataset(dataset)], changes, dataset };
}
