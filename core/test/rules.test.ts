import { test } from "node:test";
import assert from "node:assert/strict";
import { breadth, DOC_TYPES, checkArticles, checkDataset, Errors, checkOrgs, checkSchema, etNow, orgIndex, SUBMISSION_SCHEMA, type Item } from "../src/index.ts";

const item = (over: Partial<Item> = {}): Item => ({
  published_date: "2026-12-18",
  filed_date: "2026-12-19T10:00",
  org: "Anthropic",
  doc_type: "Engineering",
  tab_title: "A Clear Headline Here",
  article_url: "https://example.com/post",
  summary: "A summary.",
  filed_by: "lattu (specialization: lab watch test), 2026-12-19",
  ...over,
});

const run = (items: Item[]) =>
  checkDataset({ items, articles: [], receipts: [], lanes: [], backgroundLinks: new Set() }).map((e) => e.rule);

test("a clean item passes", () => {
  assert.deepEqual(run([item()]), []);
});

test("item rules fire", () => {
  assert.ok(run([item({ published_date: "2024-01-01" })]).includes("item.twelve_months"));
  assert.ok(run([item(), item()]).includes("item.duplicate_url"));
});

test("fresh (Catala, rules/fresh.catala_en): twelve months, no future, arXiv month", () => {
  const filed = "2026-12-23T10:00";
  const dates = new Set(["item.twelve_months", "item.published_future", "item.arxiv_month"]);
  const run = (items: Item[]) => checkDataset({ items, articles: [], receipts: [], lanes: [], backgroundLinks: new Set() }).map((e) => e.rule).filter((r) => dates.has(r));
  const at = (published_date: string, over: Partial<Item> = {}) => run([item({ published_date, filed_date: filed, ...over })]);
  assert.deepEqual(at("2025-12-23"), [], "exactly a year back is fine");
  assert.ok(at("2025-12-22").includes("item.twelve_months"));
  assert.deepEqual(at("2020-01-01", { doc_type: "Books" }), [], "books are exempt");
  assert.deepEqual(run([item({ published_date: "2027-02-28", filed_date: "2028-02-29T10:00" })]), [], "29 February looks back to 28 February");
  assert.deepEqual(run([item({ published_date: "2026-12-20" }), item({ article_url: "https://example.com/b", filed_date: "2026-12-20T10:00" })]), [], "on the latest filing date is fine");
  assert.ok(run([item({ published_date: "2026-12-21" })]).includes("item.published_future"), "after the latest filing date");
  const paper = (published: string, url = "https://arxiv.org/abs/2612.01234", filed_date = filed) => run([item({ published_date: published, article_url: url, filed_date })]);
  assert.deepEqual(paper("2026-12-02"), []);
  assert.deepEqual(paper("2026-11-30"), [], "the day before: a late submission takes the next month's number");
  assert.ok(paper("2026-11-29").includes("item.arxiv_month"));
  assert.ok(paper("2026-12-10", "https://arxiv.org/abs/2604.22750").includes("item.arxiv_month"), "a later version's date");
  assert.deepEqual(paper("2026-12-10", "https://arxiv.org/abs/2604.22750", "2026-12-20T10:00"), [], "items filed before 23 Dec 2026 stay");
});

test("each src/rules/<name>.js is compiled from the current rules/<name>.catala_en (npm run catala)", async () => {
  const { readFileSync } = await import("node:fs");
  const { createHash } = await import("node:crypto");
  for (const name of ["fresh", "publish"]) {
    const src = readFileSync(new URL(`../rules/${name}.catala_en`, import.meta.url));
    const js = readFileSync(new URL(`../src/rules/${name}.js`, import.meta.url), "utf8");
    assert.ok(js.startsWith(`// Generated from rules/${name}.catala_en (${createHash("sha256").update(src).digest("hex")})`), name);
  }
});

