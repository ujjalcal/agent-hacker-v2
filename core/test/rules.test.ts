import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDataset, checkSchema, cleanUrl, etNow, SUBMISSION_SCHEMA, type Item } from "../src/index.ts";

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
  assert.ok(run([item({ article_url: "https://example.com/x?utm_source=a" })]).includes("item.tracking"));
  assert.ok(run([item({ org: "Others" })]).includes("item.org_bare"));
  assert.ok(run([item({ published_date: "2024-01-01" })]).includes("item.twelve_months"));
  assert.ok(run([item(), item()]).includes("item.duplicate_url"));
});

test("cleanUrl matches v1 add_row", () => {
  assert.equal(cleanUrl("https://arxiv.org/pdf/2602.20569v2.pdf"), "https://arxiv.org/abs/2602.20569");
  assert.equal(cleanUrl("https://a.com/p?utm_source=x&id=10.1371/j&ref=y"), "https://a.com/p?id=10.1371/j");
});

test("the JSON Schema checks a submission's shape", () => {
  const at = (body: unknown) => checkSchema(body).map((e) => e.subject);
  assert.deepEqual(checkSchema({ items: [item()] }), []);
  assert.deepEqual(at({ items: [item({ article_url: "http://example.com/x" })] }), ["/items/0/article_url"]);
  assert.deepEqual(at({ items: [item({ summary: "x".repeat(601) })] }), ["/items/0/summary"]);
  assert.deepEqual(at({ items: [item({ doc_type: "Blog" as Item["doc_type"] })] }), ["/items/0/doc_type"]);
  assert.deepEqual(at({ items: [item({ filed_by: "Lattu" })] }), ["/items/0/filed_by"]);
  assert.deepEqual(at({ items: [{ ...item(), extra: 1 }] }), ["/items/0/extra"]);
  assert.deepEqual(at({ nope: 1 }), ["/nope"]);
  // Messages say what is expected, in plain words, from the schema's own descriptions.
  const say = (body: unknown) => checkSchema(body).map((e) => e.message);
  assert.deepEqual(say({ nope: 1 }), ["/nope: is not an allowed field; allowed: revises, receipt, items, articles, background_links"]);
  assert.deepEqual(say({ items: [item({ filed_by: "Lattu" })] }), ['/items/0/filed_by: Exactly "<your-name> (specialization: <topic>), YYYY-MM-DD", name in lowercase.']);
  assert.deepEqual(say({ items: [item({ article_url: "http://example.com/x" })] }), ["/items/0/article_url: The source link: starts with https://, no spaces."]);
  assert.match(say({ items: [item({ doc_type: "Blog" as Item["doc_type"] })] })[0]!, /one of Research, Research Paper, Engineering/);
  const { summary: _s, ...noSummary } = item();
  assert.deepEqual(say({ items: [noSummary] }), ['/items/0: missing required field "summary" (What changed, the evidence, why it matters: not empty, at most 600 characters.)']);
  assert.deepEqual(say({ background_links: { "http://x": "why" } }), ["/background_links/http://x: Each key is an https:// URL."]);
  assert.match(say([])[0]!, /^\/: A submission: a JSON object/);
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
  assert.ok(unknown?.message.endsWith("not Update/Deep dive/Weekly/Daily"));
  assert.ok(rules(art("2026-12-20-weekly", "Weekly")).some((x) => x.rule === "article.meta_count_shape"));
  assert.ok(!rules(art("2026-12-20-weekly", "Weekly", "Based on 0 cited items · 3 filed that week")).some((x) => x.rule.startsWith("article.meta")));
});
