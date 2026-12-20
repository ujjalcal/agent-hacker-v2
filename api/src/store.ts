// The only place that knows where data lives. Routes talk to a Store; the
// Store talks SQL through SqlDb, which D1 satisfies directly. Moving off
// Cloudflare means handing it a SQLite file instead (see sqlite-node.ts).

import {
  articleMeta,
  articleTitle,
  publicItem,
  stripSignature,
  type Article,
  type Item,
  type PublicItem,
  type Scope,
} from "@agent-hacker/core";
import type { SqlDb } from "./sql.ts";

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
  /** Scope of a key, or null if unknown or revoked. */
  keyScope(keyHash: string): Promise<Scope | null>;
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

    async keyScope(keyHash) {
      const r = await db
        .prepare("SELECT scope FROM keys WHERE key_hash = ? AND revoked_at IS NULL")
        .bind(keyHash)
        .first<{ scope: Scope }>();
      return r?.scope ?? null;
    },
  };
}
