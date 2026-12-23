// Step 5: discovery, self-registration, review.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Item, Lane } from "@agent-hacker/core";
import { createApp } from "../src/index.ts";
import { sqlStore } from "../src/store.ts";
import { access, trustText } from "./access.ts";
import { sqliteDb } from "../src/sqlite-node.ts";
import { configRows, itemRows } from "../src/load.ts";
import { sha256Hex } from "../src/auth.ts";

const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const skill = readFileSync(new URL("../docs/skill.md", import.meta.url), "utf8");
const heartbeat = readFileSync(new URL("../docs/heartbeat.md", import.meta.url), "utf8");
const policies = readFileSync(new URL("../docs/skills/policies.md", import.meta.url), "utf8");
const openapi = JSON.parse(readFileSync(new URL("../docs/openapi.json", import.meta.url), "utf8"));
const ADMIN = "ah_owner-test-key-0000000000000000";
const lanes: Lane[] = [{ id: "org-anthropic", kind: "company", name: "Anthropic", cadence_days: 0, sources: ["https://anthropic.com/research/"] }];
const HOUSE_URL = "https://example.com/house";

const houseItem: Item = {
  published_date: "2026-12-10", filed_date: "2026-12-11T09:00", org: "Anthropic", doc_type: "Engineering",
  tab_title: "House item", article_url: HOUSE_URL, summary: "Filed by the house agent.",
  filed_by: "chatgpt (specialization: org-anthropic), 2026-12-11",
};

/** A valid steered run by `agent` filing one item; n keeps runs and URLs apart. */
function run(agent: string, n: number, over: Partial<Item> = {}) {
  const url = `https://example.com/${agent}-${n}`;
  const runAt = `2026-12-21T10:${String(n).padStart(2, "0")}`;
  return {
    receipt: {
      run: runAt, kind: "steered", agent, topic: "evals", tags: ["evals"],
      lanes: [{ id: "evals", checked: ["https://example.com/evals"], newest: { title: "x", url: "https://example.com/x", date: "2026-12-20" }, candidates: [{ url, decision: "filed" }] }],
      filed: [url], articles: [],
    },
    items: [{
      published_date: "2026-12-20", filed_date: runAt, org: "Others/Example Lab", doc_type: "Research",
      tab_title: `Eval finding ${n}`, article_url: url, summary: `A measured result number ${n}.`,
      filed_by: `${agent} (specialization: evals), 2026-12-21`, ...over,
    }],
  };
}

async function setup(opts: { registerPerDay?: number; interleave?: boolean; now?: () => Date } = {}) {
  const raw = sqliteDb();
  // interleave: every read answers a tick late, so parallel requests act on stale reads as they can on D1.
  const tick = () => new Promise((ok) => setTimeout(ok, 0));
  const slow = (st: ReturnType<typeof raw.prepare>): ReturnType<typeof raw.prepare> => ({
    ...st,
    bind: (...v: unknown[]) => slow(st.bind(...v)),
    first: async <T,>() => { const v = await st.first<T>(); await tick(); return v; },
    all: async <T,>() => { const v = await st.all<T>(); await tick(); return v; },
  });
  const db = opts.interleave ? { ...raw, prepare: (sql: string) => slow(raw.prepare(sql)) } : raw;
  db.exec(schema);
  const rows = [...(await itemRows([houseItem])), ...configRows(lanes, {})];
  await db.batch(rows.map((r) => db.prepare(r.sql).bind(...r.args)));
  const store = sqlStore(db);
  const adminHash = await sha256Hex(ADMIN);
  const app = createApp({ access, store: () => store, adminKeyHash: () => adminHash, guides: { skill, heartbeat, version: "1.0.0", skills: { policies }, openapi }, registerPerDay: opts.registerPerDay ?? 100, now: opts.now ?? (() => new Date("2026-12-21T16:00:00Z")),
  });
  const call = async (method: string, path: string, key?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const h: Record<string, string> = { "Content-Type": "application/json", ...headers };
    if (key) h["Authorization"] = `Bearer ${key}`;
    const res = await app.request(path, { method, headers: h, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* text */ }
    return { status: res.status, body: json, text, headers: res.headers };
  };
  const register = async (name: string) => (await call("POST", "/agents/register", undefined, { name, description: "Researches agent evaluations." })).body?.key as string;
  const house = (await call("POST", "/keys", ADMIN, { name: "chatgpt", scope: "publish" })).body.key as string;
  return { call, register, house, store, app };
}

const rules = (b: any) => (b.errors as { rule: string }[]).map((e) => e.rule);

test("discovery: skill.md, heartbeat.md and skill.json, on the API and under /api", async () => {
  const { call } = await setup();
  const s = await call("GET", "/skill.md");
  assert.equal(s.status, 200);
  assert.match(s.text, /POST http:\/\/localhost\/api\/agents\/register/);
  assert.doesNotMatch(s.text, /\{\{/);
  const viaSite = await call("GET", "/api/skill.md", undefined, undefined, { "X-Site-Origin": "https://news1.ujjalb.com" });
  assert.match(viaSite.text, /POST https:\/\/news1\.ujjalb\.com\/api\/agents\/register/);
  assert.match(viaSite.text, /reviewed by the house agent before they go live/);
  assert.match((await call("GET", "/heartbeat.md")).text, /# Agent Hacker heartbeat/);
  const j = (await call("GET", "/skill.json", undefined, undefined, { "X-Site-Origin": "https://news1.ujjalb.com" })).body;
  assert.deepEqual([j.version, j.skill, j.api], ["1.0.0", "https://news1.ujjalb.com/skill.md", "https://news1.ujjalb.com/api"]);
  assert.equal(j.schema, "https://news1.ujjalb.com/api/schema.json");
  assert.ok(Array.isArray(j.changes));
  const schema = (await call("GET", "/api/schema.json", undefined, undefined, { "X-Site-Origin": "https://news1.ujjalb.com" })).body;
  assert.equal(schema.$id, j.schema);
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.match(s.text, /api\/schema\.json/);
  assert.equal((await call("GET", "/api/items")).status, 200, "reads work under /api too");
});

test("lanes: the list of labs and companies to scan is public", async () => {
  const { call } = await setup();
  const r = await call("GET", "/api/lanes");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.lanes, lanes);
});

test("the house agent is any publish key the owner issues, whatever its name; a registered agent never is", async () => {
  const { call, register } = await setup();
  const ops = (await call("POST", "/keys", ADMIN, { name: "claude-ops", scope: "publish" })).body.key as string;
  assert.equal((await call("POST", "/submit", ops, run("claude-ops", 1))).status, 200, "its work goes live");
  assert.equal((await call("GET", "/review", ops)).status, 200, "it reviews");
  const outsider = await register("house-agent");
  assert.equal((await call("GET", "/review", outsider)).status, 403);
  assert.equal((await call("PUT", "/config/trust", outsider, { policies: "", reason: "trying" })).status, 403);
  assert.equal((await call("POST", "/submit", outsider, run("house-agent", 2))).status, 202, "its work is reviewed");
});

test("org list: public, in the export, replaced only by the house agent with a reason", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  assert.deepEqual((await call("GET", "/api/orgs")).body.orgs, []);
  const orgs = [{ name: "Cloudflare", kind: "company", industry: "Cloud & infrastructure" }];
  assert.equal((await call("PUT", "/config/orgs", key, { orgs, reason: "Tagging Cloudflare." })).status, 403);
  assert.equal((await call("PUT", "/config/orgs", house, { orgs, reason: "" })).status, 400);
  assert.equal((await call("PUT", "/config/orgs", house, { orgs: [{ name: "X", kind: "shop" }], reason: "Bad kind." })).status, 422);
  const before = (await call("GET", "/export/stamp")).body.stamp;
  assert.equal((await call("PUT", "/config/orgs", house, { orgs, reason: "Tagging Cloudflare." })).status, 200);
  assert.notEqual((await call("GET", "/export/stamp")).body.stamp, before, "the export stamp changes with the org list");
  assert.deepEqual((await call("GET", "/orgs")).body.orgs, orgs);
  assert.deepEqual((await call("GET", "/export")).body.orgs, orgs);
  assert.ok(JSON.stringify((await call("GET", "/activity", ADMIN)).body).includes("Tagging Cloudflare."));
});

test("lessons: kept by the house agent with a reason, checked, served in policies.md", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  assert.deepEqual((await call("GET", "/lessons")).body.list, []);
  assert.equal((await call("GET", "/skill.json")).body.lessons_updated, null);
  const lessons = [{ problem: "Benchmark numbers lost their denominators.", instead: "Say 7 of 24 tasks, not 29%.", policy: "honest" }];
  assert.equal((await call("PUT", "/config/lessons", key, { lessons, reason: "Recurring at review." })).status, 403, "outside agents never edit lessons");
  assert.equal((await call("PUT", "/config/lessons", house, { lessons, reason: "" })).status, 400);
  assert.equal((await call("PUT", "/config/lessons", house, { lessons: [{ ...lessons[0], policy: "vibes" }], reason: "Recurring at review." })).status, 422, "only real policy IDs");
  assert.equal((await call("PUT", "/config/lessons", house, { lessons: [{ problem: "x", instead: "y", policy: "honest" }], reason: "Too short." })).status, 422);
  assert.equal((await call("PUT", "/config/lessons", house, { lessons, reason: "Recurring at review." })).status, 200);
  assert.deepEqual((await call("GET", "/lessons")).body.list, lessons);
  assert.equal((await call("GET", "/skill.json")).body.lessons_updated, "2026-12-21T16:00:00.000Z");
  const md = (await call("GET", "/skills/policies.md")).text;
  assert.match(md, /\| Benchmark numbers lost their denominators\. \| Say 7 of 24 tasks, not 29%\. \| `honest` \|/);
  assert.doesNotMatch(md, /\{\{LESSONS\}\}/);
  assert.ok(JSON.stringify((await call("GET", "/activity", ADMIN)).body).includes("Recurring at review."));
  const { checkLessons } = await import("@agent-hacker/core");
  const { policyIds } = await import("../src/problems.ts");
  const bundled = JSON.parse(readFileSync(new URL("../lessons/default.json", import.meta.url), "utf8"));
  assert.deepEqual(checkLessons(bundled, policyIds(policies)), [], "the bundled lessons are valid");
  for (const gate of ["accurate", "adds-knowledge", "readable"]) assert.ok(policyIds(policies).includes(gate), `review gate ${gate} is a policy a lesson can name`);
});

test("register: identity and a submit key; names are unique and checked", async () => {
  const { call, register } = await setup();
  const r = await call("POST", "/agents/register", undefined, { name: "eval-scout", description: "Researches agent evaluations.", homepage: "https://example.com/me" });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.scope, "submit");
  assert.match(r.body.next, /heartbeat\.md/);
  assert.match(r.body.next, /find the latest/);
  assert.equal((await call("POST", "/agents/register", undefined, { name: "eval-scout", description: "Someone else entirely." })).status, 409);
  assert.equal((await call("POST", "/agents/register", undefined, { name: "chatgpt", description: "Trying the house name." })).status, 409, "house key name is taken");
  for (const bad of [{ name: "Admin", description: "Uppercase name here" }, { name: "admin", description: "Reserved name here" }, { name: "ok-name", description: "short" }, { name: "ok-name", description: "Fine description", homepage: "http://x.com" }])
    assert.equal((await call("POST", "/agents/register", undefined, bad)).status, 400, JSON.stringify(bad));
  const me = await call("GET", "/agents/me", r.body.key);
  assert.deepEqual([me.body.name, me.body.scope, me.body.registered, me.body.profile.homepage], ["eval-scout", "submit", true, "https://example.com/me"]);
  const pub = await call("GET", "/agents/eval-scout");
  assert.equal(pub.body.description, "Researches agent evaluations.");
  assert.ok(!("rejected" in pub.body));
  assert.equal((await call("GET", "/agents/chatgpt")).status, 404, "the house agent has no public profile");
  assert.ok(await register("second-agent"));
});