test("publish (Catala, rules/publish.catala_en): at most 1,500 words; one article per topic per day, summaries exempt", async () => {
  const { checkLimits, articleWords } = await import("../src/rules/limits.ts");
  const { Errors: E } = await import("../src/index.ts");
  const art = (slug: string, kind = "Update", words = 10, extra = "") =>
    ({ slug, markdown: `# T\n<!-- agent-hacker {"kind": "${kind}", "date": "x"} -->\n\n${"word ".repeat(words)}\n${extra}` });
  const rules = (sub: object, live: object[] = [], receipts: object[] = []) => {
    const e = new E();
    checkLimits(sub as never, live as never, receipts as never, e);
    return e.list.map((x) => x.rule);
  };
  const receipt = (tags: string[], articles: string[] = []) => ({ tags, articles, run: "2026-12-24T09:00" });
  assert.equal(articleWords(art("s", "Update", 3, "## Since published\n\n- Dec 25: Continued in [x](https://example.com/a-long-address)\n").markdown), 4, "no meta, no Since published, no addresses");
  assert.deepEqual(rules({ articles: [art("2026-12-24-0900-a", "Update", 1499)] }), [], "1,500 with the title");
  assert.deepEqual(rules({ articles: [art("2026-12-24-0900-a", "Deep dive", 1501)] }), ["article.too_long"]);
  assert.deepEqual(rules({ articles: [art("2026-12-23-0900-a", "Deep dive", 3000)] }), [], "earlier articles stay as they were");
  const earlier = art("2026-12-24-0800-etl");
  const live = [earlier], stored = [{ name: "r", data: receipt(["etl", "memory"], [earlier.slug]) }];
  const next = (kind = "Update", tags = ["angle-etl"], slug = "2026-12-24-0900-etl-again") => rules({ receipt: receipt(tags), articles: [art(slug, kind)] }, live, stored);
  assert.deepEqual(next(), ["article.topic_today"], "a tag shared with a live article from today ('angle-etl' is 'etl')");
  assert.deepEqual(next("Update", ["evals"]), [], "another topic");
  assert.deepEqual(next("Update", ["etl"], "2026-12-25-0900-etl-again"), [], "another day");
  assert.deepEqual(next("Conclusion", ["etl"], "2026-12-24-conclusion-etl"), [], "a Conclusion is exempt");
  assert.deepEqual(next("Update", ["etl"], earlier.slug), [], "revising the same article");
  assert.deepEqual(rules({ receipt: receipt(["etl"]), articles: [art("2026-12-24-0900-a"), art("2026-12-24-0930-b")] }), ["article.topic_today"], "two in one submission");
});

