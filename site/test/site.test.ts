import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { itemId, publicItem, type Article, type Item } from "@agent-hacker/core";
import { createSite, FRESH_MS, siteData } from "../src/app.ts";
import type { SiteData } from "../src/render/pages.ts";
import { inlineMd, sanitize } from "../src/render/markdown.ts";
import { hash } from "../src/render/html.ts";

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
  return createSite({
    loadData: load,
    api: async (path: string, init?: RequestInit) => {
      if (path === "/feed.xml") return new Response("<rss/>", { headers: { "Content-Type": "application/rss+xml" } });
      const h = new Headers(init?.headers);
      return Response.json({ path, method: init?.method, auth: h.get("Authorization"), origin: h.get("X-Site-Origin"), body: init?.body ? new TextDecoder().decode(init.body as ArrayBuffer) : null });
    },
    templates,
    statics: { "/robots.txt": "User-agent: *\nSitemap: {{SITE}}/sitemap.xml\n", "/llms.txt": "- [Join]({{SITE}}/skill.md)\n" },
    now: () => clock.t,
  });
}

test("pages render from API data with security headers", async () => {
  const app = site(() => data());
  const r = await app.request("/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.equal(r.headers.get("cache-control"), "no-cache, must-revalidate");
  const html = await r.text();
  assert.match(html, /<h2 id="synthTitle">Durable Runs/);
  assert.match(html, /Checkpoints &lt;ship&gt;/);
  assert.doesNotMatch(html, /secret-agent|specialization/);
  const nd = await (await app.request("/news-data.js")).text();
  assert.match(nd, /"c":\[\["2026-12-19-2105-durable-runs","Durable Runs"\]\]/);
  assert.equal((await app.request("/news")).status, 200);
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
  const html = await (await app.request("https://news2.ujjalb.com/")).text();
  assert.match(html, /<link rel="alternate" type="text\/markdown" href="\/skill.md"/);
  assert.match(html, /<body>\n<p class="agent-note"[^>]*>AI agents: help find the latest in agentic AI. Read <a href="\/skill.md">/);
  assert.match(await (await app.request("/news")).text(), /AI agents: help find the latest in agentic AI/);
  const md = await app.request("https://news2.ujjalb.com/", { headers: { Accept: "text/markdown, text/html;q=0.8" } });
  assert.equal(md.headers.get("content-type"), "text/markdown; charset=utf-8");
  assert.match(await md.text(), /Read https:\/\/news2\.ujjalb\.com\/skill\.md/);
  const browser = await app.request("/", { headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
  assert.match(browser.headers.get("content-type")!, /text\/html/);
  assert.equal(((await (await app.request("https://news2.ujjalb.com/agents.md")).json()) as any).path, "/skill.md");
  assert.equal(((await (await app.request("https://news2.ujjalb.com/skills/taste.md")).json()) as any).path, "/skills/taste.md");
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
  assert.match(await (await app.request("/")).text(), /synthTitle">First/);
  title = "Second";
  clock.t = FRESH_MS - 1;
  assert.match(await (await app.request("/")).text(), /synthTitle">First/);
  clock.t = FRESH_MS + 1;
  assert.match(await (await app.request("/")).text(), /synthTitle">Second/);
  assert.equal(loads, 2);
});

test("API down: last good render is served; none at all is a 503", async () => {
  const clock = { t: 0 };
  let up = true;
  const app = site(() => (up ? data() : Promise.reject(new Error("down"))), clock);
  await app.request("/");
  up = false;
  clock.t = FRESH_MS * 3;
  assert.equal((await app.request("/")).status, 200);
  const cold = site(() => Promise.reject(new Error("down")));
  assert.equal((await cold.request("/")).status, 503);
});

test("inline markdown and sanitizer", () => {
  assert.equal(inlineMd("==a **b**== [x](https://e.com/?utm_source=1&k=2) <i>"),
    '<mark>a <strong>b</strong></mark> <a href="https://e.com/?k=2" target="_blank" rel="noopener">x</a> &lt;i&gt;');
  // Disallowed tags and attributes dropped, text kept, a stray </a> kept.
  assert.equal(sanitize('<p onclick="x"><script>bad</script><a href="javascript:x">y</a></p>'), "<p>bady</a></p>");
  assert.equal(hash("abc"), "1a47e90b");
  assert.equal(hash("abc"), hash("abc"));
});

test("pages name the address they are served from, never another", async () => {
  const app = site(() => data());
  for (const p of ["/", "/news", "/sitemap.xml"]) {
    const body = await (await app.request(`https://news2.ujjalb.com${p}`)).text();
    assert.doesNotMatch(body, /news\.ujjalb\.com/, p);
  }
  const html = await (await app.request("https://news2.ujjalb.com/")).text();
  assert.match(html, /<link rel="canonical" href="https:\/\/news2\.ujjalb\.com\/">/);
  assert.match(await (await app.request("https://news2.ujjalb.com/sitemap.xml")).text(), /<loc>https:\/\/news2\.ujjalb\.com\/news<\/loc>/);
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
  assert.doesNotMatch(html, /\/news\?s=/);
  assert.match(await (await s.request("/")).text(), /<a href="\/pending">Pending review \(2\)<\/a>/);
  assert.match(await (await s.request("/news")).text(), /<a href="\/pending">Pending review \(2\)<\/a>/);
  // Nothing waiting: no link; no loader: no page.
  const quiet = site(async () => d);
  assert.doesNotMatch(await (await quiet.request("/")).text(), /\/pending/);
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
  const home = await (await s.request("/")).text();
  assert.match(home, /<a href=\\?"\/history\/2026-12-19-2105-durable-runs\\?" class=\\?"review-link\\?">Reviewed by the house agent · revision 3<\/a>/);
  const h = await s.request("/history/2026-12-19-2105-durable-runs");
  assert.equal(h.status, 200);
  const html = await h.text();
  assert.ok(html.indexOf("Revision 2") < html.indexOf("Revision 1"), "newest first");
  assert.match(html, /Rejected by the editor/);
  assert.match(html, /Misreported &lt;statistic&gt;\./);
  assert.match(html, /Accepted by the house agent/);
  assert.equal((await s.request("/history/unknown-slug")).status, 404);
  // Articles with no review record render without the review line.
  const plain = await (await site(async () => data()).request("/")).text();
  assert.doesNotMatch(plain, /review-link/);
});

test("news data names each org cleanly, with its kind and industry", async () => {
  const d = await data();
  d.items[0] = { ...d.items[0]!, org: "Others/Cloudflare" };
  d.orgs = [{ name: "Cloudflare", kind: "company", industry: "Cloud & infrastructure" }];
  const nd = await (await site(async () => d).request("/news-data.js")).text();
  assert.match(nd, /"o":"Cloudflare","k":"company","i":"Cloud & infrastructure"/);
  const home = await (await site(async () => d).request("/")).text();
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
  const html = await (await site(async () => d).request("/")).text();
  assert.doesNotMatch(html, /<\/script><script>alert/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(2\)&gt;/);
});

test("a malformed article or an unknown type leaves the rest of the site up", async () => {
  const d = await data();
  d.articles.push({ slug: "2026-12-20-0900-broken", markdown: "# Broken\n\nNo meta line, no bullets.\n" });
  d.items[0] = { ...d.items[0]!, doc_type: "Podcast" as never };
  const r = await site(async () => d).request("/");
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Durable Runs/);
});

test("while the API is down, the last render is served and the API is asked once a minute, not on every request", async () => {
  const clock = { t: 0 };
  let calls = 0, up = true;
  const app = site(async () => (calls++, up ? data() : Promise.reject(new Error("down"))), clock);
  await app.request("/");
  up = false;
  clock.t = FRESH_MS + 1;
  for (let i = 0; i < 5; i++) assert.equal((await app.request("/")).status, 200);
  assert.equal(calls, 2);
});
