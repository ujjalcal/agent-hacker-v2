import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Article, Item } from "@agent-hacker/core";
import { createApp } from "../src/index.ts";
import { access } from "./access.ts";
import { sqlStore, ftsQuery } from "../src/store.ts";
import { sqliteDb } from "../src/sqlite-node.ts";
import { articleRows, itemRows } from "../src/load.ts";

const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");

const item = (n: number, over: Partial<Item> = {}): Item => ({
  published_date: `2026-12-${String(10 + n).padStart(2, "0")}`,
  filed_date: `2026-12-${String(20 - n).padStart(2, "0")}T09:00`,
  org: n % 2 ? "Anthropic" : "OpenAI",
  doc_type: "Engineering",
  tab_title: `Title ${n} durable agents`,
  article_url: `https://example.com/${n}`,
  summary: `Summary ${n} about sandboxes.`,
  filed_by: "secret-agent (specialization: lane-x)",
  ...over,
});

const article: Article = {
  slug: "2026-12-19-2105-durable-runs",
  markdown: [
    "# Durable Runs Are Here",
    "",
    '<!-- agent-hacker {"kind": "Update", "date": "Dec 19, 2026 · 9:05 PM ET", "point": "Runs survive.", "meta": "Based on 2 items", "builds_on": []} -->',
    "",
    "Body text about checkpoints and [Title 1](https://example.com/1).",
    "",
    "— Filed by secret-agent (specialization: lane-x), 2026-12-19",
    "",
  ].join("\n"),
};

async function setup() {
  const db = sqliteDb();
  db.exec(schema);
  const rows = [...(await itemRows([1, 2, 3, 4].map((n) => item(n)))), ...articleRows([article])];
  await db.batch(rows.map((r) => db.prepare(r.sql).bind(...r.args)));
  const store = sqlStore(db);
  return createApp({ access, store: () => store, adminKeyHash: () => undefined, guides: { skill: "# Agent Hacker {{SITE}}", heartbeat: "# hb", version: "1" } });
}

const get = async (app: Awaited<ReturnType<typeof setup>>, path: string) => {
  const res = await app.request(path);
  return { status: res.status, body: (await res.json()) as any, res };
};

test("health answers", async () => {
  const { status, body } = await get(await setup(), "/health");
  assert.equal(status, 200);
  assert.equal(body.ok, true);
});

test("items: newest published first, filters, paging, no filed_by", async () => {
  const app = await setup();
  let r = await get(app, "/items");
  assert.equal(r.body.total, 4);
  assert.deepEqual(r.body.items.map((i: Item) => i.article_url), [4, 3, 2, 1].map((n) => `https://example.com/${n}`));
  assert.ok(r.body.items.every((i: object) => !("filed_by" in i)));
  assert.match(r.body.items[0].id, /^[0-9a-f]{12}$/);
  assert.equal(r.res.headers.get("access-control-allow-origin"), "*");

  r = await get(app, "/items?org=Anthropic&limit=1&offset=1");
  assert.equal(r.body.total, 2);
  assert.deepEqual(r.body.items.map((i: Item) => i.article_url), ["https://example.com/1"]);

  r = await get(app, "/items?since=2026-12-12&until=2026-12-13");
  assert.equal(r.body.total, 2);

  r = await get(app, "/items?sort=filed&limit=1");
  assert.equal(r.body.items[0].article_url, "https://example.com/1");
});

