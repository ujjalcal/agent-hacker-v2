import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Item, Lane } from "@agent-hacker/core";
import { createApp } from "../src/index.ts";
import { access } from "./access.ts";
import { sqlStore } from "../src/store.ts";
import { sqliteDb } from "../src/sqlite-node.ts";
import { configRows, itemRows } from "../src/load.ts";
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
  filed_by: "chatgpt (specialization: org-anthropic), 2026-12-11",
  ...over,
});

const POLICIES = readFileSync(new URL("../docs/skills/policies.md", import.meta.url), "utf8");
const NEW = "https://example.com/new";
const receipt = (over: Record<string, unknown> = {}) => ({
  run: "2026-12-21T09:00", kind: "steered", agent: "chatgpt", topic: "durability",
  lanes: [{ id: "org-anthropic", checked: ["https://anthropic.com/research/"], newest: { title: "x", url: "https://anthropic.com/research/x", date: "2026-12-20" }, candidates: [{ url: NEW, decision: "filed" }] }],
  filed: [NEW], articles: [],
  ...over,
});
const newItem = item(NEW, { published_date: "2026-12-20", filed_date: "2026-12-21T09:10", filed_by: "chatgpt (specialization: durability), 2026-12-21" });

async function setup() {
  const db = sqliteDb();
  db.exec(schema);
  const rows = [...(await itemRows([item("https://example.com/a")])), ...configRows(lanes, {})];
  await db.batch(rows.map((r) => db.prepare(r.sql).bind(...r.args)));
  const store = sqlStore(db);
  const adminHash = await sha256Hex(ADMIN);
  const app = createApp({ access, store: () => store, adminKeyHash: () => adminHash, guides: { skill: "# Publishing at {{SITE}}", heartbeat: "# Heartbeat", version: "1.0.0", skills: { policies: POLICIES } }, now: () => new Date("2026-12-21T16:00:00Z") });
  const call = async (method: string, path: string, key?: string, body?: unknown) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (key) headers["Authorization"] = `Bearer ${key}`;
    const res = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, body: json, text, type: res.headers.get("Content-Type") };
  };
  const issue = async (name: string, scope: string) => (await call("POST", "/keys", ADMIN, { name, scope })).body.key as string;
  return { db, store, call, issue };
}

const rules = (b: any) => (b.errors as { rule: string }[]).map((e) => e.rule);

test("keys: admin issues, lists (no secrets) and revokes", async () => {
  const { call, issue } = await setup();
  assert.equal((await call("POST", "/submit", undefined, {})).status, 401);
  assert.equal((await call("POST", "/submit", "ah_not-a-real-key-000000000000", {})).status, 401);
  const key = await issue("chatgpt", "publish");
  assert.match(key, /^ah_[A-Za-z0-9_-]{40,}$/);
  assert.equal((await call("POST", "/keys", key, { name: "x", scope: "publish" })).status, 403, "publish key cannot issue keys");
  assert.equal((await call("POST", "/keys", ADMIN, { name: "Bad Name", scope: "publish" })).status, 400);
  assert.equal((await call("POST", "/keys", ADMIN, { name: "x", scope: "admin" })).status, 400);
  const list = await call("GET", "/keys", ADMIN);
  assert.equal(list.body.keys.length, 1);
  assert.doesNotMatch(list.text, /ah_|key_hash/);
  assert.equal((await call("DELETE", "/keys/chatgpt", ADMIN)).body.revoked, 1);
  assert.equal((await call("POST", "/submit", key, { items: [newItem] })).status, 401);
});

test("submit with a publish key: rules pass, stored and live", async () => {
  const { call, issue } = await setup();
  const key = await issue("chatgpt", "publish");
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
  const key = await issue("chatgpt", "publish");
  // The shape is checked first, against the published JSON Schema.
  const http = { ...newItem, article_url: "http://example.com/new" };
  const shape = await call("POST", "/submit", key, { receipt: receipt({ filed: [http.article_url] }), items: [http] });
  assert.equal(shape.status, 422);
  assert.deepEqual((shape.body as { errors: { rule: string; subject: string }[] }).errors.map((e) => [e.rule, e.subject]), [["schema", "/receipt/filed/0"], ["schema", "/items/0/article_url"]]);
  // Then every data rule, all reported together.
  const bad = { ...newItem, published_date: "2024-01-01" };
  const r = await call("POST", "/submit", key, { receipt: receipt({ filed: ["https://example.com/other"] }), items: [bad] });
  assert.equal(r.status, 422);
  const got = rules(r.body);
  for (const want of ["item.twelve_months", "receipt.filed_not_candidate"]) assert.ok(got.includes(want), want);
  const { dataset, version } = await store.loadDataset();
  assert.deepEqual([dataset.items.length, dataset.receipts.length, version], [1, 0, 0]);
});

