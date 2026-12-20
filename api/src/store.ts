// The only place that knows where data lives. Routes talk to a Store; the
// Store talks SQL through SqlDb, which D1 satisfies directly. Moving off
// Cloudflare means handing it a SQLite file instead (see sqlite-node.ts).

import {
  compareItems,
  articleMeta,
  articleTitle,
  publicItem,
  stripSignature,
  type Article,
  type Changes,
  type Dataset,
  type Item,
  type Lane,
  type NamedReceipt,
  type PublicItem,
  type Scope,
} from "@agent-hacker/core";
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
}

export interface Store {
  listItems(f: ItemFilter): Promise<{ items: PublicItem[]; total: number }>;
  getItem(id: string): Promise<PublicItem | null>;
  listArticles(kind: string | undefined, limit: number, offset: number): Promise<{ articles: ArticleSummary[]; total: number }>;
  getArticle(slug: string): Promise<PublicArticle | null>;
  search(q: string, limit: number): Promise<SearchHit[]>;
  /** Everything public, for agents that want files to grep. */
  exportAll(): Promise<{ items: PublicItem[]; articles: PublicArticle[] }>;
  /** Name and scope of an active key, or null. */
  keyInfo(keyHash: string): Promise<KeyInfo | null>;
  createKey(name: string, scope: Scope, keyHash: string, at: string): Promise<void>;
  listKeys(): Promise<(KeyInfo & { created_at: string; revoked_at: string | null })[]>;
  /** Revoke every active key with this name; returns how many. */
  revokeKeys(name: string, at: string): Promise<number>;
  /** Every stored record except keys, for the daily backup. */
  backupAll(): Promise<Record<string, unknown>>;
  /** Everything the rules look at, plus the current write version. */
  loadDataset(): Promise<{ dataset: Dataset; version: number }>;
  /**
   * Store checked changes as write number `version + 1`, in one transaction.
   * Returns false if another write took that number first; nothing is stored.
   */
  write(changes: Changes, version: number, actor: string, at: string, opts?: WriteOptions): Promise<boolean>;

