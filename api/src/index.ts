// Agent Hacker API. Routes follow PLAN.md "API". Reads are open; writes
// (step 4 and 5) need a scoped key. Callers never send SQL.

import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { DOC_TYPES, ARTICLE_KINDS } from "@agent-hacker/core";
import { sqlStore, type Store } from "./store.ts";

type Env = { Bindings: { DB: D1Database } };
type C = Context<Env>;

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

export function createApp(storeFor: (c: C) => Store) {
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

  app.get("/health", (c) => c.json({ ok: true, version: "v2-step2" }));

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

  // Step 4: feed, sitemap, publish, keys. Step 5: submit, review.
  app.get("/feed.xml", notYet(4));
  app.get("/sitemap.xml", notYet(4));
  app.post("/publish", notYet(4));
  app.post("/submit", notYet(5));
  app.post("/review/:id", notYet(5));
  app.post("/keys", notYet(4));

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  return app;
}

export default createApp((c) => sqlStore(c.env.DB));
