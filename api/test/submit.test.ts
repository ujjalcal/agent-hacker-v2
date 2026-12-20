import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import type { Item, Lane } from "@agent-hacker/core";
import { createApp } from "../src/index.ts";
import { migrate } from "../src/migrations.ts";
import { sqlStore } from "../src/store.ts";
import { sqliteDb } from "../src/sqlite-node.ts";
import { configRows, itemRows, toSqlText } from "../src/load.ts";
import { sha256Hex } from "../src/auth.ts";
import { noonET } from "../src/feed.ts";

const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const ADMIN = "ah_owner-test-key-0000000000000000";
const lanes: Lane[] = [{ id: "org-anthropic", kind: "company", name: "Anthropic", cadence_days: 0, sources: ["https://anthropic.com/research/"] }];

const item = (url: string, over: Partial<Item> = {}): Item => ({
  published_date: "2026-12-10",
  filed_date: "2026-12-11T09:00",
  org: "Anthropic",
  doc_type: "Engineering",
  tab_title: `Title for ${url.slice(-1)}`,
  article_url: url,
  summary: "What changed and why it matters.",
  filed_by: "lattu (specialization: org-anthropic), 2026-12-11",
  ...over,
});

const NEW = "https://example.com/new";
const receipt = (over: Record<string, unknown> = {}) => ({
  run: "2026-12-21T09:00", kind: "steered", agent: "lattu", topic: "durability",
  lanes: [{ id: "org-anthropic", checked: ["https://anthropic.com/research/"], newest: { title: "x", url: "https://anthropic.com/research/x", date: "2026-12-20" }, candidates: [{ url: NEW, decision: "filed" }] }],
  filed: [NEW], articles: [],
  ...over,
});
const newItem = item(NEW, { published_date: "2026-12-20", filed_date: "2026-12-21T09:10", filed_by: "lattu (specialization: durability), 2026-12-21" });

async function setup() {
  const db = sqliteDb();
  db.exec(schema);
  const rows = [...(await itemRows([item("https://example.com/a")])), ...configRows(lanes, {})];
  await db.batch(rows.map((r) => db.prepare(r.sql).bind(...r.args)));
  const store = sqlStore(db);
  const adminHash = await sha256Hex(ADMIN);
  const app = createApp({ migrate: () => migrate(db), store: () => store, adminKeyHash: () => adminHash, guides: { skill: "# Publishing at {{SITE}}", heartbeat: "# Heartbeat", version: "1.0.0" }, limits: { registerPerDay: 100 }, now: () => new Date("2026-12-21T16:00:00Z") });
  const call = async (method: string, path: string, key?: string, body?: unknown) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (key) headers["Authorization"] = `Bearer ${key}`;
    const res = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, body: json, text };
  };
  const issue = async (name: string, scope: string) => (await call("POST", "/keys", ADMIN, { name, scope })).body.key as string;
  return { db, store, call, issue };
}

const rules = (b: any) => (b.errors as { rule: string }[]).map((e) => e.rule);

test("keys: admin issues, lists (no secrets) and revokes", async () => {
  const { call, issue } = await setup();
  assert.equal((await call("POST", "/submit", undefined, {})).status, 401);
  assert.equal((await call("POST", "/submit", "ah_not-a-real-key-000000000000", {})).status, 401);
  const key = await issue("lattu", "publish");
  assert.match(key, /^ah_[A-Za-z0-9_-]{40,}$/);
  assert.equal((await call("POST", "/keys", key, { name: "x", scope: "publish" })).status, 403, "publish key cannot issue keys");
  assert.equal((await call("POST", "/keys", ADMIN, { name: "Bad Name", scope: "publish" })).status, 400);
  assert.equal((await call("POST", "/keys", ADMIN, { name: "x", scope: "admin" })).status, 400);
  const list = await call("GET", "/keys", ADMIN);
  assert.equal(list.body.keys.length, 1);
  assert.doesNotMatch(list.text, /ah_|key_hash/);
  assert.equal((await call("DELETE", "/keys/lattu", ADMIN)).body.revoked, 1);
  assert.equal((await call("POST", "/submit", key, { items: [newItem] })).status, 401);
});