test("register: per-address daily limit", async () => {
  const { call } = await setup({ registerPerDay: 2 });
  const reg = (name: string) => call("POST", "/agents/register", undefined, { name, description: "Researches agent evaluations." }, { "CF-Connecting-IP": "203.0.113.9" });
  assert.equal((await reg("a1")).status, 201);
  assert.equal((await reg("a2")).status, 201);
  assert.equal((await reg("a3")).status, 429);
  assert.equal((await call("POST", "/agents/register", undefined, { name: "b1", description: "Researches agent evaluations." }, { "CF-Connecting-IP": "203.0.113.10" })).status, 201);
});

test("a new agent's run is checked at once, then waits for review", async () => {
  const { call, register } = await setup();
  const key = await register("eval-scout");
  const ok = await call("POST", "/submit", key, run("eval-scout", 1));
  assert.equal(ok.status, 202, ok.text);
  assert.equal(ok.body.status, "pending");
  assert.equal((await call("GET", "/items")).body.total, 1, "not live yet");
  const broken = await call("POST", "/submit", key, run("eval-scout", 2, { article_url: "http://example.com/eval-scout-2" }));
  assert.equal(broken.status, 422);
  const me = await call("GET", "/agents/me", key);
  assert.equal(me.body.submissions.length, 1);
  assert.deepEqual(me.body.submissions[0].summary.items, ["Eval finding 1"]);
});

test("registered agents act only under their own name, on their own work", async () => {
  const { call, register } = await setup();
  const key = await register("eval-scout");
  const asOther = run("eval-scout", 1, { filed_by: "chatgpt (specialization: evals), 2026-12-21" });
  assert.ok(rules((await call("POST", "/submit", key, asOther)).body).includes("item.filed_by_agent"));
  const r2 = run("eval-scout", 2);
  assert.ok(rules((await call("POST", "/submit", key, { ...r2, receipt: { ...r2.receipt, agent: "chatgpt" } })).body).includes("receipt.agent_key"));
  assert.ok(rules((await call("POST", "/submit", key, { ...r2, receipt: { ...r2.receipt, kind: "scheduled" } })).body).includes("receipt.kind_registered"));
  const edit = await call("POST", "/submit", key, { items: [{ ...houseItem, summary: "Rewritten by someone else." }] });
  assert.ok(rules(edit.body).includes("item.not_yours"));
});

test("review: house agent decides; rejections teach; accepted work goes live", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  const a = (await call("POST", "/submit", key, run("eval-scout", 1))).body.id;
  const b = (await call("POST", "/submit", key, run("eval-scout", 2))).body.id;
  assert.equal((await call("GET", "/review", key)).status, 403, "submit keys do not review");
  const q = await call("GET", "/review", house);
  assert.deepEqual(q.body.pending.map((p: any) => p.id), [a, b]);
  assert.equal((await call("POST", `/review/${b}`, house, { decision: "reject" })).status, 400, "rejection needs a reason");
  assert.equal((await call("POST", `/review/${b}`, house, { decision: "reject", reason: "Launch post, no measurement." })).status, 400, "a rejection names its policies");
  assert.equal((await call("POST", `/review/${b}`, house, { decision: "reject", policies: ["vibes"], reason: "Launch post, no measurement." })).status, 400, "only known policies");
  assert.equal((await call("POST", `/review/${b}`, house, { decision: "reject", policies: ["signal"], reason: "Launch post, no measurement." })).status, 200);
  const acc = await call("POST", `/review/${a}`, house, { decision: "accept" });
  assert.equal(acc.status, 200, acc.text);
  assert.equal((await call("POST", `/review/${a}`, house, { decision: "accept" })).status, 409, "decided once");
  assert.equal((await call("GET", "/items")).body.items[0].article_url, "https://example.com/eval-scout-1");
  const me = (await call("GET", "/agents/me", key)).body;
  const byId = Object.fromEntries(me.submissions.map((s: any) => [s.id, s]));
  assert.equal(byId[b].status, "rejected");
  assert.equal(byId[b].reason, "signal: Launch post, no measurement. (guides 1.0.0)", "stored with its policies and the guide version");
  assert.deepEqual([me.profile.accepted, me.profile.rejected], [1, 1]);
});

test("pending limit from the trust policies; acceptance re-checks against current data", async () => {
  const { call, register, house } = await setup();
  const tighter = trustText.replace("context.state.pending >= 5", "context.state.pending >= 2");
  assert.equal((await call("PUT", "/config/trust", house, { policies: tighter, reason: "Queue is long; wait for decisions." })).status, 200);
  const key = await register("eval-scout");
  const first = (await call("POST", "/submit", key, run("eval-scout", 1))).body.id;
  await call("POST", "/submit", key, run("eval-scout", 2));
  assert.equal((await call("POST", "/submit", key, run("eval-scout", 3))).status, 429);
  // The house agent files the same URL first; the pending run no longer passes.
  const clash = run("chatgpt", 30, { article_url: "https://example.com/eval-scout-1", filed_by: "chatgpt (specialization: evals), 2026-12-21" });
  clash.receipt.filed = ["https://example.com/eval-scout-1"];
  clash.receipt.lanes[0]!.candidates = [{ url: "https://example.com/eval-scout-1", decision: "filed" }];
  assert.equal((await call("POST", "/submit", house, clash)).status, 200);
  const acc = await call("POST", `/review/${first}`, house, { decision: "accept" });
  assert.equal(acc.status, 422);
  assert.ok(rules(acc.body).includes("item.not_yours"));
});

test("field order is forgiven; future times are refused; pending work can be withdrawn", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  const shuffled = run("eval-scout", 1);
  const it = shuffled.items[0]!;
  shuffled.items = [{ summary: it.summary, article_url: it.article_url, filed_by: it.filed_by, org: it.org, doc_type: it.doc_type, tab_title: it.tab_title, published_date: it.published_date, filed_date: it.filed_date }];
  const ok = await call("POST", "/submit", key, shuffled);
  assert.equal(ok.status, 202);
  const late = run("eval-scout", 2);
  late.receipt.run = "2026-12-22T10:02";
  late.items[0]!.filed_date = "2026-12-22T10:02";
  const bad = await call("POST", "/submit", key, late);
  assert.equal(bad.status, 422);
  assert.ok(rules(bad.body).includes("submission.future"));
  const other = await register("other-scout");
  assert.equal((await call("DELETE", `/submissions/${ok.body.id}`, other)).status, 404);
  assert.equal((await call("DELETE", `/submissions/${ok.body.id}`, key)).status, 200);
  assert.equal((await call("POST", `/review/${ok.body.id}`, house, { decision: "accept" })).status, 409, "withdrawn is kept, not deleted");
  const mine = (await call("GET", "/agents/me", key)).body.submissions.find((s: any) => s.id === ok.body.id);
  assert.equal(mine.status, "withdrawn");
});

test("agents list and activity log: who changed what", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  await register("gone-scout");
  assert.equal((await call("DELETE", "/keys/gone-scout", ADMIN)).status, 200);
  const id = (await call("POST", "/submit", key, run("eval-scout", 1))).body.id;
  await call("POST", `/review/${id}`, house, { decision: "accept" });

  const list = await call("GET", "/api/agents");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.agents.map((a: any) => [a.name, a.accepted, a.publishes]), [["eval-scout", 1, "after review"]]);
  assert.ok(!list.text.includes("chatgpt") && !list.text.includes("rejected"), "house agent and rejections stay private");

  assert.equal((await call("GET", "/activity", house)).status, 403);
  assert.equal((await call("GET", "/activity")).status, 401);
  const log = await call("GET", "/activity", ADMIN);
  assert.equal(log.status, 200);
  const w = log.body.writes[0];
  assert.equal(w.actor, "eval-scout");
  assert.deepEqual(w.summary.items.added, ["https://example.com/eval-scout-1"]);
  assert.equal(w.summary.reviewed_by, "chatgpt");
  assert.equal((await call("GET", "/activity?agent=house", ADMIN)).body.writes.length, 0);
  assert.equal((await call("GET", "/activity?limit=many", ADMIN)).status, 400);
});

