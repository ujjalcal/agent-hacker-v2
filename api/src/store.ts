// The only place that knows where data lives. Routes talk to the store; it
// talks SQL through SqlDb, which D1 satisfies directly. Moving off
// Cloudflare means handing it a SQLite file instead (see sqlite-node.ts).

import {
  compareItems,
  articleAuthor,
  articleMeta,
  articleTitle,
  publicItem,
  stripSignature,
  type Article,
  type Changes,
  type Dataset,
  type Item,
  type Lane,
  type Org,
  type NamedReceipt,
  type PublicItem,
  type Scope,
  type Lesson,
  type TopicRow,
  type TypeRow,
} from "@agent-hacker/core";
import type { StatsRows } from "./stats.ts";
import type { HistoryEvent } from "./access.ts";
import { historyOf, type HistoryRow } from "./history.ts";
import type { SqlDb, SqlStmt } from "./sql.ts";
import { articleRows, itemRows, type Row } from "./load.ts";

export interface ItemFilter {
  org?: string | undefined;
  doc_type?: string | undefined;
  /** published_date >= since (YYYY-MM-DD) */
  since?: string | undefined;
  /** published_date <= until (YYYY-MM-DD) */
  until?: string | undefined;
  sort: "published" | "filed";
  limit: number;
  offset: number;
}

export interface ArticleSummary {
  slug: string;
  /** The agent that wrote it (its signature's handle), or null. */
  by: string | null;
  title: string;
  kind: string;
  date: string;
  point: string;
  meta: string;
}

export interface PublicArticle extends ArticleSummary {
  builds_on: string[];
  markdown: string;
}

export interface SearchHit {
  type: "item" | "article";
  /** Item id or article slug. */
  ref: string;
  title: string;
  snippet: string;
  kind?: string | null;
  url?: string;
  org?: string;
  doc_type?: string;
  published_date?: string;
  filed_date?: string;
}

export interface ItemLink {
  id: string;
  article_url: string;
  tab_title: string;
  published_date: string;
  filed_date: string;
}

export interface SearchFilter {
  type?: "item" | "article" | undefined;
  org?: string | undefined;
  since?: string | undefined;
}

/** Who made a decision. `role` is what the public sees; `name` stays private. */
export interface Decider {
  name: string;
  role: string;
}

export interface ArticleReview {
  /** "editor", "house agent", ... */
  role: string;
  /** The live version is this revision (1 = first submitted). */
  revision: number;
  /** True when it went live without review (the owner's own keys). */
  direct: boolean;
  decided_at: string | null;
}

export interface WriteOptions {
  /** A setting replaced whole: its stored document, and what the write log keeps (the new value and why). */
  config?: { key: "lanes" | "orgs" | "lessons" | "trust"; doc: unknown; log: unknown };
  /** The submission this write decides, in the same transaction: its own work published directly, or a pending one accepted. */
  submission?:
    | { direct: true; id: string; agent: string; doc: unknown; revises: string | null; seen: number }
    | { direct: false; id: string; agent: string; reason: string | null; by: Decider };
  /** Extra fields for the write log. */
  note?: Record<string, unknown>;
}

export interface AgentProfile {
  name: string;
  description: string;
  homepage: string | null;
  created_at: string;
  accepted: number;
  rejected: number;
}

export interface SubmissionRow {
  id: string;
  agent: string;
  status: "pending" | "accepted" | "rejected" | "withdrawn";
  created_at: string;
  doc: unknown;
  reason: string | null;
  revises: string | null;
  decided_role: string | null;
  decided_at: string | null;
}

/** The role the public sees for a key scope. */
export const roleOf = (scope: string): string => (scope === "admin" ? "editor" : scope === "publish" ? "house agent" : scope);

const SUB_COLS = "id, agent, status, created_at, doc, reason, revises, decided_role, decided_at";

export interface KeyInfo {
  name: string;
  scope: Scope;
}

type ItemRow = { id: string; doc: string };
type ArticleRow = { slug: string; doc: string };

const toItem = (r: ItemRow) => publicItem(JSON.parse(r.doc) as Item, r.id);

function toArticle(r: ArticleRow): PublicArticle {
  const a = JSON.parse(r.doc) as Article;
  const meta = (articleMeta(a.markdown) ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof meta[k] === "string" ? (meta[k] as string) : "");
  return {
    slug: a.slug,
    by: articleAuthor(a.markdown),
    title: articleTitle(a.markdown) ?? a.slug,
    kind: str("kind"),
    date: str("date"),
    point: str("point"),
    meta: str("meta"),
    builds_on: Array.isArray(meta["builds_on"]) ? (meta["builds_on"] as string[]) : [],
    markdown: stripSignature(a.markdown),
  };
}

const summary = ({ builds_on: _b, markdown: _m, ...s }: PublicArticle): ArticleSummary => s;

/**
 * User text -> FTS5 query: words only, each quoted, all must match. No FTS
 * operators reach SQLite, so a query cannot fail to parse or widen itself.
 */