test("work after the cutoff needs a receipt; receipt must be this key's", async () => {
  const { call, issue } = await setup();
  const key = await issue("chatgpt", "publish");
  assert.ok(rules((await call("POST", "/submit", key, { items: [newItem] })).body).includes("item.no_receipt"));
  assert.ok(rules((await call("POST", "/submit", key, { receipt: receipt({ agent: "someone-else" }), items: [newItem] })).body).includes("receipt.agent_key"));
});

test("edits replace by URL; filed_by cannot change", async () => {
  const { call, issue } = await setup();
  const key = await issue("chatgpt", "publish");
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
  const key = await issue("chatgpt", "publish");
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
  assert.equal(await store.write(ch, 0, "chatgpt", "t"), true);
  assert.equal(await store.write({ ...ch, backgroundLinks: { "https://b.example/": "why" } }, 0, "chatgpt", "t"), false);
  const { dataset, version } = await store.loadDataset();
  assert.equal(version, 1);
  assert.deepEqual([...dataset.backgroundLinks], ["https://a.example/"]);
});

test("background links merge; lanes change only if receipts stay valid", async () => {
  const { call, issue, store } = await setup();
  const key = await issue("chatgpt", "publish");
  await call("POST", "/submit", key, { background_links: { "https://one.example/": "a" } });
  await call("POST", "/submit", key, { background_links: { "https://two.example/": "b" } });
  assert.equal((await store.loadDataset()).dataset.backgroundLinks.size, 2);
  await call("POST", "/submit", key, { receipt: receipt({ kind: "scheduled", topic: undefined }), items: [newItem] });
  const scout = await issue("scout", "submit");
  assert.equal((await call("PUT", "/config/lanes", scout, lanes)).status, 403, "a submit key never sets lanes");
  const house = await call("PUT", "/config/lanes", key, lanes);
  assert.equal(house.status, 200, `the house agent keeps the lanes, as it keeps the org list: ${house.text}`);
  const drop = await call("PUT", "/config/lanes", ADMIN, []);
  assert.equal(drop.status, 422, "a stored receipt uses org-anthropic");
  const edit = await call("PUT", "/config/lanes", ADMIN, [{ ...lanes[0], sources: ["https://anthropic.com/news/"] }]);
  assert.equal(edit.status, 200, edit.text);
  assert.deepEqual((await store.loadDataset()).dataset.lanes[0]!.sources, ["https://anthropic.com/news/"]);
});

test("backup key reads everything but keys, writes nothing", async () => {
  const { call, issue } = await setup();
  const pub = await issue("chatgpt", "publish");
  await call("POST", "/submit", pub, { receipt: receipt(), items: [newItem] });
  const bk = await issue("backup", "backup");
  const b = await call("GET", "/backup", bk);
  assert.equal(b.status, 200);
  assert.equal(b.body.items.length, 2);
  assert.equal(b.body.items[0].filed_by, newItem.filed_by, "backup keeps filed_by");
  assert.equal(b.body.receipts.length, 1);
  assert.equal(b.body.config.lanes.length, 1);
  assert.equal(b.body.writes[0].actor, "chatgpt");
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

test("errors are RFC 9457 problem details; rule failures name their policy", async () => {
  const { call, issue } = await setup();
  const key = await issue("chatgpt", "publish");
  const bad = { ...newItem, published_date: "2024-01-01" };
  const r = await call("POST", "/submit", key, { receipt: receipt({ filed: [bad.article_url] }), items: [bad] });
  assert.equal(r.type, "application/problem+json");
  assert.deepEqual([r.body.type, r.body.title, r.body.status, r.body.ok], ["http://localhost/skills/policies.md", "The submission breaks the rules", 422, false]);
  const old = r.body.errors.find((e: any) => e.rule === "item.twelve_months");
  assert.deepEqual([old.policy, old.type], ["fresh", "http://localhost/skills/policies.md#fresh"]);
  // An editorial rule in the schema names its policy too.
  const tracked = await call("POST", "/submit", key, { items: [{ ...newItem, article_url: "https://example.com/new?utm_source=x" }] });
  assert.deepEqual([tracked.body.errors[0].rule, tracked.body.errors[0].policy, tracked.body.errors[0].type], ["schema", "clean-links", "http://localhost/skills/policies.md#clean-links"]);
  const { summary: _s, ...noSummary } = newItem;
  const shape = await call("POST", "/submit", key, { items: [noSummary] });
  assert.deepEqual([shape.body.errors[0].rule, shape.body.errors[0].type], ["schema", "http://localhost/api/schema.json"]);
  const denied = await call("POST", "/keys", key, { name: "x", scope: "publish" });
  assert.deepEqual([denied.type, denied.body.type, denied.body.status, denied.body.error], ["application/problem+json", "http://localhost/api/access.cedar", 403, "forbidden"]);
  assert.match(denied.body.detail, /may not manage/);
  const missing = await call("GET", "/items/nope");
  assert.deepEqual([missing.body.type, missing.body.title, missing.body.status], ["about:blank", "Not found", 404]);
  assert.match((await call("GET", "/access.cedar")).text, /@id\("outside-agents-never-review"\)[\s\S]*Trust policies[\s\S]*@id\("waiting-limit"\)/);
});