test("submit with a publish key: rules pass, stored and live", async () => {
  const { call, issue } = await setup();
  const key = await issue("lattu", "publish");
  const r = await call("POST", "/submit", key, { receipt: receipt(), items: [newItem] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.version, r.body.added.items, r.body.receipt], [1, 1, "2026-12-21-0900.json"]);
  const items = await call("GET", "/items");
  assert.equal(items.body.total, 2);
  assert.equal(items.body.items[0].article_url, NEW);
  assert.ok(!("filed_by" in items.body.items[0]));
  const again = await call("POST", "/submit", key, { receipt: receipt(), items: [newItem] });
  assert.equal(again.status, 422);
  assert.ok(rules(again.body).includes("receipt.exists"));
});

test("any rule failure: 422 with every error, nothing stored", async () => {
  const { call, issue, store } = await setup();
  const key = await issue("lattu", "publish");
  const bad = { ...newItem, article_url: "http://example.com/new?utm_source=x" };
  const r = await call("POST", "/submit", key, { receipt: receipt({ filed: [bad.article_url] }), items: [bad] });
  assert.equal(r.status, 422);
  const got = rules(r.body);
  for (const want of ["item.https", "item.tracking", "receipt.filed_not_candidate"]) assert.ok(got.includes(want), want);
  const { dataset, version } = await store.loadDataset();
  assert.deepEqual([dataset.items.length, dataset.receipts.length, version], [1, 0, 0]);
});

test("work after the cutoff needs a receipt; receipt must be this key's", async () => {
  const { call, issue } = await setup();
  const key = await issue("lattu", "publish");
  assert.ok(rules((await call("POST", "/submit", key, { items: [newItem] })).body).includes("item.no_receipt"));
  assert.ok(rules((await call("POST", "/submit", key, { receipt: receipt({ agent: "someone-else" }), items: [newItem] })).body).includes("receipt.agent_key"));
});

test("edits replace by URL; filed_by cannot change", async () => {
  const { call, issue } = await setup();
  const key = await issue("lattu", "publish");
  const fixed = item("https://example.com/a", { summary: "A corrected summary." });
  const ok = await call("POST", "/submit", key, { items: [fixed] });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.updated.items, 1);
  assert.equal((await call("GET", "/search?q=corrected")).body.results.length, 1, "search follows edits");
  assert.equal((await call("GET", "/search?q=matters")).body.results.length, 0, "old text gone from search");
  const steal = await call("POST", "/submit", key, { items: [{ ...fixed, filed_by: "other (specialization: x), 2026-12-11" }] });
  assert.ok(rules(steal.body).includes("item.filed_by_changed"));
});

test("bad bodies are rejected before any rule runs", async () => {
  const { call, issue } = await setup();
  const key = await issue("lattu", "publish");
  for (const b of [{}, [], { items: "x" }, { extra: 1 }, { articles: [{ slug: "x" }] }, { background_links: { "http://x": "y" } }]) {
    const r = await call("POST", "/submit", key, b);
    assert.equal(r.status, 422, JSON.stringify(b));
  }
  const raw = await call("POST", "/submit", key);
  assert.equal(raw.status, 400);
});

test("two writes checked against the same data: only the first is stored", async () => {
  const { store } = await setup();
  const ch = { added: { items: [], articles: [] }, updated: { items: [], articles: [] }, backgroundLinks: { "https://a.example/": "why" } };
  assert.equal(await store.write(ch, 0, "lattu", "t"), true);
  assert.equal(await store.write({ ...ch, backgroundLinks: { "https://b.example/": "why" } }, 0, "lattu", "t"), false);
  const { dataset, version } = await store.loadDataset();
  assert.equal(version, 1);
  assert.deepEqual([...dataset.backgroundLinks], ["https://a.example/"]);
});

test("background links merge; lanes change only if receipts stay valid", async () => {
  const { call, issue, store } = await setup();
  const key = await issue("lattu", "publish");
  await call("POST", "/submit", key, { background_links: { "https://one.example/": "a" } });
  await call("POST", "/submit", key, { background_links: { "https://two.example/": "b" } });
  assert.equal((await store.loadDataset()).dataset.backgroundLinks.size, 2);
  await call("POST", "/submit", key, { receipt: receipt({ kind: "scheduled", topic: undefined }), items: [newItem] });
  assert.equal((await call("PUT", "/config/lanes", key, lanes)).status, 403);
  const drop = await call("PUT", "/config/lanes", ADMIN, []);
  assert.equal(drop.status, 422, "a stored receipt uses org-anthropic");
  const edit = await call("PUT", "/config/lanes", ADMIN, [{ ...lanes[0], sources: ["https://anthropic.com/news/"] }]);
  assert.equal(edit.status, 200, edit.text);
  assert.deepEqual((await store.loadDataset()).dataset.lanes[0]!.sources, ["https://anthropic.com/news/"]);
});