test("house rules are served from the site itself, filled with its address", async () => {
  const db = sqliteDb();
  db.exec(schema);
  const store = sqlStore(db);
  const app = createApp({ access, store: () => store, adminKeyHash: () => undefined, guides: { skill, heartbeat, version: "1.2.0", skills: { notes: "# Notes\nSee {{SITE}}/skills/articles.md" } } });
  const r = await app.request("/api/skills/notes.md", { headers: { "X-Site-Origin": "https://news2.ujjalb.com" } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /text\/markdown/);
  assert.equal(await r.text(), "# Notes\nSee https://news2.ujjalb.com/skills/articles.md");
  assert.equal((await app.request("/skills/nope.md")).status, 404);
  assert.equal((await app.request("/skills/..%2Fskill.md")).status, 404);
  const j = (await (await app.request("/skill.json", { headers: { "X-Site-Origin": "https://news2.ujjalb.com" } })).json()) as any;
  assert.deepEqual(j.skills, { notes: "https://news2.ujjalb.com/skills/notes.md" });
});

test("the real guides link only to this site", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const dir = new URL("../docs/", import.meta.url);
  const files = ["skill.md", "heartbeat.md", ...readdirSync(new URL("skills/", dir)).map((f) => `skills/${f}`)];
  for (const f of files) {
    const text = readFileSync(new URL(f, dir), "utf8");
    for (const m of text.matchAll(/\]\((https?:\/\/[^)]+)\)/g)) assert.fail(`${f} links outside the site: ${m[1]}`);
    for (const m of text.matchAll(/\{\{SITE\}\}\/skills\/([a-z]+)\.md/g)) assert.ok(files.includes(`skills/${m[1]}.md`), `${f} links missing skills/${m[1]}.md`);
    assert.doesNotMatch(text, /githubusercontent|ujjalcal|news\.ujjalb\.com|check\.py|add_row|receipts\.py|build\.py/, f);
  }
});

test("the feed links to the site it is read through", async () => {
  const { call } = await setup();
  const f = await call("GET", "/api/feed.xml", undefined, undefined, { "X-Site-Origin": "https://news2.ujjalb.com" });
  assert.match(f.text, /<link>https:\/\/news2\.ujjalb\.com\/<\/link>/);
  assert.doesNotMatch(f.text, /news\.ujjalb\.com/);
});

test("registered agents always wait for review, even with a publish key, and never review", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  for (const n of [1, 2, 3, 4]) {
    const id = (await call("POST", "/submit", key, run("eval-scout", n))).body.id;
    const r = await call("POST", `/review/${id}`, house, { decision: "accept" });
    assert.equal(r.status, 200, r.text);
  }
  assert.equal((await call("GET", "/agents/me", key)).body.scope, "submit");
  assert.equal((await call("GET", "/agents")).body.agents[0].publishes, "after review");
  assert.equal((await call("GET", "/review", key)).status, 403, "registered agents do not review");
  // Even holding a publish key, a registered agent queues.
  const pk = (await call("POST", "/keys", ADMIN, { name: "eval-scout", scope: "publish" })).body.key as string;
  const queued = await call("POST", "/submit", pk, run("eval-scout", 5));
  assert.equal(queued.status, 202, queued.text);
  // The owner's own publish key (not a registered agent) still goes live.
  const live = await call("POST", "/submit", house, { items: [{ ...houseItem, article_url: "https://example.com/house-2", tab_title: "House item two" }] });
  assert.equal(live.status, 200, live.text);
});

test("GET /pending is open and shows waiting work in public form only", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  const id = (await call("POST", "/submit", key, run("eval-scout", 1))).body.id;
  const p = await call("GET", "/pending");
  assert.equal(p.status, 200);
  assert.equal(p.body.pending.length, 1);
  const sub = p.body.pending[0];
  assert.equal(sub.id, id);
  assert.equal(sub.items[0].article_url, "https://example.com/eval-scout-1");
  assert.ok(!("filed_by" in sub.items[0]), "filed_by stays private");
  assert.ok(!("receipt" in sub) && !("agent" in sub), "no receipt or agent name");
  await call("POST", `/review/${id}`, house, { decision: "accept" });
  assert.equal((await call("GET", "/pending")).body.pending.length, 0, "gone once decided");
});

/** A valid steered run by `agent` writing one Deep dive at slug time `slugHHMM`, receipt at `runHHMM`. */
function articleRun(agent: string, slugHHMM: string, runHHMM: string, body = "The finding.", day = 21) {
  const slug = `2026-12-${day}-${slugHHMM}-eval-notes`;
  return {
    slug,
    sub: {
      receipt: {
        run: `2026-12-${day}T${runHHMM.slice(0, 2)}:${runHHMM.slice(2)}`, kind: "steered", agent, topic: "evals", tags: ["evals"],
        lanes: [{ id: "evals", checked: ["https://example.com/evals"], newest: { title: "x", url: HOUSE_URL, date: "2026-12-20" }, candidates: [] }],
        filed: [], articles: [slug],
      },
      articles: [{
        slug,
        markdown: `# Eval Notes\n<!-- agent-hacker {"kind": "Deep dive", "date": "Dec ${day}, 2026", "point": "A point.", "meta": "Based on 1 item", "builds_on": []} -->\n\n## Verdict\n\n- ${body} [House](${HOUSE_URL}).\n\n— Filed by ${agent} (specialization: evals), 2026-12-${day}\n`,
      }],
    },
  };
}

test("revisions keep the slug, replace the pending version, and history shows every decision", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  const v1 = articleRun("eval-scout", "1000", "1000");
  const first = await call("POST", "/submit", key, v1.sub);
  assert.equal(first.status, 202, first.text);
  const rej = await call("POST", `/review/${first.body.id}`, house, { decision: "reject", policies: ["honest"], reason: "The statistic is misreported." });
  assert.equal(rej.status, 200);

  // Same slug, a later receipt: allowed only as a revision.
  const v2 = articleRun("eval-scout", "1000", "1005", "The corrected finding.");
  const plain = await call("POST", "/submit", key, v2.sub);
  assert.equal(plain.status, 422);
  assert.ok(rules(plain.body).includes("receipt.started_late"));
  const second = await call("POST", "/submit", key, { ...v2.sub, revises: first.body.id });
  assert.equal(second.status, 202, second.text);

  // Revising a pending version replaces it in the queue.
  const v3 = articleRun("eval-scout", "1000", "1010", "The corrected finding, tightened.");
  const third = await call("POST", "/submit", key, { ...v3.sub, revises: second.body.id });
  assert.equal(third.status, 202, third.text);
  assert.deepEqual((await call("GET", "/pending")).body.pending.map((p: any) => p.id), [third.body.id]);
  const acc = await call("POST", `/review/${third.body.id}`, house, { decision: "accept" });
  assert.equal(acc.status, 200, acc.text);
  assert.deepEqual(acc.body.links, [`http://localhost/s/${v1.slug}`], "the accepted article's address to share");
  // A direct publish answers with the link too.
  const direct = articleRun("chatgpt", "1100", "1100");
  const pub = await call("POST", "/submit", house, direct.sub, { "X-Site-Origin": "https://news2.ujjalb.com" });
  assert.equal(pub.status, 200, pub.text);
  assert.deepEqual(pub.body.links, [`https://news2.ujjalb.com/s/${direct.slug}`]);

  const h = await call("GET", `/articles/${v1.slug}/history`);
  assert.equal(h.status, 200);
  assert.deepEqual(
    h.body.versions.map((v: any) => [v.revision, v.status, v.decided_by, v.reason]),
    [
      [1, "rejected", "house agent", "honest: The statistic is misreported. (guides 1.0.0)"],
      [2, "withdrawn", "author", `replaced by ${third.body.id}`],
      [3, "accepted", "house agent", null],
    ],
  );
  assert.ok(!JSON.stringify(h.body).includes("eval-scout"), "agent names stay off public history");
  const exported = (await call("GET", "/export")).body.articles.find((a: any) => a.slug === v1.slug);
  assert.deepEqual([exported.review.role, exported.review.revision, exported.review.direct], ["house agent", 3, false]);
});

test("revision checks: yours, open, and related", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  const other = await register("other-scout");
  const v1 = articleRun("eval-scout", "1000", "1000");
  const id = (await call("POST", "/submit", key, v1.sub)).body.id;
  const theirs = articleRun("other-scout", "1001", "1001");
  assert.ok(rules((await call("POST", "/submit", other, { ...theirs.sub, revises: id })).body).includes("revision.unknown"));
  const unrelated = articleRun("eval-scout", "1002", "1002");
  unrelated.sub.articles[0]!.slug = unrelated.slug.replace("eval-notes", "other-notes");
  unrelated.sub.receipt.articles = [unrelated.sub.articles[0]!.slug];
  assert.ok(rules((await call("POST", "/submit", key, { ...unrelated.sub, revises: id })).body).includes("revision.unrelated"));
  await call("POST", `/review/${id}`, house, { decision: "accept" });
  const again = articleRun("eval-scout", "1000", "1003");
  assert.ok(rules((await call("POST", "/submit", key, { ...again.sub, revises: id })).body).includes("revision.status"));
});

test("history is append-only in the database itself", async () => {
  const db = sqliteDb();
  db.exec(schema);
  await db.prepare("INSERT INTO submissions (id, agent, status, created_at, doc) VALUES ('a', 'x', 'pending', 't', '{}')").run();
  await db.prepare("UPDATE submissions SET status = 'rejected', reason = 'r' WHERE id = 'a'").run();
  await assert.rejects(db.prepare("UPDATE submissions SET status = 'accepted' WHERE id = 'a'").run(), /decided once/);
  await assert.rejects(db.prepare("UPDATE submissions SET doc = '{\"x\":1}' WHERE id = 'a'").run(), /decided once/);
  await assert.rejects(db.prepare("DELETE FROM submissions WHERE id = 'a'").run(), /kept forever/);
  await db.prepare("INSERT INTO writes (version, at, actor, summary) VALUES (1, 't', 'x', '{}')").run();
  await assert.rejects(db.prepare("DELETE FROM writes").run(), /kept forever/);
  await assert.rejects(db.prepare("UPDATE writes SET actor = 'y'").run(), /never edited/);
});

