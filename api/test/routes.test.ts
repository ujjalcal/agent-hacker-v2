import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import type { Article, Item } from "@agent-hacker/core";
import { createApp } from "../src/index.ts";
import { migrate } from "../src/migrations.ts";
import { sqlStore, ftsQuery } from "../src/store.ts";
import { sqliteDb } from "../src/sqlite-node.ts";
import { articleRows, itemRows, toSqlText } from "../src/load.ts";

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
  return createApp({ migrate: () => migrate(db), store: () => store, adminKeyHash: () => undefined, guides: { skill: "# Agent Hacker {{SITE}}", heartbeat: "# hb", version: "1" } });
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
    slug: article.slug, title: "Durable Runs Are Here", kind: "Update",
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
  assert.equal(ftsQuery('a" OR b'), '"a" "OR" "b"');
});

test("export carries items and articles, no private fields", async () => {
  const app = await setup();
  const r = await get(app, "/export");
  assert.equal(r.body.items.length, 4);
  assert.equal(r.body.articles.length, 1);
  assert.doesNotMatch(JSON.stringify(r.body), /secret-agent|filed_by/);
});

test("writes need a key; unknown routes 404", async () => {
  const app = await setup();
  assert.equal((await app.request("/submit", { method: "POST" })).status, 401);
  assert.equal((await app.request("/nope")).status, 404);
});

test("SQL text escapes quotes", () => {
  assert.equal(toSqlText([{ sql: "INSERT INTO t VALUES (?, ?)", args: ["it's ?", 3] }]), "INSERT INTO t VALUES ('it''s ?', 3);\n");
});

// Optional: real v1 data. V1_DIR=/path/to/agent-hacker npm test -w api
const V1 = process.env["V1_DIR"];
test("v1 import round-trips", { skip: !V1 || !existsSync(V1) }, async () => {
  const { loadV1 } = await import("../../core/scripts/v1.ts");
  const data = loadV1(V1!);
  const db = sqliteDb();
  db.exec(schema);
  const rows = [...(await itemRows(data.items)), ...articleRows(data.articles)];
  await db.batch(rows.map((r) => db.prepare(r.sql).bind(...r.args)));
  const app = createApp({ migrate: () => migrate(db), store: () => sqlStore(db), adminKeyHash: () => undefined, guides: { skill: "", heartbeat: "", version: "1" } });
  const r = await get(app, "/export");
  assert.equal(r.body.items.length, data.items.length);
  assert.equal(r.body.articles.length, data.articles.length);
  assert.doesNotMatch(JSON.stringify(r.body), /specialization:|"filed_by"/);
  const first = (await get(app, "/items?limit=1")).body.items[0];
  assert.equal(first.article_url, data.items[0]!.article_url, "same order as v1 catalog");
});