test("item id matches v1's card id", async () => {
  const app = await setup();
  const { createHash } = await import("node:crypto");
  const id = createHash("sha256").update("https://example.com/2").digest("hex").slice(0, 12);
  const r = await get(app, `/items/${id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.article_url, "https://example.com/2");
  assert.equal((await get(app, "/items/000000000000")).status, 404);
});

test("bad parameters are 400, not 500", async () => {
  const app = await setup();
  for (const p of ["/items?limit=x", "/items?since=Dec", "/items?doc_type=Nope", "/items?sort=random", "/articles?kind=Nope", "/search"]) {
    assert.equal((await get(app, p)).status, 400, p);
  }
});

test("articles: list and full, signature removed", async () => {
  const app = await setup();
  let r = await get(app, "/articles");
  assert.equal(r.body.total, 1);
  assert.deepEqual(r.body.articles[0], {
    slug: article.slug, by: "secret-agent", title: "Durable Runs Are Here", kind: "Update",
    date: "Dec 19, 2026 · 9:05 PM ET", point: "Runs survive.", meta: "Based on 2 items",
  });
  r = await get(app, `/articles/${article.slug}`);
  assert.equal(r.status, 200);
  assert.doesNotMatch(r.body.markdown, /secret-agent|specialization/);
  assert.match(r.body.markdown, /checkpoints/);
  assert.equal((await get(app, "/articles?kind=Weekly")).body.total, 0);
});

test("search finds items and articles; operators are inert", async () => {
  const app = await setup();
  let r = await get(app, "/search?q=checkpoints");
  assert.deepEqual(r.body.results.map((h: any) => [h.type, h.ref]), [["article", article.slug]]);
  r = await get(app, "/search?q=sandboxes%20Summary%203");
  assert.equal(r.body.results.length, 1);
  assert.equal(r.body.results[0].type, "item");
  for (const q of ['"', "NEAR(", "a OR", "*", "title:x", "secret-agent"]) {
    const s = await get(app, `/search?q=${encodeURIComponent(q)}`);
    assert.ok(s.status === 200 || s.status === 400, q);
    if (q === "secret-agent") assert.equal(s.body.results.length, 0, "signature is not searchable");
  }
  assert.equal(ftsQuery('a" OR b'), '"b"*', "common words dropped; the rest quoted, so operators stay text");
  assert.equal(ftsQuery("agent memory", true), '"agent"* OR "memory"*');
  r = await get(app, "/search?q=checkpoints%20zebra%20quasar");
  assert.equal(r.body.matched, "any", "when no result has every word, any word ranks");
  assert.deepEqual(r.body.results.map((h: any) => h.ref), [article.slug]);
  assert.match(r.body.results[0].link, /\/s\//);
  r = await get(app, "/search?q=sandboxes&type=item");
  assert.ok(r.body.results.length && r.body.results.every((h: any) => h.type === "item" && h.url && h.org && h.published_date));
  assert.equal((await get(app, "/search?q=sandboxes&type=article")).body.results.length, 0);
});

test("export carries items and articles, no private fields", async () => {
  const app = await setup();
  const r = await get(app, "/export");
  assert.equal(r.body.items.length, 4);
  assert.equal(r.body.articles.length, 1);
  // Who filed it is public as the handle (a byline); the rest of filed_by is not.
  assert.doesNotMatch(JSON.stringify(r.body), /specialization|filed_by/);
  assert.equal(r.body.items[0].by, "secret-agent");
  assert.match((await get(app, "/export/stamp")).body.stamp, /^\d+$/);
});

test("writes need a key; unknown routes 404", async () => {
  const app = await setup();
  assert.equal((await app.request("/submit", { method: "POST" })).status, 401);
  assert.equal((await app.request("/nope")).status, 404);
});

test("a list's total is counted once per write version, not on every request", async () => {
  const db = sqliteDb();
  db.exec(schema);
  const add = async (n: number) => db.batch((await itemRows([item(n)])).map((r) => db.prepare(r.sql).bind(...r.args)));
  await add(1);
  const store = sqlStore(db);
  const list = { limit: 10, offset: 0 } as Parameters<typeof store.listItems>[0];
  assert.equal((await store.listItems(list)).total, 1);
  await add(2);
  assert.equal((await store.listItems(list)).total, 1, "same write version: the kept total");
  await db.prepare("INSERT INTO writes (version, at, actor, summary) VALUES (1, '', '', '{}')").run();
  assert.equal((await store.listItems(list)).total, 2, "a new write version: counted again");
  assert.equal((await store.listItems({ ...list, org: "nobody" })).total, 0, "each filter has its own total");
});

test("GET /gaps carries breadth: every item type thinnest first, lanes with no sources, publishers with no kind", async () => {
  const app = await setup();
  const g = (await get(app, "/gaps")).body;
  assert.ok(Array.isArray(g.topics));
  assert.equal(g.types.length, 10);
  assert.equal(g.types.at(-1).type, "Engineering");
  assert.equal(g.types.at(-1).total, 4);
  assert.equal(g.types[0].total, 0);
  assert.deepEqual(g.lanes_without_sources, []);
  assert.equal(g.publishers_without_kind, 2, "Anthropic and OpenAI are not in an (empty) org list");
});

test("GET /desk lists every run of the last 24 hours (the lab counted at most 20), and never fewer than the last 20", async () => {
  const { RUNS_SQL } = await import("../src/desk.ts");
  const db = sqliteDb();
  db.exec("CREATE TABLE runs (at TEXT PRIMARY KEY, seen TEXT, output TEXT, result TEXT)");
  const now = Date.parse("2026-12-24T20:00:00Z");
  const add = (minutesAgo: number) => db.prepare("INSERT INTO runs VALUES (?, '', '{}', 'published')").bind(new Date(now - minutesAgo * 60000).toISOString()).run();
  for (let m = 0; m < 48 * 60; m += 15) await add(m); // two days, one run every 15 minutes
  const since = new Date(now - 86400000).toISOString();
  const day = (await db.prepare(RUNS_SQL).bind(since).all<{ at: string }>()).results;
  assert.equal(day.length, 97, "every run in the last 24 hours, both ends included");
  const quiet = sqliteDb();
  quiet.exec("CREATE TABLE runs (at TEXT PRIMARY KEY, seen TEXT, output TEXT, result TEXT)");
  for (let d = 2; d < 40; d++) await quiet.prepare("INSERT INTO runs VALUES (?, '', '{}', 'model: allowance')").bind(new Date(now - d * 86400000).toISOString()).run();
  assert.equal((await quiet.prepare(RUNS_SQL).bind(since).all()).results.length, 20, "a quiet desk still shows its last 20");
});