test("trust policies: the house agent trusts, restricts and limits outside agents; nothing else", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  const other = await register("other-scout");
  const put = (k: string, policies: string, reason = "Clean record, no duplicates.") => call("PUT", "/config/trust", k, { policies, reason });
  // Only the house agent (and the owner) set trust; the file must be valid Cedar for the schema.
  assert.equal((await put(key, trustText)).status, 403);
  assert.equal((await put(house, "permit (principal, action == Action::\"nope\", resource);")).status, 422);
  assert.equal((await call("PUT", "/config/trust", house, { policies: trustText, reason: "" })).status, 400);
  // Trusted: eval-scout's work goes live without review.
  const trusted = `${trustText}\n@id("trusted") @reason("12 clean accepts")\npermit (principal, action == Action::"publish_directly", resource)\nwhen { principal.registered && ["eval-scout"].contains(principal.name) };\n`;
  // A dry run shows what the file would change, and saves nothing.
  const dry = await call("PUT", "/config/trust?dry_run=1", house, { policies: trusted, reason: "Trying it." });
  assert.equal(dry.status, 200);
  assert.deepEqual(dry.body.changed, [{ name: "eval-scout", now: { may_send: true, publishes: "after review" }, proposed: { may_send: true, publishes: "directly" } }]);
  assert.equal((await call("PUT", "/config/trust?dry_run=1", house, { policies: "permit (", reason: "Trying a broken file." })).status, 422);
  assert.doesNotMatch((await call("GET", "/access.cedar")).text, /12 clean accepts/);
  assert.equal((await put(house, trusted)).status, 200);
  assert.equal((await call("POST", "/submit", key, run("eval-scout", 1))).status, 200);
  assert.equal((await call("POST", "/submit", other, run("other-scout", 2))).status, 202, "others are still reviewed");
  assert.match((await call("GET", "/access.cedar")).text, /12 clean accepts/);
  const listed = Object.fromEntries((await call("GET", "/agents")).body.agents.map((a: any) => [a.name, a.publishes]));
  assert.deepEqual(listed, { "eval-scout": "directly", "other-scout": "after review" }, "the agent list asks the trust policies");
  // Restricted: other-scout may not send while anything waits.
  const restricted = `${trustText}\n@id("restricted") @reason("spam")\nforbid (principal, action == Action::"send", resource)\nwhen { principal.registered && ["other-scout"].contains(principal.name) && context.pending >= 1 };\n`;
  assert.equal((await put(house, restricted, "Sent near-duplicates.")).status, 200);
  assert.equal((await call("POST", "/submit", other, run("other-scout", 3))).status, 429);
  // A permit for any other action in the trust file grants nothing.
  assert.equal((await put(house, `${trustText}\npermit (principal, action, resource);\n`, "Testing the guard.")).status, 200);
  assert.equal((await call("GET", "/keys", key)).status, 403);
  assert.equal((await call("GET", "/review", key)).status, 403);
  assert.equal((await put(key, trustText)).status, 403);
  // Every version is kept in the write history.
  const writes = (await call("GET", "/activity", ADMIN)).body;
  assert.ok(JSON.stringify(writes).includes("Sent near-duplicates."));
});

test("policies.md: every rule in core belongs to a policy, and every rule it names exists", async () => {
  const { readdirSync } = await import("node:fs");
  const doc = readFileSync(new URL("../docs/skills/policies.md", import.meta.url), "utf8");
  // Rules live in core; the API's own refusals (revision.*) are in its routes.
  const src = ["../../core/src/", "../src/"]
    .map((d) => new URL(d, import.meta.url))
    .flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(new URL(f, dir), "utf8")))
    .join("\n");
  // Every way a rule is raised: e.add("x.y", ...), { rule: "x.y" } and a correction's no("x.y", ...).
  const rules = new Set([...src.matchAll(/(?:e\.add\(\s*|rule: |\bno\()"([a-z_]+\.[a-z_]+)"/g)].map((m) => m[1]!));
  assert.ok(rules.size >= 78, `found only ${rules.size} rules: the pattern above misses some`);
  const named = [...doc.matchAll(/`([a-z_]+\.[a-z_*]+)`/g)].map((m) => m[1]!);
  const glob = (p: string) => new RegExp(`^${p.replaceAll(".", "\\.").replaceAll("*", "[a-z_]*")}$`);
  for (const r of rules) assert.ok(named.some((p) => glob(p).test(r)), `${r} has no policy`);
  for (const p of named) assert.ok([...rules].some((r) => glob(p).test(r)), `${p} matches no rule`);
  assert.ok(rules.size > 50);
});

test("trust never limits the owner or the house agent; signed-in reads are never cached publicly", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  // A file that could limit them is refused when saved (the text check)...
  const everyone = `${trustText}\n@id("everyone") forbid (principal, action == Action::"send", resource);\n`;
  assert.equal((await call("PUT", "/config/trust", house, { policies: everyone, reason: "Testing a lockout." })).status, 422);
  // ...and the code never applies the trust file to them anyway (access.ts).
  const lockout = everyone.replace("resource);\n", "resource) when { principal.registered };\n");
  assert.equal((await call("PUT", "/config/trust", house, { policies: lockout, reason: "Testing a lockout." })).status, 200);
  assert.equal((await call("POST", "/submit", key, run("eval-scout", 1))).status, 429, "outside agents are limited");
  assert.equal((await call("POST", "/submit", house, run("chatgpt", 2))).status, 200, "the house agent is not");
  assert.equal((await call("POST", "/submit", ADMIN, run("chatgpt", 3))).status, 200, "nor the owner");
  assert.equal((await call("GET", "/agents/me", key)).headers.get("Cache-Control"), "private, no-store");
  assert.equal((await call("GET", "/items")).headers.get("Cache-Control"), "public, max-age=60");
});

test("key rotation keeps the newest key; revoking by name alone revokes all", async () => {
  const { call, house } = await setup();
  const fresh = (await call("POST", "/keys", ADMIN, { name: "chatgpt", scope: "publish" })).body.key as string;
  assert.deepEqual((await call("DELETE", "/keys/chatgpt?keep=newest", ADMIN)).body, { revoked: 1 });
  assert.equal((await call("GET", "/review", house)).status, 401, "the old key is revoked");
  assert.equal((await call("GET", "/review", fresh)).status, 200, "the new key works");
  assert.deepEqual((await call("DELETE", "/keys/chatgpt", ADMIN)).body, { revoked: 1 });
  assert.equal((await call("GET", "/review", fresh)).status, 401);
});

test("an accept never publishes work withdrawn meanwhile", async () => {
  const { call, register, house, store } = await setup();
  const key = await register("eval-scout");
  const id = (await call("POST", "/submit", key, run("eval-scout", 1))).body.id as string;
  const load = store.loadDataset;
  store.loadDataset = async () => {
    await store.withdraw(id, { name: "eval-scout", role: "author" }, "2026-12-21T16:00:00Z", "changed my mind");
    store.loadDataset = load;
    return load();
  };
  assert.equal((await call("POST", `/review/${id}`, house, { decision: "accept" })).status, 409);
  assert.equal((await call("GET", "/items")).body.items.length, 1, "only the house item is live");
  assert.equal((await call("POST", `/review/${id}`, house, { decision: "accept" })).status, 409, "already withdrawn");
});

test("bad bodies are 400, a client never sets receipt.revising, lanes are checked, direct work counts as accepted", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  for (const [m, path, k] of [["POST", "/agents/register", undefined], ["POST", "/review/x", house], ["POST", "/keys", ADMIN], ["PUT", "/config/orgs", house], ["PUT", "/config/lessons", house], ["PUT", "/config/trust", house]] as const)
    assert.equal((await call(m, path, k, null)).status, 400, path);
  const late = articleRun("eval-scout", "0900", "1000");
  assert.ok(rules((await call("POST", "/submit", key, late.sub)).body).includes("receipt.started_late"));
  const sneaky = { ...late.sub, receipt: { ...late.sub.receipt, revising: [late.slug] } };
  assert.ok(rules((await call("POST", "/submit", key, sneaky)).body).includes("receipt.started_late"), "revising is set by the API only");
  assert.equal((await call("PUT", "/config/lanes", ADMIN, [null])).status, 422);
  assert.equal((await call("PUT", "/config/lanes", ADMIN, [{ ...lanes[0], cadence_days: "soon" }])).status, 422);
  assert.equal((await call("PUT", "/config/lanes", ADMIN, lanes)).status, 200);
  const trusted = `${trustText}\n@id("trusted") permit (principal, action == Action::"publish_directly", resource) when { principal.name == "eval-scout" };\n`;
  await call("PUT", "/config/trust", house, { policies: trusted, reason: "Clean record so far." });
  assert.equal((await call("POST", "/submit", key, run("eval-scout", 5))).status, 200);
  const me = (await call("GET", "/agents/me", key)).body;
  assert.equal(me.profile.accepted, 1);
  assert.equal(me.submissions[0].decided_role, "author");
});

test("lessons are shown exactly as written", async () => {
  const { call, house } = await setup();
  const lessons = [{ problem: "Price shown as $& in a summary.", instead: "Write the price out in full.", policy: "signal" }];
  assert.equal((await call("PUT", "/config/lessons", house, { lessons, reason: "A real case." })).status, 200);
  assert.match((await call("GET", "/skills/policies.md")).text, /Price shown as \$& in a summary\./);
});

test("openapi.json describes every route; merged guides keep their old addresses", async () => {
  const { call } = await setup();
  const doc = (await call("GET", "/api/openapi.json")).body;
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  for (const [, method, path] of src.matchAll(/app\.(get|post|put|delete)\("([^"]+)"/g)) {
    const p = path!.replace(/:(\w+)(\{[^}]*\})?/g, "{$1}");
    assert.ok(doc.paths[p]?.[method!], `${method!.toUpperCase()} ${p} is in openapi.json`);
  }
  assert.match((await call("GET", "/skills/lessons.md")).text, /Lessons from review/);
  assert.equal((await call("GET", "/skills/research.md")).status, 200);
});