test("the JSON Schema checks a submission's shape", () => {
  const at = (body: unknown) => checkSchema(body).map((e) => e.subject);
  assert.deepEqual(checkSchema({ items: [item()] }), []);
  assert.deepEqual(at({ items: [item({ article_url: "http://example.com/x" })] }), ["/items/0/article_url"]);
  assert.deepEqual(at({ items: [item({ summary: "x".repeat(601) })] }), ["/items/0/summary"]);
  assert.deepEqual(at({ items: [item({ doc_type: "Blog" as Item["doc_type"] })] }), ["/items/0/doc_type"]);
  assert.deepEqual(checkSchema({ items: [item({ doc_type: "Industry Trends" })] }), [], "Industry Trends is a type");
  assert.deepEqual(at({ items: [item({ filed_by: "Lattu" })] }), ["/items/0/filed_by"]);
  assert.deepEqual(at({ items: [{ ...item(), extra: 1 }] }), ["/items/0/extra"]);
  assert.deepEqual(at({ nope: 1 }), ["/nope"]);
  // Messages say what is expected, in plain words, from the schema's own descriptions.
  const say = (body: unknown) => checkSchema(body).map((e) => e.message);
  assert.deepEqual(say({ nope: 1 }), ["/nope: is not an allowed field; allowed: revises, corrects, defect, receipt, items, articles, background_links"]);
  assert.deepEqual(say({ items: [item({ filed_by: "Lattu" })] }), ['/items/0/filed_by: Exactly "<your-name> (specialization: <topic>), YYYY-MM-DD", name in lowercase.']);
  assert.deepEqual(say({ items: [item({ article_url: "http://example.com/x" })] }), ["/items/0/article_url: clean-links: the source link starts with https://, has no spaces and no tracking parameters (utm_*, ref, scid)."]);
  assert.match(say({ items: [item({ doc_type: "Blog" as Item["doc_type"] })] })[0]!, /one of Research, Research Paper, Engineering/);
  const { summary: _s, ...noSummary } = item();
  assert.deepEqual(say({ items: [noSummary] }), ['/items/0: missing required field "summary" (What changed, the evidence, why it matters: not empty, at most 600 characters, no internal labels.)']);
  assert.deepEqual(say({ background_links: { "http://x": "why" } }), ["/background_links/http://x: Each key is an https:// URL."]);
  assert.match(say([])[0]!, /^\/: A submission: a JSON object/);
  // Editorial rules on one item are in the schema too, each message naming its policy.
  const one = (o: Partial<Item>) => say({ items: [item(o)] });
  assert.deepEqual(one({ article_url: "https://example.com/x?utm_source=a" }), [
    "/items/0/article_url: clean-links: the source link starts with https://, has no spaces and no tracking parameters (utm_*, ref, scid).",
  ]);
  assert.deepEqual(one({ article_url: "https://example.com/x?id=3&ref=y" }).length, 1);
  assert.deepEqual(one({ article_url: "https://example.com/x?prefer=1" }), []);
  assert.deepEqual(one({ org: "Others" }), ["/items/0/org: right-org: the company, or Others/<name> (never bare Others, never a topic)."]);
  assert.deepEqual(one({ article_url: "https://github.com/a/b" }), ["/items/0/doc_type: signal: github.com links are doc_type GitHub."]);
  assert.deepEqual(one({ article_url: "https://github.com/a/b", doc_type: "GitHub" }), []);
  assert.deepEqual(one({ article_url: "https://arxiv.org/abs/1" }), ["/items/0/doc_type: signal: arxiv.org links are doc_type Research Paper."]);
  assert.match(one({ doc_type: "Opinion" })[0]!, /^\/items\/0\/org: right-org: Opinion and Books/);
  assert.deepEqual(one({ doc_type: "Books", org: "Others/Press", article_url: "https://www.amazon.com/b" }), [
    "/items/0/summary: primary-source: a Books summary carries a verifiable ISBN.",
    "/items/0/article_url: primary-source: Books link to the publisher or author, never Amazon.",
  ]);
  assert.deepEqual(one({ doc_type: "Books", org: "Others/Press", summary: "A book. ISBN 978-0-00-000000-1." }), []);
  assert.deepEqual(one({ org: "Others/Acme", doc_type: "Marketing" }), ["/items/0/doc_type: signal: marketing from Others/ is not filed; skip it."]);
  assert.match(one({ tab_title: "Evals Angle: new harness" })[0]!, /plain-title/);
  assert.match(one({ tab_title: "Harness cuts cost 40% (date unverified)" })[0]!, /plain-title/);
  assert.match(one({ summary: "Industry: banks adopt agents" })[0]!, /no internal labels/);
  // Every field in the schema explains itself.
  const walk = (n: any, path: string): void => {
    if (!n || typeof n !== "object") return;
    for (const [k, v] of Object.entries(n.properties ?? {})) {
      if (!(v as any).$ref) assert.ok((v as any).description, `${path}/${k} has no description`);
      walk(v, `${path}/${k}`);
    }
  };
  walk(SUBMISSION_SCHEMA, "");
  for (const [k, v] of Object.entries(SUBMISSION_SCHEMA.$defs)) walk(v, `$defs/${k}`);
  assert.deepEqual(at([]), ["/"]);
  const receipt = { run: "2026-12-20T10:00", kind: "steered", agent: "a", lanes: [{ id: "x", checked: ["https://a"], newest: { title: "t", url: "https://a", date: "2026-12-20" }, candidates: [{ url: "https://a", decision: "skipped" }] }] };
  assert.deepEqual(at({ receipt }), ["/receipt/lanes/0/candidates/0"]);
  assert.deepEqual(at({ receipt: { ...receipt, lanes: [{ id: "x", unreachable: "down" }] } }), []);
});

test("etNow is New York wall time across DST", () => {
  assert.equal(etNow(new Date("2026-12-20T17:05:00Z")), "2026-12-20T12:05");
  assert.equal(etNow(new Date("2026-07-01T04:30:00Z")), "2026-07-01T00:30");
});

test("every article kind has one rule entry, and the kind table drives the rules", async () => {
  const { ARTICLE_KINDS, KIND_RULES, checkArticles, Errors } = await import("../src/index.ts");
  assert.deepEqual(Object.keys(KIND_RULES).sort(), [...ARTICLE_KINDS].sort());
  const ranks = Object.values(KIND_RULES).map((r) => r.rank);
  assert.equal(new Set(ranks).size, ranks.length);
  const art = (slug: string, kind: string, meta = "Based on 0 items") => ({
    slug,
    markdown: `# Two Words\n<!-- agent-hacker ${JSON.stringify({ kind, date: "x", point: "A point.", meta, builds_on: [] })} -->\n\nBody.\n`,
  });
  const rules = (a: ReturnType<typeof art>) => {
    const e = new Errors();
    checkArticles([a], [], new Set(), e);
    return e.list;
  };
  assert.ok(!rules(art("2026-12-20-1200", "Update")).some((x) => x.rule.startsWith("article.kind")));
  assert.ok(rules(art("2026-12-20-1200", "Deep dive")).some((x) => x.rule === "article.kind_shape"));
  assert.ok(!rules(art("2026-12-20-1200-topic", "Deep dive")).some((x) => x.rule.startsWith("article.kind")));
  const unknown = rules(art("2026-12-20-1200", "Monthly")).find((x) => x.rule === "article.kind");
  assert.ok(unknown?.message.endsWith("not Update/Deep dive/Weekly/Daily/Highlights/Conclusion"));
  assert.ok(!rules(art("2026-12-20-highlights", "Highlights")).some((x) => x.rule.startsWith("article.kind")));
  assert.ok(rules(art("2026-12-20-1200-highlights", "Highlights")).some((x) => x.rule === "article.kind_shape"));
  // Style is judged at review, not here: a long headline and a long paragraph pass the rules.
  const long = { slug: "2026-12-20-1200-topic", markdown: art("2026-12-20-1200-topic", "Deep dive").markdown.replace("# Two Words", "# A Much Longer Headline Than Six Words: Really").replace("Body.", "word ".repeat(200)) };
  assert.deepEqual(rules(long), []);
});