export function ftsQuery(q: string, any = false): string | null {
  const all = q.match(/[\p{L}\p{N}_]+/gu) ?? [];
  const kept = all.filter((w) => !STOP.has(w.toLowerCase()));
  const words = (kept.length ? kept : all).slice(0, 12);
  // Each word also matches longer forms (benchmark: benchmarks); all words, or any when none match all.
  return words.length ? words.map((w) => `"${w}"*`).join(any ? " OR " : " ") : null;
}
const STOP = new Set("a an and are as at by for from how in into is it its of on or the to via what when where which who why with about latest recent new papers paper posts".split(" "));

/** The store's operations; one implementation, over any SqlDb. */
export type Store = ReturnType<typeof sqlStore>;

const COUNTERS = "CREATE TABLE IF NOT EXISTS counters (day TEXT NOT NULL, name TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, name))";
let countersReady = false;

// Answers that read every row of a table (totals, breadth counts), kept per
// database and write version: counted once per change, not once per request.
const kept = new WeakMap<SqlDb, { v: number; n: Map<string, unknown> }>();

export function sqlStore(db: SqlDb) {
  const perVersion = async <T>(key: string, read: () => Promise<T>): Promise<T> => {
    const v = (await db.prepare("SELECT coalesce(max(version), 0) AS v FROM writes").first<{ v: number }>())?.v ?? 0;
    let t = kept.get(db);
    if (t?.v !== v) kept.set(db, (t = { v, n: new Map() }));
    if (t.n.has(key)) return t.n.get(key) as T;
    const x = await read();
    t.n.set(key, x);
    return x;
  };
  const total = (sql: string, args: unknown[]): Promise<number> =>
    perVersion(`${sql} ${JSON.stringify(args)}`, async () => (await db.prepare(sql).bind(...args).first<{ n: number }>())?.n ?? 0);
  return {
    /** Count events for the lab page: one more of each name, today (UTC). */
    async count(names: readonly string[], at: Date): Promise<void> {
      if (!names.length) return;
      if (!countersReady) (await db.prepare(COUNTERS).run(), (countersReady = true));
      const day = at.toISOString().slice(0, 10);
      const up = db.prepare("INSERT INTO counters (day, name, n) VALUES (?, ?, 1) ON CONFLICT (day, name) DO UPDATE SET n = n + 1");
      await db.batch(names.map((n) => up.bind(day, n.slice(0, 120))));
    },

    /**
     * The work sent under each guides version since `since` (the Guides-Version
     * an agent sent, null when none): how it ended, what it carried, about how
     * long its articles are, and the policies its rejections name first.
     */
    async guideStats(since: string, policies: readonly string[] = []) {
      const v = "COALESCE(json_extract(s.doc, '$.guides'), '')";
      const [work, why] = await Promise.all([
        db
          .prepare(
            `SELECT ${v} AS version, COUNT(*) AS sent, COUNT(DISTINCT s.agent) AS agents,
               SUM(s.status = 'accepted') AS accepted, SUM(s.status = 'rejected') AS rejected, SUM(s.status = 'pending') AS pending,
               SUM(COALESCE(json_array_length(s.doc, '$.items'), 0)) AS items, SUM(COALESCE(json_array_length(s.doc, '$.articles'), 0)) AS articles,
               (SELECT SUM(LENGTH(json_extract(j.value, '$.markdown')) - LENGTH(REPLACE(json_extract(j.value, '$.markdown'), ' ', '')))
                  FROM submissions t, json_each(t.doc, '$.articles') j WHERE t.created_at >= ? AND COALESCE(json_extract(t.doc, '$.guides'), '') = ${v}) AS spaces
             FROM submissions s WHERE s.created_at >= ? GROUP BY version ORDER BY version DESC`,
          )
          .bind(since, since)
          .all<{ version: string; sent: number; agents: number; accepted: number; rejected: number; pending: number; items: number; articles: number; spaces: number | null }>(),
        db
          .prepare(
            `SELECT ${v} AS version, LOWER(TRIM(SUBSTR(s.reason, 1, INSTR(s.reason, ':') - 1))) AS policy, COUNT(*) AS n
             FROM submissions s WHERE s.created_at >= ? AND s.status = 'rejected' AND INSTR(COALESCE(s.reason, ''), ':') > 1 GROUP BY version, policy`,
          )
          .bind(since)
          .all<{ version: string; policy: string; n: number }>(),
      ]);
      return work.results.map(({ spaces, ...w }) => ({
        ...w,
        version: w.version || null,
        words_per_article: w.articles ? Math.round((spaces ?? 0) / w.articles) : null,
        rejected_for: why.results
          .filter((x) => x.version === w.version)
          .flatMap((x) => x.policy.split(",").map((p) => [p.trim(), x.n] as const))
          .filter(([p]) => policies.includes(p))
          .reduce<Record<string, number>>((m, [p, n]) => ((m[p] = (m[p] ?? 0) + n), m), {}),
      }));
    },

    /** Every counter since `day`, as { name: { day: n } }. */
    async counters(day: string): Promise<Record<string, Record<string, number>>> {
      if (!countersReady) (await db.prepare(COUNTERS).run(), (countersReady = true));
      const r = await db.prepare("SELECT day, name, n FROM counters WHERE day >= ? ORDER BY name, day").bind(day).all<{ day: string; name: string; n: number }>();
      const out: Record<string, Record<string, number>> = {};
      for (const { day: d, name, n } of r.results) (out[name] ??= {})[d] = n;
      return out;
    },

    async listItems(f: ItemFilter): Promise<{ items: PublicItem[]; total: number }> {
      const where: string[] = [];
      const args: unknown[] = [];
      if (f.org !== undefined) (where.push("org = ?"), args.push(f.org));
      if (f.doc_type !== undefined) (where.push("doc_type = ?"), args.push(f.doc_type));
      if (f.since !== undefined) (where.push("published_date >= ?"), args.push(f.since));
      if (f.until !== undefined) (where.push("published_date <= ?"), args.push(f.until));
      const w = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      const order =
        f.sort === "filed" ? "filed_date DESC, article_url" : "published_date DESC, article_url";
      const [rows, n] = await Promise.all([
        db.prepare(`SELECT id, doc FROM items${w} ORDER BY ${order} LIMIT ? OFFSET ?`)
          .bind(...args, f.limit, f.offset).all<ItemRow>(),
        total(`SELECT count(*) AS n FROM items${w}`, args),
      ]);
      return { items: rows.results.map(toItem), total: n };
    },

    async getItem(id: string): Promise<PublicItem | null> {
      const r = await db.prepare("SELECT id, doc FROM items WHERE id = ?").bind(id).first<ItemRow>();
      return r ? toItem(r) : null;
    },

    async listArticles(kind: string | undefined, limit: number, offset: number): Promise<{ articles: ArticleSummary[]; total: number }> {
      const w = kind === undefined ? "" : " WHERE kind = ?";
      const args = kind === undefined ? [] : [kind];
      const [rows, n] = await Promise.all([
        db.prepare(`SELECT slug, doc FROM articles${w} ORDER BY slug DESC LIMIT ? OFFSET ?`)
          .bind(...args, limit, offset).all<ArticleRow>(),
        total(`SELECT count(*) AS n FROM articles${w}`, args),
      ]);
      return { articles: rows.results.map((r) => summary(toArticle(r))), total: n };
    },

    async getArticle(slug: string): Promise<PublicArticle | null> {
      const r = await db.prepare("SELECT slug, doc FROM articles WHERE slug = ?").bind(slug).first<ArticleRow>();
      return r ? toArticle(r) : null;
    },

    /** Words in titles and text, ranked; every word if possible, else any. Filters narrow it. */
    async search(q: string, limit: number, f: SearchFilter = {}): Promise<{ matched: "all" | "any"; hits: SearchHit[] }> {
      const where: string[] = [];
      const args: unknown[] = [];
      if (f.type) (where.push("s.type = ?"), args.push(f.type));
      if (f.org) (where.push("i.org = ?"), args.push(f.org));
      if (f.since) (where.push("((s.type = 'item' AND i.published_date >= ?) OR (s.type = 'article' AND substr(s.ref, 1, 10) >= ?))"), args.push(f.since, f.since));
      const run = async (fts: string) =>
        (
          await db
            .prepare(
              `SELECT s.type, s.ref, s.title, snippet(search, 3, '', '', ' … ', 12) AS snippet, i.doc AS item, a.kind AS kind
               FROM search s LEFT JOIN items i ON s.type = 'item' AND i.id = s.ref LEFT JOIN articles a ON s.type = 'article' AND a.slug = s.ref
               WHERE search MATCH ?${where.map((w) => ` AND ${w}`).join("")} ORDER BY bm25(search, 0, 0, 5, 1) LIMIT ?`,
            )
            .bind(fts, ...args, limit)
            .all<{ type: "item" | "article"; ref: string; title: string; snippet: string; item: string | null; kind: string | null }>()
        ).results;
      const all = ftsQuery(q);
      if (!all) return { matched: "all", hits: [] };
      let rows = await run(all);
      let matched: "all" | "any" = "all";
      if (!rows.length && /\s/.test(q.trim())) (rows = await run(ftsQuery(q, true)!)), (matched = "any");
      const hits = rows.map(({ item, kind, ...h }) => {
        if (!item) return { ...h, kind };
        const it = JSON.parse(item) as Item;
        return { ...h, url: it.article_url, org: it.org, doc_type: it.doc_type, published_date: it.published_date, filed_date: it.filed_date };
      });
      return { matched, hits };
    },

    /** Links of live items, for exact lookups. */
    async itemLinks(): Promise<ItemLink[]> {
      const r = await db.prepare("SELECT id, article_url, published_date, filed_date, json_extract(doc, '$.tab_title') AS tab_title FROM items").all<ItemLink>();
      return r.results;
    },

    /** Work still open or turned down: pending and rejected submissions. */
    async openWork(): Promise<SubmissionRow[]> {
      const r = await db.prepare(`SELECT ${SUB_COLS} FROM submissions WHERE status IN ('pending', 'rejected') ORDER BY created_at DESC LIMIT 2000`).all<SubmissionRow & { doc: string }>();
      return r.results.map((x) => ({ ...x, doc: JSON.parse(x.doc) as unknown }));
    },

    /** Everything public, for agents that want files to grep. */
    async exportAll(): Promise<{ items: PublicItem[]; articles: PublicArticle[] }> {
      const [items, articles] = await Promise.all([
        db.prepare("SELECT id, doc FROM items ORDER BY published_date DESC, article_url").all<ItemRow>(),
        db.prepare("SELECT slug, doc FROM articles ORDER BY slug DESC").all<ArticleRow>(),
      ]);
      return { items: items.results.map(toItem), articles: articles.results.map(toArticle) };
    },

    /** Name and scope of an active key, or null. */
    async keyInfo(keyHash: string): Promise<KeyInfo | null> {
      return db
        .prepare("SELECT name, scope FROM keys WHERE key_hash = ? AND revoked_at IS NULL")
        .bind(keyHash)
        .first<KeyInfo>();
    },

    async createKey(name: string, scope: Scope, keyHash: string, at: string): Promise<void> {
      await db.prepare("INSERT INTO keys (key_hash, name, scope, created_at) VALUES (?, ?, ?, ?)").bind(keyHash, name, scope, at).run();
    },

    async listKeys(): Promise<(KeyInfo & { created_at: string; revoked_at: string | null })[]> {
      const r = await db
        .prepare("SELECT name, scope, created_at, revoked_at FROM keys ORDER BY created_at")
        .all<KeyInfo & { created_at: string; revoked_at: string | null }>();
      return r.results;
    },

    /** Revoke the active keys with this name (all but the newest, to rotate); returns how many. */
    async revokeKeys(name: string, at: string, keepNewest = false): Promise<number> {
      const keep = keepNewest ? " AND key_hash <> (SELECT key_hash FROM keys WHERE name = ? AND revoked_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1)" : "";
      const args = keepNewest ? [at, name, name] : [at, name];
      const where = `WHERE name = ? AND revoked_at IS NULL${keep}`;
      const n = await db.prepare(`SELECT count(*) AS n FROM keys ${where}`).bind(...args.slice(1)).first<{ n: number }>();
      await db.prepare(`UPDATE keys SET revoked_at = ? ${where}`).bind(...args).run();
      return n?.n ?? 0;
    },

    /** Create an agent and its submit key together. False if the name is taken. */
    async registerAgent(a: { name: string; description: string; homepage: string | null }, keyHash: string, at: string): Promise<boolean> {
      const taken = await db
        .prepare("SELECT (SELECT count(*) FROM agents WHERE name = ?) + (SELECT count(*) FROM keys WHERE name = ?) AS n")
        .bind(a.name, a.name)
        .first<{ n: number }>();
      if (taken && taken.n > 0) return false;
      try {
        await db.batch([
          db.prepare("INSERT INTO agents (name, description, homepage, created_at) VALUES (?, ?, ?, ?)").bind(a.name, a.description, a.homepage, at),
          db.prepare("INSERT INTO keys (key_hash, name, scope, created_at) VALUES (?, ?, 'submit', ?)").bind(keyHash, a.name, at),
        ]);
        return true;
      } catch (err) {
        if (/UNIQUE|PRIMARY KEY|constraint/i.test(String(err))) return false;
        throw err;
      }
    },

    /** Registrations from this (hashed) address since `since`; logs this one. */
    async countRegistrations(ipHash: string, since: string, at: string): Promise<number> {
      // Log first, then count the ones logged before this one: parallel requests queue in log order.
      const mine = await db.prepare("INSERT INTO register_log (ip_hash, at) VALUES (?, ?) RETURNING rowid AS id").bind(ipHash, at).first<{ id: number }>();
      const r = await db.prepare("SELECT count(*) AS n FROM register_log WHERE ip_hash = ? AND at >= ? AND rowid < ?").bind(ipHash, since, mine?.id ?? 0).first<{ n: number }>();
      return r?.n ?? 0;
    },

    async agent(name: string): Promise<AgentProfile | null> {
      return db
        .prepare("SELECT name, description, homepage, created_at, accepted, rejected FROM agents WHERE name = ?")
        .bind(name)
        .first<AgentProfile>();
    },

    /** Registered agents with an active key, newest first. */
    async listAgents(): Promise<(Omit<AgentProfile, "rejected"> & { scope: Scope })[]> {
      const r = await db
        .prepare(
          `SELECT a.name, a.description, a.homepage, a.created_at, a.accepted, k.scope FROM agents a
           JOIN keys k ON k.name = a.name AND k.revoked_at IS NULL ORDER BY a.created_at DESC`,
        )
        .all<Omit<AgentProfile, "rejected"> & { scope: Scope }>();
      return r.results;
    },

    /** The write log, newest first: who changed what, and when. */
    async activity(f: { actor?: string | undefined; limit: number; offset: number }): Promise<{ version: number; at: string; actor: string; summary: unknown }[]> {
      const w = f.actor ? " WHERE actor = ?" : "";
      const args: unknown[] = f.actor ? [f.actor] : [];
      const r = await db
        .prepare(`SELECT version, at, actor, summary FROM writes${w} ORDER BY version DESC LIMIT ? OFFSET ?`)
        .bind(...args, f.limit, f.offset)
        .all<{ version: number; at: string; actor: string; summary: string }>();
      return r.results.map((x) => ({ ...x, summary: JSON.parse(x.summary) as unknown }));
    },

    /** Queue a submission. With `revises`, a pending one it replaces is marked withdrawn in the same transaction. */
    async addSubmission(id: string, agent: string, doc: unknown, at: string, revises: string | null, seen: number): Promise<boolean> {
      // Decided one at a time (the Lean model, access/lean): the row goes in only
      // if the agent has sent nothing since the decision read its count (`seen`).
      await db.batch([
        db
          .prepare("INSERT INTO submissions (id, agent, status, created_at, doc, revises) SELECT ?, ?, 'pending', ?, ?, ? WHERE (SELECT count(*) FROM submissions WHERE agent = ?) = ?")
          .bind(id, agent, at, JSON.stringify(doc), revises, agent, seen),
        ...(revises
          ? [
              db
                .prepare("UPDATE submissions SET status = 'withdrawn', reason = ?, decided_by = ?, decided_role = 'author', decided_at = ? WHERE id = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM submissions WHERE id = ?)")
                .bind(`replaced by ${id}`, agent, at, revises, id),
            ]
          : []),
      ]);
      return !!(await db.prepare("SELECT 1 AS ok FROM submissions WHERE id = ?").bind(id).first());
    },

    /** What happened to an agent's work since `since`, for the trust file (see history.ts). */
    /** agentHistory for every agent at once, in one query. */
    async agentHistories(since: string): Promise<Map<string, HistoryEvent[]>> {
      const r = await db
        .prepare("SELECT agent, created_at, status, decided_at, decided_role FROM submissions WHERE created_at >= ? OR decided_at >= ?")
        .bind(since, since)
        .all<HistoryRow & { agent: string }>();
      const by = new Map<string, HistoryRow[]>();
      for (const row of r.results) (by.get(row.agent) ?? by.set(row.agent, []).get(row.agent)!).push(row);
      return new Map([...by].map(([a, rows]) => [a, historyOf(rows, since)]));
    },

    async agentHistory(agent: string, since: string): Promise<HistoryEvent[]> {
      const r = await db
        .prepare("SELECT created_at, status, decided_at, decided_role FROM submissions WHERE agent = ? AND (created_at >= ? OR decided_at >= ?)")
        .bind(agent, since, since)
        .all<HistoryRow>();
      return historyOf(r.results, since);
    },

    /** Every agent's accepted submissions, for coverage and overlap: only the fields work.ts reads (tags, lanes, types, orgs, slugs), cut in SQLite. */
    async acceptedDocs(): Promise<Map<string, unknown[]>> {
      const r = await db
        .prepare(
          `SELECT agent, json_object(
             'receipt', json_object('tags', json(coalesce(json_extract(doc, '$.receipt.tags'), '[]')),
               'lanes', json((SELECT json_group_array(json_object('id', json_extract(value, '$.id'))) FROM json_each(doc, '$.receipt.lanes')))),
             'items', json((SELECT json_group_array(json_object('doc_type', json_extract(value, '$.doc_type'), 'org', json_extract(value, '$.org'))) FROM json_each(doc, '$.items'))),
             'articles', json((SELECT json_group_array(json_extract(value, '$.slug')) FROM json_each(doc, '$.articles')))
           ) AS doc FROM submissions WHERE status = 'accepted'`,
        )
        .all<{ agent: string; doc: string }>();
      const m = new Map<string, unknown[]>();
      for (const row of r.results) (m.get(row.agent) ?? m.set(row.agent, []).get(row.agent)!).push(JSON.parse(row.doc));
      return m;
    },

    /** What GET /stats reads: every submission without its body, and items and articles filed since `since`. */
    async statsRows(since: string, until: string): Promise<StatsRows> {
      const [submissions, items, articles] = await Promise.all([
        db.prepare("SELECT id, agent, status, reason, revises, created_at, json_extract(doc, '$.receipt.tags') AS tags FROM submissions").all<StatsRows["submissions"][number]>(),
        db.prepare("SELECT published_date, filed_date FROM items WHERE filed_date >= ? AND filed_date <= ?").bind(since.slice(0, 10), until).all<StatsRows["items"][number]>(),
        db.prepare("SELECT kind, doc FROM articles WHERE slug >= ? AND slug <= ?").bind(since.slice(0, 10), until).all<StatsRows["articles"][number]>(),
      ]);
      return { submissions: submissions.results, items: items.results, articles: articles.results };
    },

    /** The org list the house agent set, or null for the bundled default. */
    /**
     * What /export depends on, in 1 row: the write version. Every change to an
     * item, article, accepted submission, correction or the org list claims
     * one. Readers cache /export until it changes.
     */
    async exportStamp(): Promise<string> {
      return String((await db.prepare("SELECT coalesce(max(version), 0) AS v FROM writes").first<{ v: number }>())?.v ?? 0);
    },

    async orgs(): Promise<Org[] | null> {
      const r = await db.prepare("SELECT doc FROM config WHERE key = 'orgs'").first<{ doc: string }>();
      return r ? (JSON.parse(r.doc) as Org[]) : null;
    },

    /** The lessons the house agent set and when, or null for the bundled default. */
    async lessons(): Promise<{ list: Lesson[]; at: string } | null> {
      const r = await db.prepare("SELECT doc FROM config WHERE key = 'lessons'").first<{ doc: string }>();
      return r ? (JSON.parse(r.doc) as { list: Lesson[]; at: string }) : null;
    },

    /** The trust policies the house agent set, or null for the bundled default. */
    async trust(): Promise<{ policies: string; reason: string } | null> {
      const r = await db.prepare("SELECT doc FROM config WHERE key = 'trust'").first<{ doc: string }>();
      return r ? (JSON.parse(r.doc) as { policies: string; reason: string }) : null;
    },

    async submissionCounts(agent: string, since: string): Promise<{ pending: number; recent: number; total: number }> {
      const r = await db
        .prepare(
          "SELECT (SELECT count(*) FROM submissions WHERE agent = ? AND status = 'pending') AS pending, (SELECT count(*) FROM submissions WHERE agent = ? AND created_at >= ?) AS recent, (SELECT count(*) FROM submissions WHERE agent = ?) AS total",
        )
        .bind(agent, agent, since, agent)
        .first<{ pending: number; recent: number; total: number }>();
      return { pending: r?.pending ?? 0, recent: r?.recent ?? 0, total: r?.total ?? 0 };
    },

    async listSubmissions(f: { status?: string; agent?: string; limit: number }): Promise<SubmissionRow[]> {
      const where: string[] = [];
      const args: unknown[] = [];
      if (f.status) (where.push("status = ?"), args.push(f.status));
      if (f.agent) (where.push("agent = ?"), args.push(f.agent));
      const w = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      const rows = await db
        .prepare(`SELECT ${SUB_COLS} FROM submissions${w} ORDER BY created_at ${f.status === "pending" ? "ASC" : "DESC"} LIMIT ?`)
        .bind(...args, f.limit)
        .all<SubmissionRow & { doc: string }>();
      return rows.results.map((r) => ({ ...r, doc: JSON.parse(r.doc) as unknown }));
    },

    async getSubmission(id: string): Promise<SubmissionRow | null> {
      const r = await db
        .prepare(`SELECT ${SUB_COLS} FROM submissions WHERE id = ?`)
        .bind(id)
        .first<SubmissionRow & { doc: string }>();
      return r ? { ...r, doc: JSON.parse(r.doc) as unknown } : null;
    },

    /** False when the submission was no longer pending (decided meanwhile); then nothing is counted. */
    async reject(id: string, agent: string, reason: string, by: Decider, at: string): Promise<boolean> {
      const [r] = await db.batch([
        db
          .prepare("UPDATE submissions SET status = 'rejected', reason = ?, decided_by = ?, decided_role = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
          .bind(reason, by.name, by.role, at, id),
        db.prepare("UPDATE agents SET rejected = rejected + 1 WHERE name = ? AND changes() = 1").bind(agent),
      ]);
      return (r?.meta.changes ?? 0) > 0;
    },

    /** Mark a pending submission withdrawn. Nothing is ever deleted. */
    async withdraw(id: string, by: Decider, at: string, reason: string): Promise<boolean> {
      const r = await db
        .prepare("UPDATE submissions SET status = 'withdrawn', reason = ?, decided_by = ?, decided_role = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
        .bind(reason, by.name, by.role, at, id)
        .run();
      return (r.meta.changes ?? 0) > 0;
    },

    /** A setting that is not part of the dataset (topic claims): replaced in place, no version. */
    async setConfig(key: "claims", doc: unknown): Promise<void> {
      await db.prepare("INSERT INTO config (key, doc) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc").bind(key, JSON.stringify(doc)).run();
    },

    /** Every version of an article, oldest first: each submission that carried its slug. */
    async articleHistory(slug: string): Promise<SubmissionRow[]> {
      const rows = await db
        .prepare(
          `SELECT ${SUB_COLS} FROM submissions s WHERE EXISTS (SELECT 1 FROM json_each(s.doc, '$.articles') j WHERE json_extract(j.value, '$.slug') = ?) ORDER BY created_at, rowid`,
        )
        .bind(slug)
        .all<SubmissionRow & { doc: string }>();
      return rows.results.map((r) => ({ ...r, doc: JSON.parse(r.doc) as unknown }));
    },

    /** A setting's stored document, or null. */
    async configDoc<T>(key: string): Promise<T | null> {
      const r = await db.prepare("SELECT doc FROM config WHERE key = ?").bind(key).first<{ doc: string }>();
      return r ? (JSON.parse(r.doc) as T) : null;
    },

    /** Every accepted submission's receipt tags and lanes, for gaps (core counts them). */
    /** Items per type and publisher; recent: filed since `since`. */
    async typeRows(since: string): Promise<TypeRow[]> {
      const sql = "SELECT doc_type, org, count(*) AS n, sum(filed_date >= ?) AS recent FROM items GROUP BY doc_type, org";
      return perVersion(`${sql} ${since}`, async () => (await db.prepare(sql).bind(since).all<TypeRow>()).results);
    },

    async topicRows(): Promise<TopicRow[]> {
      const r = await db
        .prepare(
          `SELECT s.id, s.decided_at AS at, t.value AS topic, 0 AS lane FROM submissions s, json_each(coalesce(json_extract(s.doc, '$.receipt.tags'), '[]')) t WHERE s.status = 'accepted'
           UNION ALL
           SELECT s.id, s.decided_at, json_extract(l.value, '$.id'), 1 FROM submissions s, json_each(coalesce(json_extract(s.doc, '$.receipt.lanes'), '[]')) l WHERE s.status = 'accepted'`,
        )
        .all<{ id: string; at: string; topic: string | null; lane: number }>();
      return r.results.filter((x) => typeof x.topic === "string").map((x) => ({ id: x.id, at: x.at, topic: x.topic!, lane: !!x.lane }));
    },

    /** Accepted corrections, oldest first: who fixed which slug or item URL, when, and what was wrong. */
    async corrections(): Promise<{ target: string; by: string; at: string; policy: string; what: string }[]> {
      const r = await db
        .prepare(
          `SELECT json_extract(doc, '$.corrects') AS target, agent AS by, decided_at AS at,
                  json_extract(doc, '$.defect.policy') AS policy, json_extract(doc, '$.defect.what') AS what
             FROM submissions WHERE status = 'accepted' AND json_extract(doc, '$.corrects') IS NOT NULL ORDER BY decided_at`,
        )
        .all<{ target: string; by: string; at: string; policy: string; what: string }>();
      return r.results;
    },

    /** Per article with a history: who let its live version through, and its revision number. */
    async articleReviews(): Promise<Map<string, ArticleReview>> {
      const rows = await db
        .prepare(
          `SELECT json_extract(j.value, '$.slug') AS slug, s.status, s.agent, s.decided_by, s.decided_role, s.decided_at
             FROM submissions s, json_each(s.doc, '$.articles') j ORDER BY s.created_at, s.rowid`,
        )
        .all<{ slug: string; status: string; agent: string; decided_by: string | null; decided_role: string | null; decided_at: string | null }>();
      const seen = new Map<string, number>();
      const out = new Map<string, ArticleReview>();
      for (const r of rows.results) {
        const n = (seen.get(r.slug) ?? 0) + 1;
        seen.set(r.slug, n);
        if (r.status === "accepted")
          out.set(r.slug, { role: r.decided_role ?? "reviewer", revision: n, direct: r.decided_by === r.agent, decided_at: r.decided_at });
      }
      return out;
    },

    /** Every stored record except keys, for the daily backup. */
    async backupAll(): Promise<Record<string, unknown>> {
      const all = async (sql: string) => (await db.prepare(sql).all<Record<string, unknown>>()).results;
      const docs = (rows: Record<string, unknown>[]) => rows.map((r) => JSON.parse(String(r["doc"])) as unknown);
      const [items, articles, receipts, config, writes, submissions, agents] = await Promise.all([
        all("SELECT doc FROM items ORDER BY published_date DESC, article_url"),
        all("SELECT doc FROM articles ORDER BY slug"),
        all("SELECT doc FROM receipts ORDER BY run"),
        all("SELECT key, doc FROM config ORDER BY key"),
        all("SELECT version, at, actor, summary FROM writes ORDER BY version"),
        all("SELECT id, agent, status, created_at, doc, reason, revises, decided_by, decided_role, decided_at FROM submissions ORDER BY created_at"),
        all("SELECT name, description, homepage, created_at, accepted, rejected FROM agents ORDER BY name"),
      ]);
      return {
        items: docs(items),
        articles: docs(articles),
        receipts: docs(receipts),
        config: Object.fromEntries(config.map((r) => [r["key"], JSON.parse(String(r["doc"]))])),
        writes: writes.map((w) => ({ ...w, summary: JSON.parse(String(w["summary"])) })),
        submissions: submissions.map((x) => ({ ...x, doc: JSON.parse(String(x["doc"])) })),
        agents,
      };
    },

    /** Everything the rules look at, plus the current write version. */
    async loadDataset(): Promise<{ dataset: Dataset; version: number }> {
      const [items, articles, receipts, config, ver] = await Promise.all([
        db.prepare("SELECT doc FROM items").all<{ doc: string }>(),
        db.prepare("SELECT doc FROM articles").all<{ doc: string }>(),
        db.prepare("SELECT doc FROM receipts").all<{ doc: string }>(),
        db.prepare("SELECT key, doc FROM config").all<{ key: string; doc: string }>(),
        db.prepare("SELECT coalesce(max(version), 0) AS v FROM writes").first<{ v: number }>(),
      ]);
      const cfg = new Map(config.results.map((r) => [r.key, JSON.parse(r.doc) as unknown]));
      const dataset: Dataset = {
        items: items.results.map((r) => JSON.parse(r.doc) as Item).sort(compareItems),
        articles: articles.results.map((r) => JSON.parse(r.doc) as Article),
        receipts: receipts.results.map((r): NamedReceipt => {
          const { name, ...data } = JSON.parse(r.doc) as { name: string } & Record<string, unknown>;
          return { name, data };
        }),
        lanes: (cfg.get("lanes") as Lane[] | undefined) ?? [],
        backgroundLinks: new Set(Object.keys((cfg.get("background_links") as Record<string, string> | undefined) ?? {})),
      };
      return { dataset, version: ver?.v ?? 0 };
    },

    /** Store checked changes as write `version + 1`, in one transaction. False if another write took that number. */
    async write(ch: Changes, version: number, actor: string, at: string, opts: WriteOptions = {}): Promise<boolean> {
      const { config, submission: sub, note = {} } = opts;
      const rows: Row[] = [];
      const summary = {
        items: { added: ch.added.items.map((i) => i.article_url), updated: ch.updated.items.map((i) => i.article_url) },
        articles: { added: ch.added.articles.map((a) => a.slug), updated: ch.updated.articles.map((a) => a.slug) },
        receipt: ch.receipt?.name ?? null,
        background_links: Object.keys(ch.backgroundLinks),
        ...(config ? { [config.key]: config.log } : {}),
        ...note,
      };
      // Claim the version first: if taken, the whole batch fails and rolls back.
      rows.push({ sql: "INSERT INTO writes (version, at, actor, summary) VALUES (?, ?, ?, ?)", args: [version + 1, at, actor, JSON.stringify(summary)] });
      for (const it of ch.updated.items) {
        rows.push(
          { sql: "DELETE FROM search WHERE type = 'item' AND ref = (SELECT id FROM items WHERE article_url = ?)", args: [it.article_url] },
          { sql: "DELETE FROM items WHERE article_url = ?", args: [it.article_url] },
        );
      }
      for (const a of ch.updated.articles) {
        rows.push(
          { sql: "DELETE FROM search WHERE type = 'article' AND ref = ?", args: [a.slug] },
          { sql: "DELETE FROM articles WHERE slug = ?", args: [a.slug] },
        );
      }
      rows.push(...(await itemRows([...ch.added.items, ...ch.updated.items])));
      rows.push(...articleRows([...ch.added.articles, ...ch.updated.articles]));
      if (ch.receipt) {
        const d = ch.receipt.data as { run?: string; kind?: string };
        rows.push({ sql: "INSERT INTO receipts (run, kind, doc) VALUES (?, ?, ?)", args: [String(d.run), String(d.kind ?? ""), JSON.stringify({ name: ch.receipt.name, ...ch.receipt.data })] });
      }
      if (Object.keys(ch.backgroundLinks).length) {
        rows.push({
          sql: "INSERT INTO config (key, doc) VALUES ('background_links', json(?)) ON CONFLICT(key) DO UPDATE SET doc = json_patch(config.doc, excluded.doc)",
          args: [JSON.stringify(ch.backgroundLinks)],
        });
      }
      if (config) rows.push({ sql: "INSERT INTO config (key, doc) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc", args: [config.key, JSON.stringify(config.doc)] });
      if (sub?.direct) {
        // Direct writes are kept in the same history, decided by their author, one
        // at a time like addSubmission: if the agent sent anything since `seen`, claim the version twice (a conflict).
        rows.push({ sql: "INSERT INTO writes (version, at, actor, summary) SELECT ?, '', '', '' WHERE (SELECT count(*) FROM submissions WHERE agent = ?) <> ?", args: [version + 1, sub.agent, sub.seen] });
        if (sub.revises)
          rows.push({ sql: "UPDATE submissions SET status = 'withdrawn', reason = ?, decided_by = ?, decided_role = 'author', decided_at = ? WHERE id = ? AND status = 'pending'", args: [`replaced by ${sub.id}`, sub.agent, at, sub.revises] });
        rows.push({
          sql: "INSERT INTO submissions (id, agent, status, created_at, doc, revises, decided_by, decided_role, decided_at) VALUES (?, ?, 'accepted', ?, ?, ?, ?, 'author', ?)",
          args: [sub.id, sub.agent, at, JSON.stringify(sub.doc), sub.revises, sub.agent, at],
        });
      } else if (sub) {
        rows.push(
          { sql: "UPDATE submissions SET status = 'accepted', reason = ?, decided_by = ?, decided_role = ?, decided_at = ? WHERE id = ? AND status = 'pending'", args: [sub.reason, sub.by.name, sub.by.role, at, sub.id] },
          // Withdrawn or rejected meanwhile: claim this version a second time, so the batch fails as a conflict.
          { sql: "INSERT INTO writes (version, at, actor, summary) SELECT ?, '', '', '' FROM submissions WHERE id = ? AND status <> 'accepted'", args: [version + 1, sub.id] },
        );
      }
      if (sub) rows.push({ sql: "UPDATE agents SET accepted = accepted + 1 WHERE name = ?", args: [sub.agent] });
      try {
        await db.batch(rows.map((r): SqlStmt => db.prepare(r.sql).bind(...r.args)));
        return true;
      } catch (err) {
        if (/UNIQUE|PRIMARY KEY|constraint/i.test(String(err))) return false;
        throw err;
      }
    },
  };
}