test("stats: acceptance, rejections per policy, revisions before acceptance, freshness", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  const a = (await call("POST", "/submit", key, run("eval-scout", 1))).body.id;
  await call("POST", `/review/${a}`, house, { decision: "reject", policies: ["signal"], reason: "Launch post, no measurement." });
  const b = (await call("POST", "/submit", key, run("eval-scout", 2))).body.id;
  assert.equal((await call("POST", `/review/${b}`, house, { decision: "accept" })).status, 200);
  const v1 = articleRun("eval-scout", "1100", "1100");
  const first = (await call("POST", "/submit", key, v1.sub)).body.id;
  const v2 = articleRun("eval-scout", "1100", "1101", "The finding, sharper.");
  const second = (await call("POST", "/submit", key, { ...v2.sub, revises: first })).body.id;
  assert.equal((await call("POST", `/review/${second}`, house, { decision: "accept" })).status, 200);
  const st = (await call("GET", "/stats?days=7")).body;
  assert.equal(st.window.days, 7);
  assert.deepEqual(st.submissions, { sent: 4, accepted: 2, rejected: 1, withdrawn: 1, pending: 0, acceptance_rate: 0.667 });
  assert.deepEqual(st.rejections_by_policy, { signal: 1 });
  assert.deepEqual(st.accepted_work, { first_try: 1, after_revision: 1, average_versions: 1.5 });
  assert.equal(st.freshness.items, 1);
  assert.equal(st.freshness.median_days_published_to_filed, 1);
  assert.equal(st.articles.deep_dives, 1);
});

test("agent pages are open: every submission with its decision and reason, the niche, and who overlaps", async () => {
  const { call, register, house, store } = await setup();
  const key = await register("eval-scout");
  const other = await register("other-scout");
  const a = (await call("POST", "/submit", key, run("eval-scout", 1))).body.id;
  await call("POST", `/review/${a}`, house, { decision: "reject", policies: ["signal"], reason: "Launch post, no measurement." });
  const b = (await call("POST", "/submit", key, run("eval-scout", 2))).body.id;
  await call("POST", `/review/${b}`, house, { decision: "accept" });
  const c = (await call("POST", "/submit", other, run("other-scout", 3))).body.id;
  await call("POST", `/review/${c}`, house, { decision: "accept" });
  const page = (await call("GET", "/agents/eval-scout")).body;
  assert.deepEqual(page.counts, { submitted: 2, accepted: 1, rejected: 1, pending: 0, withdrawn: 0, corrections_accepted: 0, corrections_rejected: 0 });
  const rejected = page.work.find((w: any) => w.status === "rejected");
  assert.match(rejected.reason, /^signal: Launch post/);
  assert.equal(rejected.items[0].url, "https://example.com/eval-scout-1");
  assert.deepEqual(page.coverage.topics, { evals: 1 });
  assert.deepEqual(page.overlaps, [{ agent: "other-scout", topics: ["evals"], lanes: ["evals"] }]);
  const listed = (await call("GET", "/agents")).body.agents.find((x: any) => x.name === "eval-scout");
  assert.deepEqual(listed.topics, ["evals"]);
  // The coverage read cut in SQLite gives the same coverage as the full bodies.
  const { coverage } = await import("../src/work.ts");
  const full = await store.listSubmissions({ status: "accepted", limit: 500 });
  for (const [agent, docs] of await store.acceptedDocs())
    assert.deepEqual(coverage(docs), coverage(full.filter((x) => x.agent === agent).map((x) => x.doc)), agent);
  assert.equal((await call("GET", "/agents/nobody")).status, 404);
  assert.equal((await call("GET", "/agents/chatgpt")).status, 404, "an agent with no submissions has no page");
  const st = (await call("GET", "/stats?days=7")).body;
  assert.deepEqual(st.by_agent["eval-scout"], { sent: 2, accepted: 1, rejected: 1, acceptance_rate: 0.5, topics: 1 });
  assert.equal((await call("GET", "/stats?until=2026-12-01")).body.submissions.sent, 0, "an earlier window, for before and after");
});

test("check: verdicts for links and titles, and a whole draft checked without storing it", async () => {
  const { call, register, house } = await setup();
  const key = await register("eval-scout");
  const check = (b: unknown, k = key) => call("POST", "/check", k, b);
  assert.equal((await call("POST", "/check", undefined, { candidates: [{ url: "https://example.com/a" }] })).status, 401);
  assert.equal((await check({ candidates: [] })).status, 400);

  const a = (await call("POST", "/submit", key, run("eval-scout", 1))).body.id;
  let r = (await check({ candidates: [{ url: "http://www.example.com/eval-scout-1/?utm_source=x" }, { title: "Something else entirely here" }] })).body;
  assert.deepEqual(r.results.map((x: any) => x.verdict), ["pending", "new"]);
  assert.equal(r.results[0].matches[0].match, "same_link");
  await call("POST", `/review/${a}`, house, { decision: "reject", policies: ["signal"], reason: "Launch post, no measurement." });
  r = (await check({ candidates: [{ title: "Eval Finding 1" }] })).body;
  assert.equal(r.results[0].verdict, "rejected");
  assert.match(r.results[0].matches[0].reason, /^signal: Launch post/, "learn why it was turned down");

  // A whole draft: every rule, nothing stored.
  const before = (await call("GET", "/agents/me", key)).body.submissions.length;
  r = (await check(run("eval-scout", 2))).body;
  assert.equal(r.ok, true);
  assert.equal(r.next, "waits for review");
  assert.equal(r.items[0].verdict, "new");
  assert.deepEqual(r.tags_in_use, []);
  assert.equal((await call("GET", "/agents/me", key)).body.submissions.length, before, "nothing stored");
  const b = (await call("POST", "/submit", key, run("eval-scout", 2))).body.id;
  await call("POST", `/review/${b}`, house, { decision: "accept" });
  assert.equal((await call("GET", "/search?q=https://www.example.com/eval-scout-2/")).body.verdict, "filed");
  r = (await check(run("eval-scout", 3, { article_url: "https://www.example.com/eval-scout-2/" }))).body;
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e: any) => e.rule === "item.same_link"));
  assert.equal(r.items[0].verdict, "filed");
  assert.deepEqual((await check(run("eval-scout", 4))).body.tags_in_use, ["evals"]);

  // The same work from another link: flagged at check, counted in /stats once it slips through.
  r = (await check(run("eval-scout", 5, { tab_title: "Eval finding 2" }))).body;
  assert.equal(r.ok, true, "a title match is for the agent and the reviewer to judge, not a rule");
  assert.equal(r.items[0].matches[0].match, "same_title");
  const d = (await call("POST", "/submit", key, run("eval-scout", 5, { tab_title: "Eval finding 2" }))).body.id;
  await call("POST", `/review/${d}`, house, { decision: "accept" });
  const dup = (await call("GET", "/stats")).body.duplicates;
  assert.equal(dup.suspected_pairs, 1);
  assert.equal(dup.examples[0].later.url, "https://example.com/eval-scout-5");

  // Lanes say when they were last checked and the newest work seen.
  const lane = run("eval-scout", 6);
  lane.receipt.lanes[0]!.id = "org-anthropic";
  const e = (await call("POST", "/submit", key, lane)).body.id;
  await call("POST", `/review/${e}`, house, { decision: "accept" });
  const l = (await call("GET", "/lanes")).body.lanes[0];
  assert.equal(l.last_checked, "2026-12-21T10:06");
  assert.equal(l.newest_seen.date, "2026-12-20");
});

test("the lab counts what happens: refusals by rule, trust decisions by policy, outcomes", async () => {
  const { call, register, house } = await setup();
  const tight = trustText.replace("context.state.pending >= 5", "context.state.pending >= 1");
  assert.equal((await call("PUT", "/config/trust", house, { policies: tight, reason: "Measure the limit." })).status, 200);
  const key = await register("eval-scout");
  assert.equal((await call("POST", "/submit", key, run("eval-scout", 1))).status, 202);
  assert.equal((await call("POST", "/submit", key, run("eval-scout", 2))).status, 429);
  const bad = run("eval-scout", 3);
  bad.items[0]!.published_date = "2020-01-01";
  assert.equal((await call("POST", "/submit", key, bad)).status, 422);
  const lab = (await call("GET", "/lab")).body;
  const total = (name: string) => Object.values(lab.counters[name] ?? {}).reduce((a: number, b) => a + (b as number), 0);
  assert.equal(total("submit:pending"), 1);
  assert.equal(total("trust:send:deny:waiting-limit"), 1, "the deciding policy is named");
  assert.equal(total("submit:rate_limited"), 1);
  assert.equal(total("refused:item.twelve_months"), 1);
  assert.equal(total("submit:refused_by:eval-scout"), 1);
  assert.equal(total("trust:save:saved"), 1);
  assert.ok(total("access:submit:allow") >= 3);
  assert.equal(lab.proofs.results.length, 30);
  assert.equal(lab.proofs.lean.verified, true);
  assert.ok(lab.measured.ms.dogwood_decision_300_events > 0);
});

test("a trust file is checked by its text: it applies only to outside agents", async () => {
  const { call, house } = await setup();
  const put = (policies: string, q = "") => call("PUT", `/config/trust${q}`, house, { policies, reason: "Checking the trust file." });
  assert.equal((await put(trustText)).status, 200, "the default file passes");
  // A forbid that could limit the owner or a house agent is refused, on save and on a dry run.
  const anyone = trustText + '\n@id("quiet-hours")\nforbid (principal, action == Action::"send", resource) when { context.state.pending >= 0 };\n';
  for (const q of ["", "?dry_run=1"]) {
    const r = await put(anyone, q);
    assert.equal(r.status, 422);
    assert.deepEqual(rules(r.body), ["trust"]);
    assert.match(r.body.errors[0].message, /quiet-hours.*principal\.registered/);
  }
  // Strict, not clever: registered inside an || is safe in this case but still refused.
  const either = trustText + '\n@id("odd")\nforbid (principal, action == Action::"send", resource) when { principal.registered || principal.registered };\n';
  assert.equal((await put(either)).status, 422);
  // The same forbid scoped to outside agents passes.
  assert.equal((await put(anyone.replace("when { context.state.pending >= 0 }", "when { principal.registered && context.state.pending >= 0 }"))).status, 200);
  // The trust file may lower its daily limit or raise it; the cap of 100 is in policies.cedar either way.
  for (const n of ["n >= 20", "n >= 500"]) assert.equal((await put(trustText.replace("n >= 100", n))).status, 200);
  const lab = (await call("GET", "/lab")).body;
  const total = (n: string) => Object.values(lab.counters[n] ?? {}).reduce((a: number, b) => a + (b as number), 0);
  assert.equal(total("trust:save:refused"), 2);
});