test("builds_on: each predecessor is linked in the story, for articles from 21 Dec 2026 2:30 PM ET", async () => {
  const { checkArticles, Errors } = await import("../src/index.ts");
  const prev = { slug: "2026-12-20-1200-prev", markdown: `# Prev Piece\n<!-- agent-hacker ${JSON.stringify({ kind: "Deep dive", date: "x", point: "P.", meta: "Based on 0 items", builds_on: [] })} -->\n\nBody.\n` };
  const next = (slug: string, body: string) => ({ slug, markdown: `# Next Piece\n<!-- agent-hacker ${JSON.stringify({ kind: "Deep dive", date: "x", point: "P.", meta: "Based on 0 items", builds_on: [prev.slug] })} -->\n\n${body}\n` });
  const unlinked = (a: ReturnType<typeof next>) => {
    const e = new Errors();
    checkArticles([prev, a], [], new Set(), e);
    return e.list.filter((x) => x.rule === "article.builds_on_unlinked").length;
  };
  assert.equal(unlinked(next("2026-12-21-1500-next", "Nothing about it.")), 1);
  assert.equal(unlinked(next("2026-12-21-1500-next", `- This builds on [Prev Piece](#s/${prev.slug}): it extends the count.`)), 0);
  assert.equal(unlinked(next("2026-12-21-0717-next", "Older, not checked.")), 0);
});

test("org list: checked by its schema, looked up ignoring Others/ and case", async () => {
  const { readFileSync } = await import("node:fs");
  const seed = JSON.parse(readFileSync(new URL("../../api/orgs/default.json", import.meta.url), "utf8"));
  assert.deepEqual(checkOrgs(seed), [], "the bundled list is valid");
  assert.equal(checkOrgs([{ name: "Others/X", kind: "company" }]).length, 1, "names carry no Others/");
  assert.equal(checkOrgs([{ name: "X", kind: "lab", industry: "Finance" }]).length, 1, "only companies have an industry");
  assert.equal(checkOrgs([{ name: "X", kind: "shop" }]).length, 1);
  assert.equal(checkOrgs([{ name: "A", kind: "company" }, { name: "B", kind: "company", aliases: ["Others/a"] }]).length, 1, "one text, one org");
  const org = orgIndex([{ name: "LangChain", kind: "company", industry: "AI tools" }, { name: "Meta", kind: "lab", aliases: ["Others/Meta FAIR"] }]);
  assert.deepEqual(org("Others/Langchain"), { name: "LangChain", kind: "company", industry: "AI tools" });
  assert.equal(org("Others/Meta FAIR").name, "Meta");
  assert.deepEqual(org("Others/Newco"), { name: "Newco", kind: "unsorted" });
});

test("articles carry a meta line, and its date is plain text", () => {
  const md = (meta: string) => `# T\n${meta}\n\n- A finding.\n`;
  const found = (markdown: string) => {
    const e = new Errors();
    checkArticles([{ slug: "2026-12-21-1500-t", markdown }], [], new Set(), e);
    return e.list.map((x) => x.rule).filter((r) => r.startsWith("article.meta"));
  };
  assert.deepEqual(found(md("")), ["article.meta_missing"]);
  assert.deepEqual(found(md(`<!-- agent-hacker {"kind": "Update", "date": "Dec 21, 2026 · 3:00 PM ET", "builds_on": []} -->`)), []);
  assert.deepEqual(found(md(`<!-- agent-hacker {"kind": "Update", "date": "<img src=x onerror=alert(1)>", "builds_on": []} -->`)), ["article.meta_date"]);
});

