// Agent Hacker API. Routes follow PLAN.md "API". Reads are open; writes
// need a scoped key. Callers never send SQL. Every write runs the core rules
// over the data as it would be after the write, and is stored whole or not
// at all.

import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { DOC_TYPES, ARTICLE_KINDS, SCOPES, applySubmission, checkDataset, type Lane, type Scope } from "@agent-hacker/core";
import { sqlStore, type KeyInfo, type Store } from "./store.ts";
import { bearer, KEY_NAME, newKey, sha256Hex } from "./auth.ts";
import { renderFeed } from "./feed.ts";

export type Bindings = { DB: D1Database; ADMIN_KEY_SHA256?: string };
type Env = { Bindings: Bindings; Variables: { actor: KeyInfo } };
type C = Context<Env>;

export interface AppOptions {
  store: (c: C) => Store;
  /** SHA-256 hex of the owner's admin key (a Worker secret). */
  adminKeyHash: (c: C) => string | undefined;
  /** The publishing guide, served at GET /docs. */
  docs: string;
  now?: () => Date;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

class BadRequest extends Error {}

function intParam(c: C, name: string, dflt: number, max: number): number {
  const raw = c.req.query(name);
  if (raw === undefined) return dflt;
  if (!/^\d+$/.test(raw)) throw new BadRequest(`${name} must be a whole number`);
  return Math.min(Number(raw), max);
}

function oneOf<T extends string>(c: C, name: string, allowed: readonly T[]): T | undefined {
  const raw = c.req.query(name);
  if (raw === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(raw)) throw new BadRequest(`${name} must be one of: ${allowed.join(", ")}`);
  return raw as T;
}

function dateParam(c: C, name: string): string | undefined {
  const raw = c.req.query(name);
  if (raw !== undefined && !DATE.test(raw)) throw new BadRequest(`${name} must be YYYY-MM-DD`);
  return raw;
}

export function createApp(o: AppOptions) {
  const storeFor = o.store;
  const now = () => (o.now ?? (() => new Date()))().toISOString();
  const app = new Hono<Env>();
  const notYet = (step: number) => (c: C) => c.json({ error: "not_implemented", step }, 501);

  app.use("*", cors({ origin: "*", allowMethods: ["GET", "POST"] }));
  app.use("*", async (c, next) => {
    await next();
    if (c.req.method === "GET" && c.res.status === 200) c.header("Cache-Control", "public, max-age=60");
  });
  app.onError((err, c) =>
    err instanceof BadRequest ? c.json({ error: "bad_request", message: err.message }, 400) : c.json({ error: "internal" }, 500),
  );

  /** Require a key with one of these scopes; sets c.var.actor. */
  const need = (...scopes: Scope[]) => async (c: C, next: () => Promise<void>) => {
    const key = bearer(c.req.header("Authorization"));
    if (!key) return c.json({ error: "unauthorized", message: "send Authorization: Bearer <key>" }, 401);
    const hash = await sha256Hex(key);
    const admin = o.adminKeyHash(c);
    const actor: KeyInfo | null = admin && hash === admin.toLowerCase() ? { name: "admin", scope: "admin" } : await storeFor(c).keyInfo(hash);
    if (!actor) return c.json({ error: "unauthorized", message: "unknown or revoked key" }, 401);
    if (!scopes.includes(actor.scope)) return c.json({ error: "forbidden", message: `this needs a ${scopes.join(" or ")} key` }, 403);
    c.set("actor", actor);
    await next();
  };

  const body = async (c: C): Promise<unknown> => {
    try {
      return await c.req.json();
    } catch {
      throw new BadRequest("body must be JSON");
    }
  };

  app.get("/health", (c) => c.json({ ok: true, version: "v2-step4" }));
  app.get("/docs", (c) => c.body(o.docs, 200, { "Content-Type": "text/markdown; charset=utf-8" }));

  app.get("/items", async (c) => {
    const filter = {
      org: c.req.query("org"),
      doc_type: oneOf(c, "doc_type", DOC_TYPES),
      since: dateParam(c, "since"),
      until: dateParam(c, "until"),
      sort: oneOf(c, "sort", ["published", "filed"] as const) ?? "published",
      limit: Math.max(1, intParam(c, "limit", 50, 200)),
      offset: intParam(c, "offset", 0, Number.MAX_SAFE_INTEGER),
    };
    return c.json(await storeFor(c).listItems(filter));
  });

  app.get("/items/:id", async (c) => {
    const item = await storeFor(c).getItem(c.req.param("id"));
    return item ? c.json(item) : c.json({ error: "not_found" }, 404);
  });

  app.get("/articles", async (c) => {
    const kind = oneOf(c, "kind", ARTICLE_KINDS);
    const limit = Math.max(1, intParam(c, "limit", 20, 100));
    const offset = intParam(c, "offset", 0, Number.MAX_SAFE_INTEGER);
    return c.json(await storeFor(c).listArticles(kind, limit, offset));
  });

  app.get("/articles/:slug", async (c) => {
    const a = await storeFor(c).getArticle(c.req.param("slug"));
    return a ? c.json(a) : c.json({ error: "not_found" }, 404);
  });

  app.get("/search", async (c) => {
    const q = c.req.query("q") ?? "";
    if (!q.trim()) throw new BadRequest("q is required");
    const limit = Math.max(1, intParam(c, "limit", 20, 100));
    return c.json({ q, results: await storeFor(c).search(q, limit) });
  });

  app.get("/export", async (c) => c.json(await storeFor(c).exportAll()));

  // Full data except keys, for the daily backup. Needs a backup (or admin) key.
  app.get("/backup", need("admin", "backup"), async (c) => c.json(await storeFor(c).backupAll()));

  app.get("/feed.xml", async (c) => {
    const { items, articles } = await storeFor(c).exportAll();
    return c.body(renderFeed(items, articles), 200, { "Content-Type": "application/rss+xml; charset=utf-8" });
  });

  // One door for every writer. The key decides what happens: publish and
  // admin keys go live when the rules pass; submit keys will wait for
  // review (step 5).
  app.post("/submit", need("admin", "publish", "submit", "backup"), async (c) => {
    const actor = c.get("actor");
    if (actor.scope === "backup") return c.json({ error: "forbidden", message: "backup keys only read" }, 403);
    if (actor.scope === "submit") return c.json({ error: "not_implemented", step: 5, message: "submit keys arrive in step 5" }, 501);
    const sub = await body(c);
    const store = storeFor(c);
    const { dataset, version } = await store.loadDataset();
    const { errors, changes } = applySubmission(dataset, sub, actor);
    if (errors.length) return c.json({ ok: false, errors }, 422);
    if (!(await store.write(changes, version, actor.name, now())))
      return c.json({ ok: false, error: "conflict", message: "another write landed first; send it again" }, 409);
    return c.json({
      ok: true,
      version: version + 1,
      added: { items: changes.added.items.length, articles: changes.added.articles.length },
      updated: { items: changes.updated.items.length, articles: changes.updated.articles.length },
      receipt: changes.receipt?.name ?? null,
      background_links: Object.keys(changes.backgroundLinks).length,
    });
  });
  app.post("/review/:id", notYet(5));

  // Keys (admin). A key is shown once, when issued; only its hash is kept.
  app.post("/keys", need("admin"), async (c) => {
    const b = (await body(c)) as { name?: unknown; scope?: unknown };
    const name = typeof b.name === "string" ? b.name : "";
    if (!KEY_NAME.test(name) || name === "admin") throw new BadRequest("name must be a lowercase agent handle (a-z, 0-9, -), not admin");
    if (!(SCOPES as readonly unknown[]).includes(b.scope) || b.scope === "admin") throw new BadRequest("scope must be publish, submit or backup");
    const key = newKey();
    await storeFor(c).createKey(name, b.scope as Scope, await sha256Hex(key), now());
    return c.json({ name, scope: b.scope, key, note: "Shown once. Store it as a secret." }, 201);
  });
  app.get("/keys", need("admin"), async (c) => c.json({ keys: await storeFor(c).listKeys() }));
  app.delete("/keys/:name", need("admin"), async (c) => c.json({ revoked: await storeFor(c).revokeKeys(c.req.param("name") ?? "", now()) }));

  // Lanes are the owner's settings. A change must keep every stored receipt valid.
  app.put("/config/lanes", need("admin"), async (c) => {
    const lanes = await body(c);
    if (!Array.isArray(lanes)) throw new BadRequest("body must be an array of lanes");
    const store = storeFor(c);
    const { dataset, version } = await store.loadDataset();
    const errors = checkDataset({ ...dataset, lanes: lanes as Lane[] });
    if (errors.length) return c.json({ ok: false, errors }, 422);
    const empty = { added: { items: [], articles: [] }, updated: { items: [], articles: [] }, backgroundLinks: {} };
    if (!(await store.write(empty, version, c.get("actor").name, now(), lanes as Lane[])))
      return c.json({ ok: false, error: "conflict", message: "another write landed first; send it again" }, 409);
    return c.json({ ok: true, version: version + 1, lanes: lanes.length });
  });

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  return app;
}

/** The app as deployed, given the guide text (see worker.ts). */
export const deployed = (docs: string) =>
  createApp({ store: (c) => sqlStore(c.env.DB), adminKeyHash: (c) => c.env.ADMIN_KEY_SHA256, docs });