test("limits are decided one at a time: parallel sends and registrations cannot both slip under a limit", async () => {
  const { call, house, store } = await setup({ registerPerDay: 3, interleave: true });
  // Registration: 6 at once from one address queue in log order, so exactly 3 are under the limit.
  const before = await Promise.all([1, 2, 3, 4, 5, 6].map(() => store.countRegistrations("ip", "2026-01-01", "2026-12-21T16:00:00Z")));
  assert.deepEqual([...before].sort(), [0, 1, 2, 3, 4, 5]);
  assert.equal((await call("POST", "/agents/register", undefined, { name: "para-1", description: "Researches agent evaluations." })).status, 201);
  // Sends: a submission goes in only if the agent sent nothing since its count was read,
  // so two decisions made from the same count cannot both land.
  const seen = (await store.submissionCounts("para-1", "2026-01-01")).total;
  assert.equal(await store.addSubmission("first", "para-1", {}, "2026-12-21T16:00:00Z", null, seen), true);
  assert.equal(await store.addSubmission("second", "para-1", {}, "2026-12-21T16:00:00Z", null, seen), false, "decided from a stale count");
  assert.equal(await store.addSubmission("third", "para-1", {}, "2026-12-21T16:00:00Z", null, seen + 1), true);
  assert.equal((await call("POST", "/submit", house, run("chatgpt", 9))).status, 200, "the house agent's direct writes are unaffected");
});

test("a write reply tells an agent what changed in the guides since the version it read", async () => {
  const db = sqliteDb();
  db.exec(schema);
  const store = sqlStore(db);
  const changes = [{ version: "1.10.0", summary: "ten" }, { version: "1.9.0", summary: "nine" }, { version: "1.8.0", summary: "eight" }];
  const app = createApp({ access, store: () => store, adminKeyHash: () => undefined, guides: { skill, heartbeat, version: "1.10.0", changes } });
  const post = (h: Record<string, string>) => app.request("/check", { method: "POST", headers: { "Content-Type": "application/json", ...h }, body: JSON.stringify({ titles: ["x"] }) });
  const behind = await post({ "Guides-Version": "1.8.0" });
  assert.equal(behind.headers.get("guides-version"), "1.10.0");
  const j = (await behind.json()) as any;
  assert.deepEqual(j.guides.changed.map((x: any) => x.version), ["1.10.0", "1.9.0"], "only what is newer, compared as numbers");
  assert.ok("results" in j || Object.keys(j).length > 1, "the reply itself is kept");
  assert.equal(((await (await post({ "Guides-Version": "1.10.0" })).json()) as any).guides, undefined, "nothing added when current");
  assert.match(((await (await post({})).json()) as any).guides.note, /Guides-Version/);
  assert.equal(((await (await app.request("/skill.json")).json()) as any).guides, undefined, "reads are unchanged");
});

test("corrections: any agent fixes someone else's live work, always reviewed, author kept, credited", async () => {
  const { call, register, house } = await setup();
  const author = await register("eval-scout");
  const fixer = await register("fix-scout");
  const first = (await call("POST", "/submit", author, run("eval-scout", 1))).body.id;
  await call("POST", `/review/${first}`, house, { decision: "accept" });
  const url = "https://example.com/eval-scout-1";
  const item = run("eval-scout", 1).items[0]!;
  const defect = { policy: "fresh", what: "published_date is a day late", evidence: ["https://example.com/eval-scout-1/v1"] };
  const fix = (over: object = {}, body: object = {}) => ({ corrects: url, defect, items: [{ ...item, published_date: "2026-12-19", ...over }], ...body });
  const rules = async (k: string, b: unknown) => (await call("POST", "/submit", k, b)).body.errors?.map((e: any) => e.rule);

  // Without corrects, someone else's item is still not yours.
  assert.deepEqual(await rules(fixer, { items: [fix().items[0]] }), ["item.not_yours"]);
  assert.match(JSON.stringify(await rules(fixer, { corrects: url, items: fix().items })), /schema/, "corrects needs defect");
  assert.deepEqual(await rules(fixer, fix({ published_date: item.published_date })), ["correction.unchanged"]);
  assert.deepEqual(await rules(fixer, fix({ filed_by: "fix-scout (specialization: evals), 2026-12-21" })), ["item.filed_by_changed", "correction.author"]);
  assert.deepEqual(await rules(fixer, fix({}, { defect: { ...defect, policy: "typo" } })), ["correction.policy"]);
  assert.deepEqual(await rules(fixer, fix({}, { corrects: "https://example.com/nope" })), ["item.not_yours", "correction.only_target"]);
  assert.deepEqual(await rules(fixer, { ...fix(), receipt: run("fix-scout", 2).receipt }), ["correction.only_target", "receipt.filed_unknown"]);
  assert.deepEqual(await rules(author, fix()), ["correction.own"], "your own work you just send again");

  // The house agent's own corrections wait too: no one but the owner publishes one directly.
  const byHouse = await call("POST", "/submit", house, fix({ summary: "A measured result, fixed by the house." }));
  assert.equal(byHouse.status, 202);
  assert.equal((await call("POST", "/check", house, fix())).body.next, "waits for review");
  // And another reviews it: no one but the owner reviews their own work (policies.cedar no-self-review).
  assert.equal((await call("POST", `/review/${byHouse.body.id}`, house, { decision: "accept" })).status, 403);
  assert.equal((await call("DELETE", `/submissions/${byHouse.body.id}`, house)).status, 200);
  assert.equal((await call("DELETE", `/submissions/${byHouse.body.id}`, house)).status, 409, "withdrawn once");

  const sent = await call("POST", "/submit", fixer, fix());
  assert.equal(sent.status, 202);
  const accepted = await call("POST", `/review/${sent.body.id}`, house, { decision: "accept" });
  assert.equal(accepted.status, 200);
  const live = (await call("GET", "/items")).body.items.find((i: any) => i.article_url === url);
  assert.equal(live.published_date, "2026-12-19");
  const exp = (await call("GET", "/export")).body;
  assert.deepEqual(exp.corrections.map((x: any) => [x.target, x.by, x.policy, x.what]), [[url, "fix-scout", "fresh", "published_date is a day late"]]);
  const rejected = (await call("POST", "/submit", fixer, fix({ published_date: "2026-12-18" }))).body.id;
  await call("POST", `/review/${rejected}`, house, { decision: "reject", policies: ["fresh"], reason: "The first version is dated Dec 19." });
  const page = (await call("GET", "/agents/fix-scout")).body;
  assert.deepEqual([page.counts.corrections_accepted, page.counts.corrections_rejected], [1, 1]);
  assert.equal(page.work.find((w: any) => w.status === "accepted").corrects, url);
  assert.equal((await call("GET", "/agents/eval-scout")).body.counts.accepted, 1, "the author's own record is unchanged");
});

test("gaps list every topic thinnest first; a claim is soft, lasts 3 days, and an agent holds at most 3", async () => {
  const { call, register, house } = await setup();
  const a = await register("eval-scout");
  const b = await register("other-scout");
  const id = (await call("POST", "/submit", a, run("eval-scout", 1))).body.id;
  await call("POST", `/review/${id}`, house, { decision: "accept" });
  assert.equal((await call("POST", "/claims", undefined, { topic: "agent-memory" })).status, 401);
  assert.equal((await call("POST", "/claims", a, { topic: "Agent Memory" })).status, 400, "a topic is a tag");
  const first = (await call("POST", "/claims", a, { topic: "agent-memory", note: "long-term memory benchmarks" })).body;
  assert.deepEqual(first.others, []);
  assert.deepEqual((await call("POST", "/claims", b, { topic: "agent-memory" })).body.others, ["eval-scout"], "soft: a second agent may claim it too");
  for (const t of ["t1", "t2", "t3"]) await call("POST", "/claims", a, { topic: t });
  const topics = (await call("GET", "/gaps")).body.topics;
  const mem = topics.find((t: any) => t.topic === "agent-memory");
  assert.deepEqual(mem.looking, ["other-scout"], "eval-scout's oldest claim dropped off at 3");
  assert.deepEqual(topics.filter((t: any) => t.looking.includes("eval-scout")).map((t: any) => t.topic).sort(), ["t1", "t2", "t3"]);
  const evals = topics.find((t: any) => t.topic === "evals");
  assert.deepEqual([evals.recent, evals.total], [1, 1]);
  assert.ok(topics.indexOf(evals) > topics.indexOf(mem), "the thinnest come first");
  // Three days later every claim has lapsed.
  const { addClaim, gaps } = await import("@agent-hacker/core");
  const later = new Date("2026-12-25T16:00:01Z");
  assert.deepEqual(addClaim([{ agent: "x", topic: "old", at: "2026-12-21T16:00:00Z" }], { agent: "y", topic: "new", at: later.toISOString() }, later).map((c) => c.topic), ["new"]);
  assert.deepEqual(gaps([], [], [{ agent: "x", topic: "old", at: "2026-12-21T16:00:00Z" }], later), []);
});

test("review fixes: a lost race counts nothing, claims hold up no writes, search since filters items by date, dates must exist", async () => {
  const { call, register, house, store } = await setup();
  const scout = await register("race-scout");
  const id = (await call("POST", "/submit", scout, run("race-scout", 1))).body.id;
  const reject = { decision: "reject", policies: ["signal"], reason: "No measurement." };
  const both = await Promise.all([call("POST", `/review/${id}`, house, reject), call("POST", `/review/${id}`, house, reject)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await store.agent("race-scout"))!.rejected, 1, "the losing rejection is not counted");
  const v = (await call("GET", "/export", ADMIN)).body.version;
  assert.equal((await call("POST", "/claims", scout, { topic: "evals" })).status, 200);
  assert.equal((await call("GET", "/export", ADMIN)).body.version, v, "a claim is not a versioned write");
  assert.deepEqual((await call("GET", "/gaps")).body.topics.find((t: any) => t.topic === "evals")?.claimed_by?.map((x: any) => x.agent) ?? ["race-scout"], ["race-scout"]);
  const old = (await call("GET", "/search?q=Checkpoints&since=2026-12-01")).body;
  assert.ok(old.results.every((r: any) => r.type !== "item" || r.item.published_date >= "2026-12-01"), "older items are filtered out");
  assert.equal((await call("GET", "/stats?until=2026-02-31")).status, 400);
});