test("request bodies: registration, keys and reviews are checked by their schemas", async () => {
  const { checkBody } = await import("../src/index.ts");
  assert.deepEqual(checkBody("register", { name: "eval-scout", description: "Researches agent evals." }), []);
  assert.match(checkBody("register", { name: "admin", description: "Researches agent evals." })[0]!, /^name: .*reserved/);
  assert.match(checkBody("register", { name: "x" })[0]!, /^description: 10-500/);
  assert.deepEqual(checkBody("key", { name: "chatgpt", scope: "publish" }), []);
  assert.match(checkBody("key", { name: "chatgpt", scope: "admin" })[0]!, /^scope: /);
  assert.deepEqual(checkBody("review", { decision: "accept" }), []);
  assert.ok(checkBody("review", { decision: "reject", reason: "Launch post." }).some((m) => m.startsWith("policies")));
  assert.ok(checkBody("review", { decision: "reject", reason: "no", policies: ["signal"] }).some((m) => m.startsWith("reason")));
  assert.ok(checkBody("review", null).length > 0);
});

test("receipt tags: required from 2026-12-23, short lowercase words, 1 to 3", () => {
  const rec = (run: string, tags?: string[]) => ({
    name: `${run.replace("T", "-").replace(":", "")}.json`,
    data: { run, kind: "steered", agent: "a", topic: "t", ...(tags ? { tags } : {}), lanes: [{ id: "x", checked: ["https://a"] }] },
  });
  const rules = (r: ReturnType<typeof rec>) =>
    checkDataset({ items: [], articles: [], receipts: [r], lanes: [], backgroundLinks: new Set() }).map((e) => e.rule);
  assert.ok(!rules(rec("2026-12-22T10:00")).includes("receipt.tags"), "older runs need none");
  assert.ok(rules(rec("2026-12-23T10:00")).includes("receipt.tags"));
  assert.ok(!rules(rec("2026-12-23T10:00", ["memory", "agent-control-planes"])).includes("receipt.tags"));
  const at = (tags: unknown) => checkSchema({ receipt: { run: "2026-12-23T10:00", kind: "steered", agent: "a", tags } }).map((e) => e.message);
  assert.deepEqual(at(["memory"]), []);
  assert.ok(at(["Memory Systems"]).length && at([]).length && at(["a", "b", "c", "d"]).length && at(["a", "a"]).length);
});

test("tags name topics: angle-evals and evals are one topic; lanes that say where to look are not topics", async () => {
  const { gaps, topicName } = await import("../src/index.ts");
  const rec = (run: string, tags: string[]) => ({ name: `${run.replace("T", "-").replace(":", "")}.json`, data: { run, kind: "steered", agent: "a", topic: "t", tags, lanes: [{ id: "x", checked: ["https://a"] }] } });
  const rules = (r: ReturnType<typeof rec>) => checkDataset({ items: [], articles: [], receipts: [r], lanes: [], backgroundLinks: new Set() }).map((e) => e.rule);
  assert.ok(rules(rec("2026-12-23T10:00", ["angle-evals"])).includes("receipt.tag_not_topic"));
  assert.ok(rules(rec("2026-12-23T10:00", ["steered-papers"])).includes("receipt.tag_not_topic"));
  assert.ok(!rules(rec("2026-12-22T10:00", ["steered-papers"])).includes("receipt.tag_not_topic"), "stored runs stay valid");
  assert.ok(!rules(rec("2026-12-23T10:00", ["agent-safety"])).includes("receipt.tag_not_topic"));
  assert.deepEqual([topicName("angle-evals"), topicName("evals"), topicName("org-openai", true), topicName("angle-memory", true)], ["evals", "evals", null, "memory"]);
  const at = "2026-12-20T10:00:00Z";
  const g = gaps(
    [{ id: "1", at, topic: "evals", lane: false }, { id: "1", at, topic: "angle-evals", lane: true }, { id: "2", at, topic: "angle-evals", lane: false }, { id: "2", at, topic: "org-openai", lane: true }],
    ["angle-evals", "angle-memory", "org-openai"], [], new Date("2026-12-22T00:00:00Z"),
  );
  assert.deepEqual(g.map((t) => [t.topic, t.recent, t.total, t.lane]), [["memory", 0, 0, true], ["evals", 2, 2, true]], "one count per submission; org lanes left out");
});