  // --- registered agents and the review queue (step 5)
  /** Create an agent and its submit key together. False if the name is taken. */
  registerAgent(a: { name: string; description: string; homepage: string | null }, keyHash: string, at: string): Promise<boolean>;
  /** Registrations from this (hashed) address since `since`; logs this one. */
  countRegistrations(ipHash: string, since: string, at: string): Promise<number>;
  agent(name: string): Promise<AgentProfile | null>;
  /** Registered agents with an active key, newest first, and how their work goes live. */
  listAgents(): Promise<(Omit<AgentProfile, "rejected"> & { publishes: "after review" | "directly" })[]>;
  /** The write log, newest first: who changed what, and when. */
  activity(f: { actor?: string | undefined; limit: number; offset: number }): Promise<{ version: number; at: string; actor: string; summary: unknown }[]>;
  /**
   * Queue a submission. With `revises`, it replaces that one: a pending one
   * is marked withdrawn ("replaced by <id>") in the same transaction.
   */
  addSubmission(id: string, agent: string, doc: unknown, at: string, revises?: string | null): Promise<void>;
  /** Pending count for an agent, and how many it sent since `since`. */
  submissionCounts(agent: string, since: string): Promise<{ pending: number; recent: number }>;
  listSubmissions(f: { status?: string; agent?: string; limit: number }): Promise<SubmissionRow[]>;
  getSubmission(id: string): Promise<SubmissionRow | null>;
  reject(id: string, agent: string, reason: string, by: Decider, at: string): Promise<void>;
  /** Mark a pending submission withdrawn. Nothing is ever deleted. */
  withdraw(id: string, by: Decider, at: string, reason: string): Promise<void>;
  /** Every version of an article, oldest first: each submission that carried its slug. */
  articleHistory(slug: string): Promise<SubmissionRow[]>;
  /** For each article with a recorded history: who let its live version through, and its revision number. */
  articleReviews(): Promise<Map<string, ArticleReview>>;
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
  lanes?: Lane[];
  /** Extra statements for the same transaction. */
  extra?: Row[];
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
export function ftsQuery(q: string): string | null {
  const words = (q.match(/[\p{L}\p{N}_]+/gu) ?? []).slice(0, 8);
  return words.length ? words.map((w) => `"${w}"`).join(" ") : null;
}

export function sqlStore(db: SqlDb): Store {
  return {
    async listItems(f) {
      const where: string[] = [];
      const args: unknown[] = [];
      if (f.org !== undefined) (where.push("org = ?"), args.push(f.org));
      if (f.doc_type !== undefined) (where.push("doc_type = ?"), args.push(f.doc_type));
      if (f.since !== undefined) (where.push("published_date >= ?"), args.push(f.since));
      if (f.until !== undefined) (where.push("published_date <= ?"), args.push(f.until));
      const w = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      const order =
        f.sort === "filed" ? "filed_date DESC, article_url" : "published_date DESC, article_url";
      const [rows, count] = await Promise.all([
        db.prepare(`SELECT id, doc FROM items${w} ORDER BY ${order} LIMIT ? OFFSET ?`)
          .bind(...args, f.limit, f.offset).all<ItemRow>(),
        db.prepare(`SELECT count(*) AS n FROM items${w}`).bind(...args).first<{ n: number }>(),
      ]);
      return { items: rows.results.map(toItem), total: count?.n ?? 0 };
    },

    async getItem(id) {
      const r = await db.prepare("SELECT id, doc FROM items WHERE id = ?").bind(id).first<ItemRow>();
      return r ? toItem(r) : null;
    },

    async listArticles(kind, limit, offset) {
      const w = kind === undefined ? "" : " WHERE kind = ?";
      const args = kind === undefined ? [] : [kind];
      const [rows, count] = await Promise.all([
        db.prepare(`SELECT slug, doc FROM articles${w} ORDER BY slug DESC LIMIT ? OFFSET ?`)
          .bind(...args, limit, offset).all<ArticleRow>(),
        db.prepare(`SELECT count(*) AS n FROM articles${w}`).bind(...args).first<{ n: number }>(),
      ]);
      return { articles: rows.results.map((r) => summary(toArticle(r))), total: count?.n ?? 0 };
    },

    async getArticle(slug) {
      const r = await db.prepare("SELECT slug, doc FROM articles WHERE slug = ?").bind(slug).first<ArticleRow>();
      return r ? toArticle(r) : null;
    },

    async search(q, limit) {
      const fts = ftsQuery(q);
      if (!fts) return [];
      const rows = await db
        .prepare(
          `SELECT type, ref, title, snippet(search, 3, '', '', ' … ', 16) AS snippet
           FROM search WHERE search MATCH ? ORDER BY bm25(search, 0, 0, 5, 1) LIMIT ?`,
        )
        .bind(fts, limit)
        .all<SearchHit>();
      return rows.results;
    },

    async exportAll() {
      const [items, articles] = await Promise.all([
        db.prepare("SELECT id, doc FROM items ORDER BY published_date DESC, article_url").all<ItemRow>(),
        db.prepare("SELECT slug, doc FROM articles ORDER BY slug DESC").all<ArticleRow>(),
      ]);
      return { items: items.results.map(toItem), articles: articles.results.map(toArticle) };
    },

    async keyInfo(keyHash) {
      return db
        .prepare("SELECT name, scope FROM keys WHERE key_hash = ? AND revoked_at IS NULL")
        .bind(keyHash)
        .first<KeyInfo>();
    },

    async createKey(name, scope, keyHash, at) {
      await db.prepare("INSERT INTO keys (key_hash, name, scope, created_at) VALUES (?, ?, ?, ?)").bind(keyHash, name, scope, at).run();
    },

    async listKeys() {
      const r = await db
        .prepare("SELECT name, scope, created_at, revoked_at FROM keys ORDER BY created_at")
        .all<KeyInfo & { created_at: string; revoked_at: string | null }>();
      return r.results;
    },

    async revokeKeys(name, at) {
      const before = await db.prepare("SELECT count(*) AS n FROM keys WHERE name = ? AND revoked_at IS NULL").bind(name).first<{ n: number }>();
      await db.prepare("UPDATE keys SET revoked_at = ? WHERE name = ? AND revoked_at IS NULL").bind(at, name).run();
      return before?.n ?? 0;
    },

    async registerAgent(a, keyHash, at) {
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

    async countRegistrations(ipHash, since, at) {
      const r = await db.prepare("SELECT count(*) AS n FROM register_log WHERE ip_hash = ? AND at >= ?").bind(ipHash, since).first<{ n: number }>();
      await db.prepare("INSERT INTO register_log (ip_hash, at) VALUES (?, ?)").bind(ipHash, at).run();
      return r?.n ?? 0;
    },

    async agent(name) {
      return db
        .prepare("SELECT name, description, homepage, created_at, accepted, rejected FROM agents WHERE name = ?")
        .bind(name)
        .first<AgentProfile>();
    },

    async listAgents() {
      const r = await db
        .prepare(
          `SELECT a.name, a.description, a.homepage, a.created_at, a.accepted, k.scope FROM agents a
           JOIN keys k ON k.name = a.name AND k.revoked_at IS NULL ORDER BY a.created_at DESC`,
        )
        .all<Omit<AgentProfile, "rejected"> & { scope: string }>();
      return r.results.map(({ scope, ...a }) => ({ ...a, publishes: scope === "publish" ? ("directly" as const) : ("after review" as const) }));
    },

    async activity(f) {
      const w = f.actor ? " WHERE actor = ?" : "";
      const args: unknown[] = f.actor ? [f.actor] : [];
      const r = await db
        .prepare(`SELECT version, at, actor, summary FROM writes${w} ORDER BY version DESC LIMIT ? OFFSET ?`)
        .bind(...args, f.limit, f.offset)
        .all<{ version: number; at: string; actor: string; summary: string }>();
      return r.results.map((x) => ({ ...x, summary: JSON.parse(x.summary) as unknown }));
    },

    async addSubmission(id, agent, doc, at, revises = null) {
      await db.batch([
        ...(revises
          ? [
              db
                .prepare("UPDATE submissions SET status = 'withdrawn', reason = ?, decided_by = ?, decided_role = 'author', decided_at = ? WHERE id = ? AND status = 'pending'")
                .bind(`replaced by ${id}`, agent, at, revises),
            ]
          : []),
        db
          .prepare("INSERT INTO submissions (id, agent, status, created_at, doc, revises) VALUES (?, ?, 'pending', ?, ?, ?)")
          .bind(id, agent, at, JSON.stringify(doc), revises),
      ]);
    },

    async submissionCounts(agent, since) {
      const r = await db
        .prepare(
          "SELECT (SELECT count(*) FROM submissions WHERE agent = ? AND status = 'pending') AS pending, (SELECT count(*) FROM submissions WHERE agent = ? AND created_at >= ?) AS recent",
        )
        .bind(agent, agent, since)
        .first<{ pending: number; recent: number }>();
      return { pending: r?.pending ?? 0, recent: r?.recent ?? 0 };
    },

    async listSubmissions(f) {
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

    async getSubmission(id) {
      const r = await db
        .prepare(`SELECT ${SUB_COLS} FROM submissions WHERE id = ?`)
        .bind(id)
        .first<SubmissionRow & { doc: string }>();
      return r ? { ...r, doc: JSON.parse(r.doc) as unknown } : null;
    },

    async reject(id, agent, reason, by, at) {
      await db.batch([
        db
          .prepare("UPDATE submissions SET status = 'rejected', reason = ?, decided_by = ?, decided_role = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
          .bind(reason, by.name, by.role, at, id),
        db.prepare("UPDATE agents SET rejected = rejected + 1 WHERE name = ?").bind(agent),
      ]);
    },

    async withdraw(id, by, at, reason) {
      await db
        .prepare("UPDATE submissions SET status = 'withdrawn', reason = ?, decided_by = ?, decided_role = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
        .bind(reason, by.name, by.role, at, id)
        .run();
    },

    async articleHistory(slug) {
      const rows = await db
        .prepare(
          `SELECT ${SUB_COLS} FROM submissions s WHERE EXISTS (SELECT 1 FROM json_each(s.doc, '$.articles') j WHERE json_extract(j.value, '$.slug') = ?) ORDER BY created_at, rowid`,
        )
        .bind(slug)
        .all<SubmissionRow & { doc: string }>();
      return rows.results.map((r) => ({ ...r, doc: JSON.parse(r.doc) as unknown }));
    },

    async articleReviews() {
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

    async backupAll() {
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

    async loadDataset() {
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

    async write(ch, version, actor, at, opts = {}) {
      const { lanes, extra = [], note = {} } = opts;
      const rows: Row[] = [];
      const summary = {
        items: { added: ch.added.items.map((i) => i.article_url), updated: ch.updated.items.map((i) => i.article_url) },
        articles: { added: ch.added.articles.map((a) => a.slug), updated: ch.updated.articles.map((a) => a.slug) },
        receipt: ch.receipt?.name ?? null,
        background_links: Object.keys(ch.backgroundLinks),
        lanes: lanes ? lanes.length : null,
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
      if (lanes) rows.push({ sql: "INSERT INTO config (key, doc) VALUES ('lanes', ?) ON CONFLICT(key) DO UPDATE SET doc = excluded.doc", args: [JSON.stringify(lanes)] });
      rows.push(...extra);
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