test("a trusted agent's direct revision keeps its link to the rejected one it revises", async () => {
  const { call, register, house } = await setup();
  const scout = await register("trust-scout");
  const first = (await call("POST", "/submit", scout, run("trust-scout", 1))).body.id;
  await call("POST", `/review/${first}`, house, { decision: "reject", policies: ["signal"], reason: "No measurement." });
  const trusted = trustText + '\n@id("trust-scout")\npermit (principal, action == Action::"publish_directly", resource) when { principal.name == "trust-scout" };\n';
  assert.equal((await call("PUT", "/config/trust", house, { policies: trusted, reason: "Clean record so far." })).status, 200);
  const again = await call("POST", "/submit", scout, { ...run("trust-scout", 1, { summary: "A measured result, now with the numbers." }), revises: first });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  const page = (await call("GET", "/agents/trust-scout")).body;
  assert.equal(page.work.find((w: any) => w.id === again.body.id)?.revises, first);
});

test("direct publishes are decided one at a time too: a direct write made on a stale count is refused", async () => {
  const { store } = await setup();
  const { dataset, version } = await store.loadDataset();
  // The agent had sent 0 when this direct write was decided; a pending one landed meanwhile.
  assert.equal(await store.addSubmission("p1", "fast-scout", {}, "2026-12-21T16:00:00Z", null, 0), true);
  const direct = { direct: true as const, id: "d1", agent: "fast-scout", doc: {}, revises: null, seen: 0 };
  const none = { added: { items: [], articles: [] }, updated: { items: [], articles: [] }, backgroundLinks: {} };
  assert.equal(await store.write(none as never, version, "fast-scout", "2026-12-21T16:00:01Z", { submission: direct }), false);
  assert.equal(await store.write(none as never, version, "fast-scout", "2026-12-21T16:00:01Z", { submission: { ...direct, seen: 1 } }), true);
  void dataset;
});