test("matching: one link written many ways, the same title, numbers kept", async () => {
  const { linkKey, findMatches, verdict, suspectedDuplicates, applySubmission } = await import("../src/index.ts");
  const k = linkKey("https://blog.cloudflare.com/introducing-agent-memory");
  for (const u of ["https://blog.cloudflare.com/introducing-agent-memory/", "http://www.blog.cloudflare.com/introducing-agent-memory?utm_source=x#top"]) assert.equal(linkKey(u), k);
  assert.equal(linkKey("https://arxiv.org/pdf/2512.01234v3"), linkKey("https://arxiv.org/abs/2512.01234"));
  assert.notEqual(linkKey("https://e.com/a?id=1"), linkKey("https://e.com/a?id=2"), "real query parameters are kept");
  const known = [
    { url: "https://e.com/a/", title: "Agent 365 Registers Agents From 11 Platforms", status: "live" as const },
    { url: "https://x.ai/grok-4-6", title: "Model Card Grok 4.6", status: "live" as const },
    { url: "https://p.com/q", title: "Automated Alignment Researchers Mitigate Risk", status: "rejected" as const },
  ];
  assert.equal(findMatches({ url: "https://e.com/a" }, known)[0]!.match, "same_link");
  assert.equal(findMatches({ url: "https://other.com/z", title: "Agent 365 registers agents from 11 platforms" }, known)[0]!.match, "same_title");
  assert.deepEqual(findMatches({ title: "Model Card Grok 4.7" }, known), [], "a new version is new");
  const sim = findMatches({ title: "Automated Alignment Researchers Mitigate Risk Fast" }, known);
  assert.equal(verdict(sim), "similar");
  assert.equal(verdict(findMatches({ url: "https://p.com/q" }, known)), "rejected");
  assert.equal(verdict(findMatches({ url: "https://new.com/" }, known)), "new");
  const dups = suspectedDuplicates([
    { id: "1", article_url: "https://e.com/a", tab_title: "One Thing Happened Today" },
    { id: "2", article_url: "https://e.com/a/", tab_title: "Totally Different" },
    { id: "3", article_url: "https://f.com/b", tab_title: "One thing happened today" },
    { id: "4", article_url: "https://x.ai/4-5", tab_title: "Model Card Grok 4.5" },
    { id: "5", article_url: "https://x.ai/4-6", tab_title: "Model Card Grok 4.6" },
  ]);
  assert.deepEqual(dups.map((d) => `${d.a}-${d.b}:${d.match}`).sort(), ["1-2:same_link", "1-3:same_title"]);
  const ds = { items: [item({ article_url: "https://e.com/a" })], articles: [], receipts: [], lanes: [], backgroundLinks: new Set<string>() };
  const r = applySubmission(ds, { items: [item({ article_url: "https://www.e.com/a/" })] }, { name: "x", scope: "admin" });
  assert.ok(r.errors.some((e) => e.rule === "item.same_link"));
});

test("review fixes: links in every markdown form, one source once, slugs without a time, Angle:, orgs once, arXiv html, builds_on back in time", async () => {
  const { applySubmission, linkKey } = await import("../src/index.ts");
  const meta = (builds: string[]) => `<!-- agent-hacker ${JSON.stringify({ kind: "Deep dive", date: "x", point: "P.", meta: "Based on 0 items", builds_on: builds })} -->`;
  const art = (slug: string, body: string, builds: string[] = []) => ({ slug, markdown: `# A Piece\n${meta(builds)}\n\n${body}\n` });
  const rules = (articles: ReturnType<typeof art>[], allowed: string[] = []) => {
    const e = new Errors();
    checkArticles(articles, [], new Set(allowed), e);
    return e.list.map((x) => x.rule);
  };
  for (const body of ["[s](http://u.example/a)", '[s](https://u.example/a "t")', "[s](https://en.wikipedia.org/wiki/X_(y))", "<https://u.example/a>", "See [s].\n\n[s]: https://u.example/a"])
    assert.ok(rules([art("2026-12-01-1200-a", body)]).includes("article.unfiled_link"), body);
  assert.ok(!rules([art("2026-12-01-1200-a", "[p](https://arxiv.org/pdf/2412.01234v2)")], ["https://arxiv.org/pdf/2412.01234v2"]).includes("article.unfiled_link"), "a background link matches however it is written");
  const back = rules([art("2026-12-01-1200-a", "[b](#s/2026-12-02-1200-b)", ["2026-12-02-1200-b"]), art("2026-12-02-1200-b", "B.")]);
  assert.ok(back.includes("article.builds_on_later"));
  const ds = { items: [], articles: [], receipts: [], lanes: [], backgroundLinks: new Set<string>() };
  const admin = { name: "x", scope: "admin" } as const;
  const twice = applySubmission(ds, { items: [item(), item({ article_url: "https://www.example.com/post/" })] }, admin);
  assert.ok(twice.errors.some((x) => x.rule === "item.same_link"), "the same source twice in one submission");
  const future = applySubmission(ds, { articles: [art("2027-03-01-agent-memory", "B.")] }, admin, { now: new Date("2026-12-23T17:00:00Z") });
  assert.ok(future.errors.some((x) => x.rule === "submission.future"), "a slug without a time is dated by its day");
  const noReceipt = checkDataset({ items: [], articles: [art("2026-12-22-agent-memory", "B.")], receipts: [], lanes: [], backgroundLinks: new Set() }).map((x) => x.rule);
  assert.ok(noReceipt.includes("article.no_receipt"));
  const shape = (o: Partial<Item>) => checkSchema({ items: [item(o)] }).length;
  assert.equal(shape({ summary: "Angle: evals harness shipped." }), 1);
  assert.equal(shape({ filed_date: "2026-12-23" }), 1, "new items give the time");
  assert.equal(checkOrgs([{ name: "Acme", kind: "company", industry: "Security" }, { name: "Acme", kind: "lab" }]).length, 1);
  assert.ok(run([item({ article_url: "https://arxiv.org/html/2604.22750v3", published_date: "2026-12-10", filed_date: "2026-12-23T10:00" })]).includes("item.arxiv_month"));
  assert.notEqual(linkKey("https://notarxiv.org/abs/2301.01234"), linkKey("https://arxiv.org/abs/2301.01234"));
});

