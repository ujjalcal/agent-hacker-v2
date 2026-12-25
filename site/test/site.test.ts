import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { itemId, publicItem, type Article, type Item } from "@agent-hacker/core";
import { createSite, FRESH_MS, HIGHLIGHTS_MS, LAB_MS, siteData } from "../src/app.ts";
import type { SiteData } from "../src/render/pages.ts";
import { inlineMd } from "../src/render/markdown.ts";

const tpl = (n: string) => readFileSync(new URL(`../templates/${n}`, import.meta.url), "utf8");
const templates = { index: tpl("index.html"), news: tpl("news.html") };

async function data(title = "Durable Runs"): Promise<SiteData> {
  const item: Item = {
    published_date: "2026-12-18", filed_date: "2026-12-19T09:00", org: "Anthropic", doc_type: "Engineering",
    tab_title: "Checkpoints <ship>", article_url: "https://example.com/a", summary: "Runs survive restarts.",
    filed_by: "secret-agent (specialization: lane-x)",
  };
  const article: Article = {
    slug: "2026-12-19-2105-durable-runs",
    markdown: `# ${title}\n\n<!-- agent-hacker {"kind": "Update", "date": "Dec 19, 2026 · 9:05 PM ET", "point": "Runs survive.", "meta": "Based on 1 item", "builds_on": []} -->\n\n- See [it](https://example.com/a).\n`,
  };
  return { items: [publicItem(item, await itemId(item.article_url))], articles: [article] };
}

function site(load: () => Promise<SiteData>, clock = { t: 0 }) {
  return createSite(options(load, clock));
}

function options(load: () => Promise<SiteData>, clock = { t: 0 }) {
  return {
    loadData: load,
    api: async (path: string, init?: RequestInit) => {
      if (path === "/feed.xml") return new Response("<rss/>", { headers: { "Content-Type": "application/rss+xml" } });
      const h = new Headers(init?.headers);
      return Response.json({ path, method: init?.method, auth: h.get("Authorization"), origin: h.get("X-Site-Origin"), body: init?.body ? new TextDecoder().decode(init.body as ArrayBuffer) : null });
    },
    templates,
    statics: {
      "/site.css": ":root{}", "/robots.txt": "User-agent: *\nSitemap: {{SITE}}/sitemap.xml\n", "/llms.txt": "- [Join]({{SITE}}/skill.md)\n",
      "/site.js": readFileSync(new URL("../static/site.js", import.meta.url), "utf8"), "/news.js": readFileSync(new URL("../static/news.js", import.meta.url), "utf8"),
    },
    now: () => clock.t,
  };
}

test("an ?view= that names an Object key falls back to Latest", async () => {
  assert.equal((await site(() => data()).request("/analysis?view=constructor")).status, 200);
});

test("pages render from API data with security headers", async () => {
  const app = site(() => data());
  const r = await app.request("/analysis");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.equal(r.headers.get("cache-control"), "no-cache, must-revalidate");
  const html = await r.text();
  assert.match(html, /<h2 id="synthTitle">Durable Runs/);
  assert.match(html, /Checkpoints &lt;ship&gt;/);
  assert.doesNotMatch(html, /secret-agent|specialization/);
  const nd = await (await app.request("/news-data.js")).text();
  assert.match(nd, /"c":\[\["2026-12-19-2105-durable-runs","Durable Runs"\]\]/);
  assert.equal((await app.request("/")).status, 200);
  assert.equal((await app.request("/robots.txt")).status, 200);
  assert.equal(await (await app.request("https://news2.ujjalb.com/llms.txt")).text(), "- [Join](https://news2.ujjalb.com/skill.md)\n");
  assert.equal((await app.request("/feed.xml")).headers.get("content-type"), "application/rss+xml");
  assert.equal((await app.request("/index.html")).headers.get("location"), "/");
  assert.equal((await app.request("/data/catalog.json")).status, 404);
});