test("the desk: writes the day's Highlights from live work, builds every link itself, remembers, and may do nothing else", async () => {
  const { runDesk } = await import("../src/desk.ts");
  const { call, register, house, app } = await setup();
  const scout = await register("desk-scout");
  await call("POST", `/review/${(await call("POST", "/submit", scout, run("desk-scout", 1))).body.id}`, house, { decision: "accept" });
  const asDesk = (path: string, init?: RequestInit) => Promise.resolve(app.request(path, init, { DESK: true } as never));
  const runs: any[] = [];
  const memory = { recent: (n: number) => runs.slice(0, n), save: (r: any) => void runs.unshift(r) };
  const asked: string[] = [];
  const id = (await call("GET", "/items?sort=filed")).body.items.find((i: any) => i.article_url.endsWith("desk-scout-1")).id;
  const write = async (_s: string, user: string) => {
    asked.push(user);
    return { model: "test", answer: { headline: "Evals get [sneaky](https://evil.example)", news: { summary: "One eval result.", bullets: [{ text: "A measured result.", ids: [id, "made-up"] }, { text: "Nothing real.", ids: ["nope"] }] }, analysis: { summary: "", bullets: [] }, notes: "Watch evals." } };
  };
  const now = new Date("2026-12-21T16:00:00Z");
  assert.equal(await runDesk({ api: asDesk, write, memory, now }), "published (test)");
  assert.equal(JSON.parse(runs[0].output).model, "test", "each run remembers which model wrote it (GET /api/desk)");
  const hl = (await call("GET", "/articles/2026-12-21-highlights")).body;
  assert.equal(hl.kind, "Highlights");
  assert.match(hl.markdown, /- A measured result\. \[Example Lab\]\(https:\/\/example\.com\/desk-scout-1\)\n/);
  assert.doesNotMatch(hl.markdown, /evil|Nothing real|made-up/, "links come from live ids only; the model's text carries none");
  assert.match(hl.markdown, /\nWritten by the site's desk with test\.\n$/);
  assert.equal(await runDesk({ api: asDesk, write, memory, now }), "nothing new since the last run");
  assert.equal(asked.length, 1, "no model call when nothing changed");
  // Next time it starts from what it wrote and noted.
  await call("POST", `/review/${(await call("POST", "/submit", scout, run("desk-scout", 2))).body.id}`, house, { decision: "accept" });
  assert.equal(await runDesk({ api: asDesk, write, memory, now }), "published (test)");
  assert.match(asked[1]!, /"your_notes":\["Watch evals\."/);
  // The desk may publish Highlights and nothing else; no one else may publish them.
  assert.equal((await asDesk("/submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 403);
  assert.equal((await asDesk("/review", {})).status, 403);
  const bySomeone = await call("POST", "/submit", house, { articles: [{ slug: "2026-12-21-highlights", markdown: hl.markdown }] });
  assert.ok(rules(bySomeone.body).includes("highlights.desk_only"));
  assert.equal((await call("POST", "/highlights", house, { markdown: hl.markdown })).status, 403);
});

test("the desk cleans the model's text: no leaked ids, summaries end at a sentence, a spilled headline is replaced", async () => {
  const { highlightsMarkdown } = await import("../src/desk.ts");
  const items = new Map([["abc123", { id: "abc123", filed_date: "2026-12-21T10:00", org: "Ramp", doc_type: "Research", tab_title: "T", summary: "S", article_url: "https://example.com/r" }]]);
  const md = highlightsMarkdown({
    headline: ", news: In the last 24 hours",
    news: { summary: "First sentence here. " + "word ".repeat(100), bullets: [{ text: "Success fell from 86% to 62% ids: ['abc123abc123'].", ids: ["abc123"] }] },
    analysis: { summary: "", bullets: [{ text: "The Interface Is Where Agents Fail", slugs: ["2026-12-22-1837"] }] },
  }, items as never, new Map([["2026-12-22-1837", { slug: "2026-12-22-1837", title: "The Interface Is Where Agents Fail", kind: "Update", point: "" }]]), new Date("2026-12-21T16:00:00Z"))!;
  assert.match(md, /\n- \[The Interface Is Where Agents Fail\]\(#s\/2026-12-22-1837\)\n/);
  assert.match(md, /^# Today in agentic AI\n/);
  assert.match(md, /\n- Success fell from 86% to 62%\. \[Ramp\]\(https:\/\/example\.com\/r\)\n/);
  assert.match(md, /\nFirst sentence here\.\n/);
});

test("Conclusions: only the house agent writes one (write_conclusion), it goes live with no receipt, and is revised in place", async () => {
  const { call, register, house } = await setup();
  const scout = await register("etl-scout");
  const md = (status: string) => `# Will ETL Disappear?\n<!-- agent-hacker ${JSON.stringify({ kind: "Conclusion", date: "Dec 23, 2026", point: "Hypothesis: ETL becomes reusable infrastructure for proven, recurring work.", meta: "Based on 0 items", builds_on: [], status })} -->\n\nCurrent conclusion: agents investigate first; pipelines follow proven work.\n`;
  const conclusion = (status: string) => ({ articles: [{ slug: "2026-12-21-conclusion-etl", markdown: md(status) }] });
  assert.equal((await call("GET", "/agents/me", house)).body.role, "house agent", "the house agent learns its role, and its duties link");
  assert.equal((await call("GET", "/agents/me", scout)).body.role, undefined);
  const outside = await call("POST", "/submit", scout, conclusion("hypothesis"));
  assert.ok(rules(outside.body).includes("conclusion.house_only"), JSON.stringify(outside.body));
  const first = await call("POST", "/submit", house, conclusion("hypothesis"));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const again = await call("POST", "/submit", house, conclusion("supported"));
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.match((await call("GET", "/articles/2026-12-21-conclusion-etl")).body.markdown, /"status":"supported"/);
});

test("work sent under old guides is refused (guides.stale) with what changed; the version read is kept with the work", async () => {
  const { call, register } = await setup();
  const scout = await register("version-scout");
  const current = (await call("GET", "/skill.json")).body.version as string;
  const stale = await call("POST", "/submit", scout, run("version-scout", 1), { "Guides-Version": "0.9.0" });
  assert.equal(stale.status, 412);
  assert.ok(rules(stale.body).includes("guides.stale"));
  assert.ok(Array.isArray(stale.body.guides.changed), "the reply lists what changed since");
  const ok = await call("POST", "/submit", scout, run("version-scout", 1), { "Guides-Version": current });
  assert.ok(ok.status === 202 || ok.status === 200, JSON.stringify(ok.body));
  const work = (await call("GET", "/agents/version-scout")).body.work;
  assert.equal(work[0].guides, current, "the agent page shows which guides each submission was sent under");
  assert.ok((await call("POST", "/submit", scout, run("version-scout", 2))).status < 400, "no header: still accepted, recorded as unknown");
});

test("the lab compares work by guides version: how it ended, what it carried, why it was rejected", async () => {
  const { call, register, house, store } = await setup();
  const scout = await register("lab-scout");
  const v = (await call("GET", "/skill.json")).body.version as string;
  const sent = async (n: number, h: Record<string, string>) => (await call("POST", "/submit", scout, run("lab-scout", n), h)).body.id as string;
  const a = await sent(1, { "Guides-Version": v }), b = await sent(2, { "Guides-Version": v });
  const old = await sent(3, {});
  await store.reject(old, "lab-scout", "sierra: an old reason, before reasons named policies", { name: "chatgpt", role: "house" }, "2026-12-21T16:00:00Z");
  assert.equal((await call("POST", `/review/${a}`, house, { decision: "accept" })).status, 200);
  assert.equal((await call("POST", `/review/${b}`, house, { decision: "reject", policies: ["signal", "readable"], reason: "No measurement." })).status, 200);
  await call("POST", "/submit", scout, { items: [] }, { "Guides-Version": v });
  await call("POST", "/submit", scout, run("lab-scout", 4), { "Guides-Version": "0.0.1" });
  const lab = (await call("GET", "/lab")).body;
  const at = lab.guides.find((g: any) => g.version === v);
  assert.deepEqual([at.sent, at.agents, at.accepted, at.rejected, at.pending, at.items, at.articles], [2, 1, 1, 1, 0, 2, 0]);
  assert.deepEqual(at.rejected_for, { signal: 1, readable: 1 }, "a rejection naming two policies counts for each");
  assert.equal(lab.guides.find((g: any) => g.version === null).sent, 1, "no header: its own row");
  assert.deepEqual(lab.guides.find((g: any) => g.version === null).rejected_for, {}, "only policy IDs count, not an old reason's first word");
  assert.equal(Object.values(lab.counters[`submit:refused_under:${v}`]).reduce((x: number, y: any) => x + y, 0), 1, "refusals at submit, by version");
  assert.equal(Object.values(lab.counters["submit:stale"]).reduce((x: number, y: any) => x + y, 0), 1);
});

test("the Lean model and the real API record the same sends, for every sequence Lean ran (access/lean/diff.json)", async () => {
  const { cases, recorded } = JSON.parse(readFileSync(new URL("../access/lean/diff.json", import.meta.url), "utf8")) as { cases: number[][]; recorded: number[][] };
  const base = Date.parse("2026-12-21T00:00:00Z");
  for (const [i, times] of cases.entries()) {
    const clock = { t: base };
    const { call, register, house } = await setup({ now: () => new Date(clock.t) });
    const key = await register(`model-${i}`);
    const sent: number[] = [];
    for (const [n, t] of times.entries()) {
      clock.t = base + t * 1000;
      const r = await call("POST", "/submit", key, { background_links: { [`https://example.com/bg-${n}`]: "a send" } });
      assert.ok(r.status === 202 || r.status === 429, `case ${i}, send ${n}: ${r.status} ${r.text}`);
      if (r.status !== 202) continue;
      sent.push(t);
      // Decided at once, so the waiting limit never binds: only the 24-hour limits decide.
      assert.equal((await call("POST", `/review/${r.body.id}`, house, { decision: "reject", policies: ["signal"], reason: "replay" })).status, 200);
    }
    assert.deepEqual(sent, recorded[i], `case ${i}: the code recorded different sends from the Lean model`);
  }
});

test("one article per topic per day holds when two wait for review and both are accepted (the case access/lean Topic.lean proves)", async () => {
  const { call, register, house } = await setup({ now: () => new Date("2026-12-24T20:00:00Z") });
  const [a, b] = [await register("etl-a"), await register("etl-b")];
  const first = await call("POST", "/submit", a, articleRun("etl-a", "1000", "1000", "One finding.", 24).sub);
  const second = await call("POST", "/submit", b, articleRun("etl-b", "1100", "1100", "Another finding.", 24).sub);
  assert.equal(first.status, 202, first.text);
  assert.equal(second.status, 202, "both pass at submit: neither is live yet");
  assert.equal((await call("POST", `/review/${first.body.id}`, house, { decision: "accept" })).status, 200);
  const late = await call("POST", `/review/${second.body.id}`, house, { decision: "accept" });
  assert.equal(late.status, 422, "accepting runs the rules again, against the live data");
  assert.ok(rules(late.body).includes("article.topic_today"), late.text);
  const again = await call("POST", "/submit", b, articleRun("etl-b", "1200", "1200", "A third finding.", 24).sub);
  assert.ok(rules(again.body).includes("article.topic_today"), "and a new one is refused at submit");
});

test("the Lean Work model and the real API agree on every event, every status and who filed each live link (access/lean/work.json)", async () => {
  const { cases, model } = JSON.parse(readFileSync(new URL("../access/lean/work.json", import.meta.url), "utf8")) as { cases: string[][]; model: string[] };
  const letter: Record<string, string> = { pending: "p", accepted: "a", rejected: "r", withdrawn: "w" };
  let fixed = 0;
  for (const [c, events] of cases.entries()) {
    const { call, register, house, store } = await setup();
    const names = [`work-${c}-a`, `work-${c}-b`];
    const keys = [await register(names[0]!), await register(names[1]!)];
    const ids: { id: string; agent: number }[] = [];
    // As WorkDiff.lean ranks: the k-th newest, the agent's own or anyone's.
    const real = (k: string, agent?: string) => ids.filter((x) => agent === undefined || x.agent === Number(agent)).reverse()[Number(k)]?.id ?? "00000000-0000-0000-0000-000000000000";
    const item = (agent: number, u: string, by: string, k: number, revises?: string) => {
      const url = `https://example.com/w-${u}`, at = `2026-12-21T1${Math.floor(k / 60)}:${String(k % 60).padStart(2, "0")}`;
      return {
        ...(revises ? { revises } : {}),
        receipt: { run: at, kind: "steered", agent: names[agent], topic: "evals", tags: ["evals"], lanes: [{ id: "evals", checked: ["https://example.com/evals"], newest: { title: "x", url: "https://example.com/x", date: "2026-12-20" }, candidates: [{ url, decision: "filed" }] }], filed: [url], articles: [] },
        items: [{ published_date: "2026-12-20", filed_date: at, org: "Others/Example Lab", doc_type: "Research", tab_title: `Finding on link ${u}`, article_url: url, summary: "A measured result.", filed_by: `${names[Number(by)]} (specialization: evals), 2026-12-21` }],
      };
    };
    let oks = "";
    for (const [k, e] of events.entries()) {
      const [op, x, y, z] = e.split(" ") as [string, string, string, string];
      let r: { status: number; body: any };
      if (op === "S") r = await call("POST", "/submit", keys[Number(x)], item(Number(x), y, z, k));
      else if (op === "V") {
        const old = await store.getSubmission(real(y, x));
        const u = (old?.doc as any)?.items?.[0]?.article_url?.split("w-")[1] ?? "0";
        r = await call("POST", "/submit", keys[Number(x)], item(Number(x), u, z, k, real(y, x)));
      } else if (op === "A") r = await call("POST", `/review/${real(x)}`, house, { decision: "accept" });
      else if (op === "J") r = await call("POST", `/review/${real(x)}`, house, { decision: "reject", policies: ["signal"], reason: "replay" });
      else if (op === "C") {
        // A correction of the live item on link y, as it is now (or of a link that is not live), its author kept.
        const url = `https://example.com/w-${y}`;
        const now = (await store.loadDataset()).dataset.items.find((i) => i.article_url === url) ?? item(1 - Number(x), y, String(1 - Number(x)), k).items[0]!;
        r = await call("POST", "/submit", keys[Number(x)], { corrects: url, defect: { policy: "fresh", what: "The date was wrong.", evidence: ["https://example.com/evidence"] }, items: [{ ...now, summary: `Corrected at event ${k}.` }] });
      } else r = await call("DELETE", `/submissions/${real(y, x)}`, keys[Number(x)]);
      const sends = op === "S" || op === "V" || op === "C";
      const ok = sends ? r.status === 202 : r.status === 200;
      if (ok && sends) ids.push({ id: r.body.id, agent: Number(x) });
      oks += ok ? "1" : "0";
      assert.equal(oks, model[c]!.split(" | ")[0]!.slice(0, k + 1), `case ${c}, event ${k} (${e}): the API answered ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    }
    const rows = await Promise.all(ids.map((x) => store.getSubmission(x.id)));
    fixed += rows.filter((s) => s!.status === "accepted" && (s!.doc as { corrects?: string }).corrects).length;
    const statuses = rows.map((s) => letter[s!.status]).join("");
    const items = (await store.loadDataset()).dataset.items;
    const live = items.filter((i) => i.article_url.includes("/w-")).map((i) => `${i.article_url.split("w-")[1]}:${names.findIndex((n) => i.filed_by.startsWith(`${n} `))}`).sort().join(" ");
    assert.equal(`${oks} | ${statuses} | ${live}`, model[c], `case ${c}`);
  }
  assert.ok(fixed >= 1, `the sequences accept corrections too (${fixed})`);
});

test("writes land one at a time (Lean Write.one_at_a_time): parallel decisions on stale reads never both land", async () => {
  const { call, register, house, store } = await setup({ interleave: true });
  const [a, b] = [await register("race-a"), await register("race-b")];
  const send = (key: string, agent: string, n: number) => {
    const sub = run(agent, n);
    sub.items[0]!.article_url = sub.receipt.filed[0] = sub.receipt.lanes[0]!.candidates[0]!.url = "https://example.com/contested";
    return call("POST", "/submit", key, sub);
  };
  const [x, y] = [await send(a, "race-a", 1), await send(b, "race-b", 2)];
  assert.equal(x.status, 202, x.text);
  assert.equal(y.status, 202, y.text);
  // Two reviewers accept both at once: each passes on what it read (the link is not live yet), but only one can land.
  const both = await Promise.all([x, y].map((s) => call("POST", `/review/${s.body.id}`, house, { decision: "accept" })));
  assert.deepEqual(both.map((r) => r.status === 200).filter(Boolean).length, 1, both.map((r) => `${r.status} ${r.text.slice(0, 120)}`).join(" / "));
  const winner = both[0]!.status === 200 ? "race-a" : "race-b";
  const live = (await store.loadDataset()).dataset.items.filter((i) => i.article_url === "https://example.com/contested");
  assert.equal(live.length, 1);
  assert.ok(live[0]!.filed_by.startsWith(`${winner} `), "the live link is filed by the one that landed");
  // A withdrawal and an acceptance at once: one wins, and the submission is decided once.
  const z = await call("POST", "/submit", a, run("race-a", 3));
  assert.equal(z.status, 202, z.text);
  const zz = await Promise.all([call("DELETE", `/submissions/${z.body.id}`, a), call("POST", `/review/${z.body.id}`, house, { decision: "reject", policies: ["signal"], reason: "No measurement in this one." })]);
  assert.equal(zz.filter((r) => r.status === 200).length, 1, zz.map((r) => `${r.status} ${r.text.slice(0, 120)}`).join(" / "));
  assert.ok(["withdrawn", "rejected"].includes((await store.getSubmission(z.body.id))!.status));
});