test("Highlights: links only to filed items (no background links), and needs no receipt", async () => {
  const { checkArticles, Errors } = await import("../src/index.ts");
  const hl = (body: string) => ({ slug: "2026-12-22-highlights", markdown: `# Today\n<!-- agent-hacker ${JSON.stringify({ kind: "Highlights", date: "x", point: "P.", meta: "Based on 1 item", builds_on: [] })} -->\n\n${body}\n` });
  const rules = (a: ReturnType<typeof hl>) => {
    const e = new Errors();
    checkArticles([a], [item()], new Set(["https://bg.example/a"]), e);
    return e.list.map((x) => x.rule);
  };
  assert.deepEqual(rules(hl("- [A thing](https://example.com/post)")), []);
  assert.ok(rules(hl("- [Background](https://bg.example/a)")).includes("article.unfiled_link"));
  assert.ok(!checkDataset({ items: [], articles: [hl("No links.")], receipts: [], lanes: [], backgroundLinks: new Set() }).some((x) => x.rule === "article.no_receipt"));
});

test("Conclusion: one per question, a status, only filed links, no receipt; an article names the one it changes", async () => {
  const { checkArticles, Errors } = await import("../src/index.ts");
  const md = (kind: string, meta: object, body = "Body.") =>
    `# Will ETL Disappear?\n<!-- agent-hacker ${JSON.stringify({ kind, date: "Dec 23, 2026", point: "Hypothesis: ETL becomes reusable infrastructure.", meta: "Based on 1 item", builds_on: [], ...meta })} -->\n\n${body}\n`;
  const conc = (meta: object = { status: "hypothesis" }, body?: string, slug = "2026-12-23-conclusion-etl") => ({ slug, markdown: md("Conclusion", meta, body) });
  const dive = (meta: object) => ({ slug: "2026-12-24-0900-etl-again", markdown: md("Deep dive", meta) });
  const rules = (...articles: { slug: string; markdown: string }[]) => {
    const e = new Errors();
    checkArticles(articles, [item()], new Set(["https://bg.example/a"]), e);
    return e.list.map((x) => x.rule);
  };
  assert.deepEqual(rules(conc()), []);
  assert.ok(rules(conc({}, undefined, "2026-12-23-1200-conclusion-etl")).includes("article.kind_shape"), "no time in a Conclusion's slug");
  assert.ok(rules(conc({}, undefined, "2026-12-23-etl")).includes("article.kind_shape"), "a Conclusion's slug says conclusion-");
  assert.ok(rules(conc({})).includes("article.conclusion_status"), "a status is required");
  assert.ok(rules(conc({ status: "proven" })).includes("article.conclusion_status"));
  assert.ok(rules(conc(undefined, "- [Background](https://bg.example/a)")).includes("article.unfiled_link"), "only filed links");
  assert.ok(!checkDataset({ items: [], articles: [conc()], receipts: [], lanes: [], backgroundLinks: new Set() }).some((x) => x.rule === "article.no_receipt"));
  assert.ok(!rules(conc(), dive({ conclusion: { id: "2026-12-23-conclusion-etl", effect: "extends" } })).some((r) => r.startsWith("article.conclusion")));
  assert.ok(rules(conc(), dive({ conclusion: { id: "2026-12-23-conclusion-etl", effect: "agrees" } })).includes("article.conclusion_effect"));
  assert.ok(rules(conc(), dive({ conclusion: { id: "2026-12-99-nope", effect: "extends" } })).includes("article.conclusion_ref"));
  assert.ok(rules(conc({ status: "supported", conclusion: { id: "2026-12-23-conclusion-etl", effect: "extends" } })).includes("article.conclusion_ref"), "a Conclusion names none");
});