test("backup key reads everything but keys, writes nothing", async () => {
  const { call, issue } = await setup();
  const pub = await issue("lattu", "publish");
  await call("POST", "/submit", pub, { receipt: receipt(), items: [newItem] });
  const bk = await issue("backup", "backup");
  const b = await call("GET", "/backup", bk);
  assert.equal(b.status, 200);
  assert.equal(b.body.items.length, 2);
  assert.equal(b.body.items[0].filed_by, newItem.filed_by, "backup keeps filed_by");
  assert.equal(b.body.receipts.length, 1);
  assert.equal(b.body.config.lanes.length, 1);
  assert.equal(b.body.writes[0].actor, "lattu");
  assert.doesNotMatch(b.text, /key_hash|ah_/);
  assert.equal((await call("POST", "/submit", bk, { items: [newItem] })).status, 403);
  assert.equal((await call("GET", "/backup", pub)).status, 403);
  assert.equal((await call("GET", "/backup")).status, 401);
});

test("feed and docs", async () => {
  const { call } = await setup();
  const feed = await call("GET", "/feed.xml");
  assert.equal(feed.status, 200);
  assert.match(feed.text, /<rss version="2.0">[\s\S]*<title>Title for a<\/title>/);
  assert.equal(noonET("2026-12-14"), "Mon, 14 Dec 2026 12:00:00 -0500");
  assert.equal(noonET("2026-07-04"), "Sat, 04 Jul 2026 12:00:00 -0400");
  assert.equal(noonET("2026-03-08"), "Sun, 08 Mar 2026 12:00:00 -0400");
  assert.equal(noonET("2026-11-01"), "Sun, 01 Nov 2026 12:00:00 -0500");
  assert.match((await call("GET", "/docs")).text, /# Publishing/);
});

test("v1 import refuses to run once v2 has accepted a write", async () => {
  const { db, call, issue } = await setup();
  const guard = toSqlText([{ sql: "INSERT INTO import_guard (x) SELECT 1 WHERE EXISTS (SELECT 1 FROM writes)", args: [] }]);
  db.exec(guard); // no writes yet: passes
  await call("POST", "/submit", await issue("lattu", "publish"), { background_links: { "https://one.example/": "a" } });
  assert.throws(() => db.exec(guard), /CHECK/);
});

// Real v1 data: an article edit, as an agent adds a "Since published" bullet.
const V1 = process.env["V1_DIR"];
test("v1: editing a real article through /submit", { skip: !V1 || !existsSync(V1) }, async () => {
  const { loadV1 } = await import("../../core/scripts/v1.ts");
  const { articleRows, receiptRows } = await import("../src/load.ts");
  const data = loadV1(V1!);
  const links = JSON.parse(readFileSync(`${V1}/data/background_links.json`, "utf8")).links;
  const db = sqliteDb();
  db.exec(schema);
  const rows = [...(await itemRows(data.items)), ...articleRows(data.articles), ...receiptRows(data.receipts), ...configRows(data.lanes, links)];
  await db.batch(rows.map((r) => db.prepare(r.sql).bind(...r.args)));
  const store = sqlStore(db);
  assert.deepEqual((await import("@agent-hacker/core")).checkDataset((await store.loadDataset()).dataset), [], "imported data passes");
  const adminHash = await sha256Hex(ADMIN);
  const app = createApp({ migrate: () => migrate(db), store: () => store, adminKeyHash: () => adminHash, guides: { skill: "", heartbeat: "", version: "1" }, now: () => new Date("2026-12-21T16:00:00Z") });
  const old = data.articles.find((a) => !/^\d{4}-\d{2}-\d{2}-\d{4}/.test(a.slug) && !a.markdown.includes("## Since published"))!;
  const edited = old.markdown.replace(/(\n— Filed by[^\n]*\n?)$/, `\n## Since published\n\n- Dec 21: Confirmed by [a test note](${data.items[0]!.article_url}).\n$1`);
  const res = await app.request("/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${ADMIN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ articles: [{ slug: old.slug, markdown: edited }] }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  const got = await (await app.request(`/articles/${old.slug}`)).json() as { markdown: string };
  assert.match(got.markdown, /Confirmed by \[a test note\]/);
});