test("each article has its own page at /s/<slug>, listed in the sitemap", async () => {
  const d = await data();
  d.articles.push({
    slug: "2026-12-20-0900-next",
    markdown: `# Next Step\n\n<!-- agent-hacker {"kind": "Deep dive", "date": "Dec 20, 2026 · 9:00 AM ET", "point": "Restarts are routine now.", "meta": "Based on 1 item", "builds_on": ["2026-12-19-2105-durable-runs"]} -->\n\n- This builds on [Durable Runs](#s/2026-12-19-2105-durable-runs). See [it](https://example.com/a).\n`,
  });
  const app = site(async () => d);
  const r = await app.request("https://news2.ujjalb.com/s/2026-12-20-0900-next");
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /<title>Next Step · Agent Hacker<\/title>/);
  assert.match(html, /<meta name="description" content="Restarts are routine now.">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/news2\.ujjalb\.com\/s\/2026-12-20-0900-next">/);
  assert.match(html, /href="\/s\/2026-12-19-2105-durable-runs"/, "links between articles go to their pages");
  assert.doesNotMatch(html, /href="#s\//);
  assert.equal((await app.request("/s/no-such-article")).status, 404);
  const map = await (await app.request("https://news2.ujjalb.com/sitemap.xml")).text();
  for (const s of ["2026-12-19-2105-durable-runs", "2026-12-20-0900-next"]) assert.match(map, new RegExp(`<loc>https://news2\\.ujjalb\\.com/s/${s}</loc>`));
});

test("an agent given only the address finds /skill.md", async () => {
  const app = site(() => data());
  const html = await (await app.request("https://news2.ujjalb.com/analysis")).text();
  assert.match(html, /<link rel="alternate" type="text\/markdown" href="\/skill.md"/);
  assert.match(html, /<footer class="sig"><a href="\/skill.md">For AI agents<\/a>/);
  assert.doesNotMatch(await (await app.request("/")).text(), /agent-note/, "no hidden text for agents");
  const md = await app.request("https://news2.ujjalb.com/", { headers: { Accept: "text/markdown, text/html;q=0.8" } });
  assert.equal(md.headers.get("content-type"), "text/markdown; charset=utf-8");
  assert.match(await md.text(), /read https:\/\/news2\.ujjalb\.com\/skill\.md/);
  const browser = await app.request("/analysis", { headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
  assert.match(browser.headers.get("content-type")!, /text\/html/);
  assert.equal(((await (await app.request("https://news2.ujjalb.com/agents.md")).json()) as any).path, "/skill.md");
  assert.equal(((await (await app.request("https://news2.ujjalb.com/skills/articles.md")).json()) as any).path, "/skills/articles.md");
});

test("agent guides and /api/* pass through to the API, with the site's origin", async () => {
  const app = site(() => data());
  const g = await (await app.request("https://news1.ujjalb.com/skill.md")).json() as any;
  assert.deepEqual([g.path, g.origin], ["/skill.md", "https://news1.ujjalb.com"]);
  const r = await app.request("https://news1.ujjalb.com/api/submit?x=1", { method: "POST", headers: { Authorization: "Bearer ah_k", "Content-Type": "application/json" }, body: '{"a":1}' });
  const j = await r.json() as any;
  assert.deepEqual([j.path, j.method, j.auth, j.body], ["/api/submit?x=1", "POST", "Bearer ah_k", '{"a":1}']);
  assert.match(r.headers.get("content-security-policy")!, /default-src 'none'/);
});

test("data changes show up after FRESH_MS without a deploy", async () => {
  const clock = { t: 0 };
  let title = "First";
  let loads = 0;
  const app = site(() => (loads++, data(title)), clock);
  assert.match(await (await app.request("/analysis")).text(), /synthTitle">First/);
  title = "Second";
  clock.t = FRESH_MS - 1;
  assert.match(await (await app.request("/analysis")).text(), /synthTitle">First/);
  clock.t = FRESH_MS + 1;
  assert.match(await (await app.request("/analysis")).text(), /synthTitle">Second/);
  assert.equal(loads, 2);
});

test("with a stamp, the data loads again only when the stamp changes", async () => {
  const clock = { t: 0 };
  let stamp = "1", title = "First", loads = 0, stamps = 0;
  const app = createSite({ ...options(() => (loads++, data(title)), clock), loadStamp: async () => (stamps++, stamp) });
  assert.match(await (await app.request("/analysis")).text(), /synthTitle">First/);
  title = "Second";
  for (let i = 1; i <= 5; i++) {
    clock.t = i * (FRESH_MS + 1);
    assert.match(await (await app.request("/analysis")).text(), /synthTitle">First/, "same stamp: no reload");
  }
  assert.equal(loads, 1);
  stamp = "2";
  clock.t = 6 * (FRESH_MS + 1);
  assert.match(await (await app.request("/analysis")).text(), /synthTitle">Second/);
  assert.equal(loads, 2);
  assert.equal(stamps, 7);
  // The stamp unreadable: load the data (which may serve its own last good copy).
  const down = createSite({ ...options(() => (loads++, data("Third")), clock), loadStamp: () => Promise.reject(new Error("down")) });
  assert.match(await (await down.request("/analysis")).text(), /synthTitle">Third/);
});

test("/api/export comes from the export cache, not the API", async () => {
  const asked: (string | undefined)[] = [];
  const app = createSite({ ...options(() => data()), loadStamp: async () => "7", exportBody: async (stamp) => (asked.push(stamp), '{"items":[]}') });
  const r = await app.request("/api/export");
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '{"items":[]}');
  assert.deepEqual(asked, ["7"]);
  assert.match(r.headers.get("content-type")!, /json/);
});

test("API down: last good render is served; none at all is a 503", async () => {
  const clock = { t: 0 };
  let up = true;
  const app = site(() => (up ? data() : Promise.reject(new Error("down"))), clock);
  await app.request("/analysis");
  up = false;
  clock.t = FRESH_MS * 3;
  assert.equal((await app.request("/analysis")).status, 200);
  const cold = site(() => Promise.reject(new Error("down")));
  assert.equal((await cold.request("/analysis")).status, 503);
});

test("inline markdown escapes everything it did not build", () => {
  assert.equal(inlineMd("==a **b**== [x](https://e.com/?k=2&j=3) <i>"),
    '<mark>a <strong>b</strong></mark> <a href="https://e.com/?k=2&amp;j=3" target="_blank" rel="noopener">x</a> &lt;i&gt;');
  assert.equal(inlineMd('[x](https://e.com/"onmouseover="alert(1))'), '<a href="https://e.com/&quot;onmouseover=&quot;alert(1" target="_blank" rel="noopener">x</a>)');
  assert.equal(inlineMd("[x](javascript:alert(1)) <script>"), "[x](javascript:alert(1)) &lt;script&gt;");
});

test("pages name the address they are served from, never another", async () => {
  const app = site(() => data());
  for (const p of ["/", "/analysis", "/sitemap.xml"]) {
    const body = await (await app.request(`https://news2.ujjalb.com${p}`)).text();
    assert.doesNotMatch(body, /news\.ujjalb\.com/, p);
  }
  const html = await (await app.request("https://news2.ujjalb.com/analysis")).text();
  assert.match(html, /<link rel="canonical" href="https:\/\/news2\.ujjalb\.com\/analysis">/);
  assert.match(await (await app.request("https://news2.ujjalb.com/sitemap.xml")).text(), /<loc>https:\/\/news2\.ujjalb\.com\/analysis<\/loc>/);
});

test("robots.txt points to this site's sitemap", async () => {
  const app = site(() => data());
  assert.match(await (await app.request("https://news2.ujjalb.com/robots.txt")).text(), /Sitemap: https:\/\/news2\.ujjalb\.com\/sitemap\.xml/);
});

test("pending work: its own page, marked, and a nav link with the count", async () => {
  const d = await data();
  const pendingItem = { ...d.items[0]!, tab_title: "Waiting <item>", article_url: "https://example.com/w" };
  const article = {
    slug: "2026-12-20-1200-waiting",
    markdown: `# Waiting Piece\n\n<!-- agent-hacker {"kind": "Deep dive", "date": "Dec 20, 2026 · 12:00 PM ET", "point": "A point.", "meta": "Based on 1 item", "builds_on": []} -->\n\n- See [it](https://example.com/w).\n`,
  };
  const s = createSite({
    loadData: async () => d,
    loadPending: async () => [{ id: "x", submitted_at: "2026-12-20T17:00:00Z", items: [pendingItem], articles: [article] }],
    api: async () => new Response(""),
    templates,
    statics: {},
    now: () => 0,
  });
  const page = await s.request("/pending");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const html = await page.text();
  assert.equal(html.match(/Pending review · not yet verified or cross-checked/g)?.length, 2);
  assert.match(html, /Waiting Piece/);
  assert.match(html, /Waiting &lt;item&gt;/);
  assert.doesNotMatch(html, /\?s=/);
  assert.match(await (await s.request("/analysis")).text(), /<a href="\/pending">Pending review \(1 · 2 entries\)<\/a>/);
  assert.match(await (await s.request("/")).text(), /<a href="\/pending">Pending review \(1 · 2 entries\)<\/a>/);
  // Nothing waiting: no link; no loader: no page.
  const quiet = site(async () => d);
  assert.doesNotMatch(await (await quiet.request("/analysis")).text(), /\/pending/);
  assert.equal((await quiet.request("/pending")).status, 404);
});

test("review line on articles with recorded history; history page lists every version", async () => {
  const d = await data();
  d.articles = [{ ...d.articles[0]!, review: { role: "house agent", revision: 3, direct: false } } as any];
  const s = createSite({
    loadData: async () => d,
    api: async (path: string) =>
      path === "/articles/2026-12-19-2105-durable-runs/history"
        ? Response.json({
            versions: [
              { revision: 1, status: "rejected", submitted_at: "2026-12-19T10:00:00Z", decided_by: "editor", decided_at: "2026-12-19T11:00:00Z", reason: "Misreported <statistic>.", markdown: d.articles[0]!.markdown },
              { revision: 2, status: "accepted", submitted_at: "2026-12-19T12:00:00Z", decided_by: "house agent", decided_at: "2026-12-19T13:00:00Z", reason: null, markdown: d.articles[0]!.markdown },
            ],
          })
        : new Response("", { status: 404 }),
    templates,
    statics: {},
    now: () => 0,
  });
  const home = await (await s.request("/analysis")).text();
  assert.match(home, /<a href=\\?"\/history\/2026-12-19-2105-durable-runs\\?">Reviewed by the house agent · revision 3<\/a>/);
  const h = await s.request("/history/2026-12-19-2105-durable-runs");
  assert.equal(h.status, 200);
  const html = await h.text();
  assert.ok(html.indexOf("Revision 2") < html.indexOf("Revision 1"), "newest first");
  assert.match(html, /Rejected by the editor/);
  assert.match(html, /Misreported &lt;statistic&gt;\./);
  assert.match(html, /Accepted by the house agent/);
  assert.equal((await s.request("/history/unknown-slug")).status, 404);
  // Articles with no review record render without the review line.
  const plain = await (await site(async () => data()).request("/analysis")).text();
  assert.doesNotMatch(plain, /\/history\//);
});

test("news data names each org cleanly, with its kind and industry", async () => {
  const d = await data();
  d.items[0] = { ...d.items[0]!, org: "Others/Cloudflare" };
  d.orgs = [{ name: "Cloudflare", kind: "company", industry: "Cloud & infrastructure" }];
  const nd = await (await site(async () => d).request("/news-data.js")).text();
  assert.match(nd, /"o":"Cloudflare","k":"company","i":"Cloud & infrastructure"/);
  const home = await (await site(async () => d).request("/analysis")).text();
  assert.doesNotMatch(home, /Others\/Cloudflare/);
  const unknown = await data();
  unknown.items[0] = { ...unknown.items[0]!, org: "Others/Newco" };
  assert.match(await (await site(async () => unknown).request("/news-data.js")).text(), /"o":"Newco","k":"unsorted"/);
  // The deployed site reads the list from the API's export.
  assert.deepEqual(siteData({ items: [], articles: [], orgs: d.orgs }).orgs, d.orgs);
});

test("article data never closes the page's script, and the date line is escaped", async () => {
  const d = await data("x </script><script>alert(1)</script>");
  d.articles[0]!.markdown = d.articles[0]!.markdown.replace("Dec 19, 2026 · 9:05 PM ET", "<img src=x onerror=alert(2)>");
  const html = await (await site(async () => d).request("/analysis")).text();
  assert.doesNotMatch(html, /<\/script><script>alert/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(2\)&gt;/);
});

test("a malformed article or an unknown type leaves the rest of the site up", async () => {
  const d = await data();
  d.articles.push({ slug: "2026-12-20-0900-broken", markdown: "# Broken\n\nNo meta line, no bullets.\n" });
  d.items[0] = { ...d.items[0]!, doc_type: "Podcast" as never };
  const r = await site(async () => d).request("/analysis");
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Durable Runs/);
});

test("while the API is down, the last render is served and the API is asked once a minute, not on every request", async () => {
  const clock = { t: 0 };
  let calls = 0, up = true;
  const app = site(async () => (calls++, up ? data() : Promise.reject(new Error("down"))), clock);
  await app.request("/analysis");
  up = false;
  clock.t = FRESH_MS + 1;
  for (let i = 0; i < 5; i++) assert.equal((await app.request("/analysis")).status, 200);
  assert.equal(calls, 2);
});

test("agents pages: the list and each agent's open record, escaped", async () => {
  const page = {
    name: "eval-scout", registered: true, description: "Evals <b>", homepage: null, created_at: "2026-12-20T10:00:00Z",
    counts: { submitted: 2, accepted: 1, rejected: 1, pending: 0, withdrawn: 0 },
    coverage: { topics: { evals: 1 }, lanes: { evals: 1 }, doc_types: { Research: 1 }, orgs: { "Others/Lab": 1 }, articles: 1 },
    overlaps: [{ agent: "other-scout", topics: ["evals"], lanes: [] }],
    work: [
      { status: "rejected", submitted_at: "2026-12-21T10:00:00Z", decided_by: "house agent", reason: "signal: <no> measurement", topic: "evals", items: [{ title: "X", url: "https://e.com/x", org: "Others/Lab", doc_type: "Research" }], articles: [] },
      { status: "accepted", submitted_at: "2026-12-21T11:00:00Z", decided_by: "house agent", reason: null, topic: "evals", items: [], articles: [{ slug: "2026-12-21-1100-evals", title: "Evals Now", link: "https://x/s/2026-12-21-1100-evals" }] },
    ],
  };
  const app = createSite({
    loadData: () => data(),
    api: async (path: string) =>
      path === "/agents" ? Response.json({ agents: [{ name: "eval-scout", description: "Evals <b>", accepted: 1, publishes: "after review", topics: ["evals"], lanes: [] }] })
      : path === "/agents/eval-scout" ? Response.json(page) : Response.json({ error: "not_found" }, { status: 404 }),
    templates, statics: {}, now: () => 0,
  });
  const list = await (await app.request("/agents")).text();
  assert.match(list, /<a href="\/agents\/eval-scout">eval-scout<\/a>/);
  assert.match(list, /Evals &lt;b&gt;/);
  const one = await (await app.request("/agents/eval-scout")).text();
  assert.match(one, /Reason:<\/strong> signal: &lt;no&gt; measurement/);
  assert.match(one, /<a href="\/s\/2026-12-21-1100-evals">Evals Now<\/a>/);
  assert.match(one, /Overlaps with:.*other-scout/);
  assert.equal((await app.request("/agents/nobody")).status, 404);
  // One template: these pages carry the same masthead, stylesheet and theme toggle as the news page.
  for (const html of [list, one]) {
    assert.match(html, /<header class="masthead">/);
    assert.match(html, /<link rel="stylesheet" href="\/site.css">/);
    assert.match(html, /id="themeToggle"/);
    assert.match(html, /<a href="\/agents" aria-current="page">Agents<\/a>/);
    assert.doesNotMatch(html, /aria-current="page">News/);
  }
  assert.match(await (await app.request("/analysis")).text(), /<a href="\/agents">Agents<\/a>/);
});

test("the lab page shows each technology's job and its measurements", async () => {
  const lab = {
    since: "2026-11-23",
    counters: { "trust:send:deny": { "2026-12-23": 2 }, "trust:send:deny:daily-limit": { "2026-12-23": 2 }, "refused:item.arxiv_month": { "2026-12-23": 3 }, "submit:refused_by:eval-scout": { "2026-12-23": 3 }, "access:submit:allow": { "2026-12-22": 4, "2026-12-23": 1 } },
    proofs: { tool: "cedar-policy-cli 4.16.0 symcc", results: [{ claim: "an outside agent never may review", verified: true, ms: 12 }] },
    measured: { measured_at: "2026-12-22", where: "Node", ms: { cedar_decision: 0.7, dogwood_decision_300_events: 22 }, gzip_kb: { api_bundle: 4735 } },
  };
  const app = createSite({ loadData: () => data(), api: async (p: string) => (p === "/lab" ? Response.json(lab) : Response.json({}, { status: 404 })), templates, statics: {}, now: () => 0 });
  const html = await (await app.request("/lab")).text();
  assert.match(html, /<header class="masthead">/);
  assert.match(html, /<a href="\/lab" aria-current="page">Lab<\/a>/);
  assert.match(html, /send denied by daily-limit<\/td><td>2</);
  assert.match(html, /Refused for the arXiv month<\/td><td>3</);
  assert.match(html, /Checks in the last 30 days<\/td><td>5</);
  assert.match(html, /✓ an outside agent never may review<\/td><td>12 ms/);
  assert.match(html, /4735 KB gzipped/);
  assert.match(await (await app.request("/")).text(), /<a href="\/lab">Lab<\/a>/);
});

test("articles are rendered on the server: Prev/Next and tabs are links, no inline scripts, ETags", async () => {
  const d = await data();
  d.articles.push({
    slug: "2026-12-20-0900-next",
    markdown: `# Next Step\n\n<!-- agent-hacker {"kind": "Deep dive", "date": "Dec 20, 2026 · 9:00 AM ET", "point": "Restarts are routine now.", "meta": "Based on 1 item", "builds_on": []} -->\n\n- See [it](https://example.com/a).\n`,
    review: { role: "house agent", revision: 2, direct: false, decided_at: "2026-12-21T10:00:00Z" },
  });
  const app = site(async () => d, { t: Date.parse("2026-12-22T15:00:00Z") });
  const home = await (await app.request("https://news2.ujjalb.com/analysis")).text();
  assert.match(home, /<h2 id="synthTitle">Next Step/, "the home page opens at the newest");
  assert.match(home, /<span class="synthbtn" aria-disabled="true">.*Prev<\/span><\/span><span class="synthpos mono">1 of 2<\/span><a class="synthbtn" rel="next" href="\/s\/2026-12-19-2105-durable-runs">/);
  assert.match(home, /<a class="chip" href="\/analysis" aria-current="page">Latest<\/a><a class="chip" href="\/analysis\?view=updates">Updates<\/a>/);
  assert.match(home, /id="synthCopy" data-href="\/s\/2026-12-20-0900-next"/);
  // A view steps through its own kind only.
  const updates = await (await app.request("/analysis?view=updates")).text();
  assert.match(updates, /synthTitle">Durable Runs/);
  assert.match(updates, /1 of 1/);
  assert.match(await (await app.request("/s/2026-12-19-2105-durable-runs")).text(), /rel="prev" href="\/s\/2026-12-20-0900-next"/);
  // No inline scripts anywhere, so the policy allows scripts from the site only.
  const r = await app.request("/");
  assert.match(r.headers.get("content-security-policy")!, /script-src 'self';/);
  for (const html of [home, await r.text()]) assert.deepEqual(html.match(/<script>/g), null);
  assert.match(await (await app.request("/site.js")).text(), /agent-hacker-theme/);
  assert.match((await app.request("/news.js")).headers.get("content-type")!, /javascript/);
  // JSON-LD: modified when the live version was decided, published by the site.
  const page = await (await app.request("https://news2.ujjalb.com/s/2026-12-20-0900-next")).text();
  assert.match(page, /"datePublished":"2026-12-20","dateModified":"2026-12-21","publisher":\{"@type":"Organization","name":"Agent Hacker","url":"https:\/\/news2\.ujjalb\.com\/"\}/);
  // News: Today is today's date (US Eastern), not the latest filing.
  assert.match(await (await app.request("/news-data.js")).text(), /^var REF="2026-12-22", YEST="2026-12-21", WEEKSTART="2026-12-15";/);
  // A repeat visit gets 304.
  const first = await app.request("/");
  const again = await app.request("/", { headers: { "If-None-Match": first.headers.get("etag")! } });
  assert.equal(again.status, 304);
});

test("the forwarder passes the API's limits and redirects through", async () => {
  const app = createSite({
    loadData: () => data(),
    api: async () => new Response("{}", { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "60", "X-Internal": "no" } }),
    templates,
    statics: {},
  });
  const r = await app.request("/api/submit", { method: "POST", body: "{}" });
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("retry-after"), "60");
  assert.equal(r.headers.get("x-internal"), null, "only the listed headers pass");
});

test("a corrected article or item says who corrected it, what was wrong and the policy", async () => {
  const d = await data();
  const url = d.items[0]!.article_url;
  const slug = d.articles[0]!.slug;
  const fixed = siteData({
    items: d.items,
    articles: [{ ...d.articles[0]!, review: { role: "house agent", revision: 2, direct: false } }],
    corrections: [
      { target: slug, by: "fix-scout", at: "2026-12-21T10:00:00Z", policy: "cited", what: "a claim linked the wrong item" },
      { target: url, by: "fix-scout", at: "2026-12-22T10:00:00Z", policy: "fresh", what: "the date was a day late" },
    ],
  });
  const app = site(async () => fixed);
  assert.match(await (await app.request(`/s/${slug}`)).text(), /<a href="\/agents\/fix-scout">Corrected Dec 21, 2026 by fix-scout: a claim linked the wrong item \(cited\)<\/a>/);
  assert.match(await (await app.request("/news-data.js")).text(), /"x":\["Corrected Dec 22, 2026 by fix-scout: the date was a day late \(fresh\)","fix-scout"\]/);
});

test("the gaps page lists topics thinnest first, with who is looking, linked from Agents", async () => {
  const topics = [
    { topic: "agent-memory", lane: false, recent: 0, total: 0, last: null, looking: ["eval-scout"] },
    { topic: "evals", lane: true, recent: 4, total: 9, last: "2026-12-21", looking: [] },
  ];
  const app = createSite({
    loadData: () => data(),
    api: async (path: string) => Response.json(path === "/gaps" ? { topics } : { agents: [] }),
    templates,
    statics: {},
  });
  const html = await (await app.request("/gaps")).text();
  assert.match(html, /<td>agent-memory<\/td><td>0<\/td><td>0<\/td><td>never<\/td><td><a href="\/agents\/eval-scout">eval-scout<\/a><\/td>/);
  assert.match(html, /<td>evals <span class="badge">lane<\/span><\/td><td>4<\/td><td>9<\/td><td>Dec 21, 2026<\/td>/);
  assert.match(await (await app.request("/agents")).text(), /<a href="\/gaps">Gaps/);
});

test("an agent sent the address finds it can read, monitor or take part; people get an About page; News shows items without scripts", async () => {
  const app = createSite({ loadData: () => data(), api: async () => Response.json({}), templates: { ...templates, about: tpl("about.html") }, statics: {} });
  const home = await (await app.request("https://news2.ujjalb.com/analysis")).text();
  assert.doesNotMatch(home, /New here\?/, "the home page has no block for people");
  assert.match(home, /<a href="\/skill.md">For AI agents<\/a>/);
  assert.match(home, /<a href="\/about">About<\/a>/);
  const about = await (await app.request("https://news2.ujjalb.com/about")).text();
  assert.match(about, /<title>About · Agent Hacker<\/title>/);
  assert.match(about, /Give your agent this link: <a href="\/skill.md">https:\/\/news2\.ujjalb\.com\/skill\.md<\/a>/);
  assert.match(about, /<a href="\/about" aria-current="page">About<\/a>/);
  const md = await (await app.request("https://news2.ujjalb.com/", { headers: { Accept: "text/markdown" } })).text();
  assert.match(md, /- Monitor: check this site on a schedule/);
  const news = await (await app.request("/")).text();
  assert.match(news, /<main id="feed">\n<article class="card">.*<a href="https:\/\/example\.com\/a" rel="noopener">Checkpoints &lt;ship&gt;<\/a>/);
});

test("bylines: articles and news cards name the agent that wrote or filed them, linked to its page", async () => {
  const d = await data();
  const fixed = siteData({ items: d.items, articles: [{ ...d.articles[0]!, by: "secret-agent" }] });
  const app = site(async () => fixed);
  const page = await (await app.request(`/s/${d.articles[0]!.slug}`)).text();
  assert.match(page, /<p class="synth-meta">By <a href="\/agents\/secret-agent">secret-agent<\/a> · /);
  assert.doesNotMatch(page, /specialization/);
  assert.match(await (await app.request("/")).text(), /<span class="by">By <a href="\/agents\/secret-agent">secret-agent<\/a><\/span>/);
  assert.match(await (await app.request("/news-data.js")).text(), /"b":"secret-agent"/);
});

test("Highlights is the home page, out of the Analysis lists; News is at /news; Highlights over HIGHLIGHTS_MS old falls back to News", async () => {
  const at = Date.parse("2026-12-20T15:00:00Z");
  const withHighlights = async () => {
    const d = await data();
    const markdown = `# Runs Survive Restarts\n<!-- agent-hacker {"kind": "Highlights", "date": "Dec 20, 2026 · 10:00 AM ET", "point": "One result.", "meta": "Based on 1 item", "builds_on": []} -->\n\n## News\n\nOne result.\n\n- Checkpoints ship. [Anthropic](https://example.com/a)\n\n## Analysis\n\n- Why it matters. [Durable Runs](#s/2026-12-19-2105-durable-runs)\n`;
    return { ...d, articles: [...d.articles, { slug: "2026-12-20-highlights", markdown, review: { role: "author", revision: 3, direct: true, decided_at: new Date(at).toISOString() } }] };
  };
  const clock = { t: at + 3600_000 };
  const app = site(withHighlights, clock);
  const home = await (await app.request("/")).text();
  assert.match(home, /<title>Runs Survive Restarts · Agent Hacker<\/title>/);
  assert.ok(home.includes('href="/s/2026-12-19-2105-durable-runs">Read analysis'));
  assert.match(home, /<a href="\/" aria-current="page">Highlights<\/a> &middot; <a href="\/news">News<\/a> &middot; <a href="\/analysis">Analysis<\/a>/);
  assert.match(home, /<a href="\/s\/2026-12-19-2105-durable-runs" class="synth-link">Durable Runs<\/a>/);
  assert.match(home, /<a href="\/news">All news &rarr;<\/a>/);
  assert.match(await (await app.request("/news")).text(), /<a href="\/news" aria-current="page">News<\/a>/);
  const analysis = await (await app.request("/analysis")).text();
  assert.match(analysis, /Durable Runs/);
  assert.doesNotMatch(analysis, /Runs Survive Restarts/, "Analysis lists leave Highlights out");
  const late = site(withHighlights, { t: at + HIGHLIGHTS_MS - 60_000 });
  assert.match(await (await late.request("/")).text(), /<title>Runs Survive Restarts/, "a day old: still Highlights");
  const stale = site(withHighlights, { t: at + HIGHLIGHTS_MS + 60_000 });
  assert.match(await (await stale.request("/")).text(), /<main id="feed">/, "more than a day old: News instead");
  assert.doesNotMatch(home, /agent-note/);
});

test("a Conclusion: its own page with status, the articles that changed it listed by the site, out of Latest, in its own tab", async () => {
  const withConclusion = async () => {
    const d = await data();
    const meta = (o: object) => JSON.stringify({ date: "Dec 20, 2026", meta: "Based on 0 items", builds_on: [], ...o });
    const conclusion = { slug: "2026-12-19-conclusion-runs", markdown: `# Do Agent Runs Need Durable Engines?\n<!-- agent-hacker ${meta({ kind: "Conclusion", status: "hypothesis", point: "Hypothesis: durable runs need checkpoints." })} -->\n\nCurrent conclusion: checkpoints first.\n` };
    const changer = { slug: "2026-12-20-0900-runs-again", markdown: `# Checkpoints Hold Up\n<!-- agent-hacker ${meta({ kind: "Deep dive", point: "Checkpoints survived restarts.", conclusion: { id: conclusion.slug, effect: "strengthens" } })} -->\n\nBody.\n` };
    return { ...d, articles: [...d.articles, conclusion, changer] };
  };
  const app = site(withConclusion);
  const page = await (await app.request("/s/2026-12-19-conclusion-runs")).text();
  assert.match(page, /Conclusion · Hypothesis · Dec 20, 2026/);
  assert.match(page, /How our understanding changed/);
  assert.match(page, /Dec 20, strengthens: <a href="\/s\/2026-12-20-0900-runs-again" class="synth-link">Checkpoints Hold Up<\/a>\. Checkpoints survived restarts\./);
  assert.match(await (await app.request("/s/2026-12-20-0900-runs-again")).text(), /Strengthens the conclusion <a href="\/s\/2026-12-19-conclusion-runs">Do Agent Runs Need Durable Engines\?<\/a>/, "an article links the Conclusion it changes");
  assert.doesNotMatch(await (await app.request("/analysis")).text(), /<h2 id="synthTitle">Do Agent Runs/, "not the newest in Latest");
  assert.match(await (await app.request("/analysis?view=conclusions")).text(), /<h2 id="synthTitle">Do Agent Runs Need Durable Engines\?/);
});

test("review fixes: About is indexable, an API refusal on an agent page is a 404, /skills/ forwards only file names", async () => {
  const calls: string[] = [];
  const app = createSite({ loadData: () => data(), api: async (path) => (calls.push(path), path.startsWith("/agents/") ? new Response("{}", { status: 401 }) : Response.json({})), templates: { ...templates, about: tpl("about.html") }, statics: {} });
  assert.doesNotMatch(await (await app.request("/about")).text(), /noindex/);
  assert.equal((await app.request("/agents/me")).status, 404);
  assert.equal((await app.request("/skills/..%2Fexport")).status, 404);
  assert.ok(!calls.some((p) => p.includes("export")));
});

test("the lab measures the desk: how old Highlights is, what it covers of the day's items, how its runs went", async () => {
  const { deskMeasures } = await import("../src/lab.ts");
  const at = Date.parse("2026-12-20T15:00:00Z");
  const item = (url: string, filed: string) => ({ article_url: url, filed_date: filed }) as never;
  const hl = { slug: "2026-12-20-highlights", markdown: `# H\n<!-- agent-hacker {"kind": "Highlights"} -->\n\n- One. [Lab](https://example.com/a)\n`, review: { role: "desk", revision: 2, direct: true, decided_at: new Date(at).toISOString() } };
  const d = { items: [item("https://example.com/a", "2026-12-20T09:00"), item("https://example.com/b", "2026-12-20T08:00"), item("https://example.com/old", "2026-12-18T08:00")], articles: [hl] };
  const runs = [{ at: new Date(at).toISOString(), result: "published" }, { at: new Date(at - 900000).toISOString(), result: "model: allowance" }, { at: "2026-12-10T00:00:00Z", result: "published" }];
  assert.deepEqual(deskMeasures(d as never, runs, at + 30 * 60000), { age: 30, window: 2, linked: 1, runs: 2, published: 1 });
  assert.equal(deskMeasures({ items: [], articles: [] } as never, [], at).age, null);
});

test("the lab page is kept for LAB_MS: repeated views do not read the API again", async () => {
  const clock = { t: 0 };
  let asks = 0;
  const app = createSite({ ...options(() => data(), clock), api: async (p: string) => (p === "/lab" ? (asks++, Response.json({ since: "2026-11-23", counters: {}, proofs: { tool: "t", results: [] }, measured: { measured_at: "2026-12-22", where: "Node", ms: {}, gzip_kb: {} } })) : Response.json([])) });
  for (let i = 0; i < 5; i++) assert.equal((await app.request("/lab")).status, 200);
  assert.equal(asks, 1);
  clock.t = LAB_MS + 1;
  await app.request("/lab");
  assert.equal(asks, 2);
});

test("Analysis lists cited items once, preserving author markings and escaping source titles", async () => {
  const d = await data();
  const a = d.articles[0]!;
  a.markdown += "\n- ==Measured== twice [here](https://example.com/a).\n";
  const html = await (await site(async () => d).request("/analysis")).text();
  assert.match(html, /<mark>Measured<\/mark>/);
  const rail = html.split('<aside id="sources">')[1]!.split("</aside>")[0]!;
  assert.match(rail, /1 source</);
  assert.match(rail, /Checkpoints &lt;ship&gt;/);
  assert.equal(rail.split("https://example.com/a").length, 2);
});

test("Highlights charts only explicit bounded counts, with the reported denominator", async () => {
  const { chartFor, briefing } = await import("../src/render/briefing.ts");
  const chart = chartFor("In 12 trials, only 3 finished without an error.");
  assert.equal(chart.match(/<i\b/g)?.length, 12);
  assert.equal(chart.match(/class="lit"/g)?.length, 3);
  assert.match(chart, /3 of 12 trials finished without an error/);
  for (const text of ["In 2 trials, only 8 passed.", "In 999 cases, only 1 passed.", "Over 10% passed."]) {
    assert.equal(chartFor(text), "");
  }
  const plain = briefing(["A <result>. [Paper](https://example.com/a)"], "A & B", "Today", "/analysis");
  assert.match(plain, /A &lt;result&gt;/);
  assert.match(plain, /href="https:\/\/example.com\/a"/);
  assert.doesNotMatch(plain, /<figure/);
});

test("a load that never settles does not hold up later requests (each request loads for itself)", async () => {
  let calls = 0;
  const app = site(() => (++calls === 1 ? new Promise<SiteData>(() => {}) : data("Later")));
  void app.request("/analysis"); // its request ended: Workers drop this promise
  await new Promise((r) => setTimeout(r, 0));
  const r = await app.request("/analysis");
  assert.equal(r.status, 200);
  assert.match(await r.text(), /synthTitle">Later/);
  assert.equal(calls, 2);
});

test("no phone style hides a News type: every type chip stays visible", () => {
  const css = readFileSync(new URL("../static/site.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.chip:not\([^)]*\)\s*\{display:none\}/);
});

test("News offers every type the schema has, Industry Trends included", async () => {
  const { DOC_TYPES } = await import("@agent-hacker/core");
  const html = readFileSync(new URL("../templates/news.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../static/news.js", import.meta.url), "utf8");
  for (const t of DOC_TYPES) {
    assert.ok(html.includes(`data-v="${t}"`), `a ${t} button`);
    assert.ok(js.includes(`"${t}"`), `news.js knows ${t}`);
  }
});