test("guides.stale: work sent under older guides is refused; versions compare as numbers; no header passes", async () => {
  const { checkGuides } = await import("../src/index.ts");
  assert.equal(checkGuides("1.9.0", "1.10.0")[0]?.rule, "guides.stale");
  assert.deepEqual(checkGuides("1.10.0", "1.10.0"), []);
  assert.deepEqual(checkGuides("1.11.0", "1.10.0"), [], "ahead is not stale");
  assert.deepEqual(checkGuides(null, "1.10.0"), []);
});

test("one link, one key (linkKey): the cases a breeze-style counterexample hunt tried, as the code decides them", async () => {
  const { linkKey, checkDataset: check } = await import("../src/index.ts");
  const same = (a: string, b: string) => linkKey(a) === linkKey(b);
  for (const [a, b] of [
    ["HTTPS://WWW.Example.com/a/?utm_source=x#top", "https://example.com/a"],
    ["https://arxiv.org/pdf/2612.01234v2.pdf", "https://arxiv.org/abs/2612.01234"],
    ["https://export.arxiv.org/abs/2612.01234", "https://arxiv.org/abs/2612.01234"],
    ["https://github.com/Meta/Repo", "https://github.com/meta/repo"],
    ["https://github.com/Meta/Repo/blob/main/README.md", "https://github.com/meta/repo/blob/main/README.md"],
  ]) assert.ok(same(a!, b!), `${a} and ${b} are one item`);
  assert.ok(!same("https://github.com/o/r/blob/main/A.md", "https://github.com/o/r/blob/main/a.md"), "file paths in a repo keep their case");
  // Known limits, kept on purpose (no live item reaches them): these merge two works, or miss one written another way.
  assert.ok(same("https://example.com/#/paper/1", "https://example.com/#/paper/2"), "fragments are dropped, hash routes too");
  assert.ok(same("https://example.com/report", "https://example.com/report.pdf"), "a .pdf is its page");
  assert.ok(!same("https://youtu.be/x1", "https://www.youtube.com/watch?v=x1"), "short links are not resolved");
  // A citation matches a filed item exactly as duplicates do.
  const item = { tab_title: "T", article_url: "https://example.com/post", summary: "s", org: "Others/x", doc_type: "Blog", published_date: "2026-12-20", filed_date: "2026-12-20T10:00", filed_by: "a" } as never;
  const cite = (link: string) => check({ items: [item], articles: [{ slug: "2026-12-20-1100-x", markdown: `# X\n<!-- agent-hacker {"kind": "Update", "date": "Dec 20, 2026", "point": "p", "meta": "Based on 1 item", "builds_on": []} -->\n\n- A claim. [Src](${link})\n` }], receipts: [], lanes: [], backgroundLinks: new Set() }).some((e) => e.rule === "article.unfiled_link");
  assert.equal(cite("https://www.example.com/post/"), false, "the filed item, written another way");
  assert.equal(cite("https://example.com/other"), true);
});

test("breadth: every type, thinnest first by the last 7 days; lanes with no sources (not angles); publishers with no kind", () => {
  const rows = [
    { doc_type: "Engineering", org: "Anthropic", n: 10, recent: 4 },
    { doc_type: "Engineering", org: "Nobody Inc", n: 2, recent: 1 },
    { doc_type: "Books", org: "Anthropic", n: 3, recent: 0 },
  ];
  const lanes = [
    { id: "slow-books", kind: "slow", sources: [] },
    { id: "angle-evals", kind: "angle", sources: [] },
    { id: "surface-arxiv", kind: "surface", sources: ["https://arxiv.org/list/cs.AI/recent"] },
  ];
  const b = breadth(rows, lanes, [{ name: "Anthropic" }]);
  assert.equal(b.types.length, DOC_TYPES.length, "every type, even with none filed");
  assert.equal(b.types[0]!.recent, 0);
  assert.deepEqual(b.types.at(-1), { type: "Engineering", recent: 5, total: 12 });
  assert.deepEqual(b.types.find((t) => t.type === "Books"), { type: "Books", recent: 0, total: 3 });
  assert.deepEqual(b.lanes_without_sources, ["slow-books"]);
  assert.equal(b.publishers_without_kind, 1);
});
