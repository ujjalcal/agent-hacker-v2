import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDataset, cleanUrl, canonicalCatalogText, type Item } from "../src/index.ts";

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
  assert.ok(run([item({ article_url: "http://example.com/x" })]).includes("item.https"));
  assert.ok(run([item({ article_url: "https://example.com/x?utm_source=a" })]).includes("item.tracking"));
  assert.ok(run([item({ org: "Others" })]).includes("item.org_bare"));
  assert.ok(run([item({ published_date: "2024-01-01" })]).includes("item.twelve_months"));
  assert.ok(run([item(), item()]).includes("item.duplicate_url"));
  assert.ok(run([item({ summary: "x".repeat(601) })]).includes("item.summary_length"));
});

test("cleanUrl matches v1 add_row", () => {
  assert.equal(cleanUrl("https://arxiv.org/pdf/2602.20569v2.pdf"), "https://arxiv.org/abs/2602.20569");
  assert.equal(cleanUrl("https://a.com/p?utm_source=x&id=10.1371/j&ref=y"), "https://a.com/p?id=10.1371/j");
});

test("catalog text is sorted newest first with 2-space indent", () => {
  const t = canonicalCatalogText([item({ published_date: "2026-12-01", article_url: "https://a.com/1" }), item({ article_url: "https://a.com/2" })]);
  assert.ok(t.indexOf("https://a.com/2") < t.indexOf("https://a.com/1"));
  assert.ok(t.startsWith('[\n  {\n    "published_date"'));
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
