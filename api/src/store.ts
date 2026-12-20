// The only place that knows where data lives. The API talks to a Store; a D1
// store is used on Cloudflare. Moving elsewhere means another Store over a
// SQLite file, not a rewrite (see PLAN.md "Durability and portability").

import type { Article, Item, PublishBundle, Scope } from "@agent-hacker/core";

export interface ItemFilter {
  org?: string;
  doc_type?: string;
  since?: string;
  until?: string;
  limit: number;
  offset: number;
}

export interface Store {
  listItems(filter: ItemFilter): Promise<Item[]>;
  getItem(url: string): Promise<Item | null>;
  listArticles(kind: string | undefined, limit: number, offset: number): Promise<Article[]>;
  getArticle(slug: string): Promise<Article | null>;
  search(q: string, limit: number): Promise<{ type: "item" | "article"; ref: string; title: string }[]>;
  /** Scope of a key, or null if unknown or revoked. */
  keyScope(keyHash: string): Promise<Scope | null>;
  /** Write a validated bundle in one transaction. */
  publish(bundle: PublishBundle): Promise<void>;
}

/** D1-backed store. Implemented in step 2. */
export function d1Store(_db: D1Database): Store {
  const notYet = () => Promise.reject(new Error("store: implemented in step 2"));
  return {
    listItems: notYet,
    getItem: notYet,
    listArticles: notYet,
    getArticle: notYet,
    search: notYet,
    keyScope: notYet,
    publish: notYet,
  };
}
