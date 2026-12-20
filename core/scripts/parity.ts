// Parity harness (PLAN.md step 1). For each case: copy a v1 checkout, break
// one thing, run v1's Python checker and the v2 TypeScript rules, and compare
// the data-rule errors. Page-rule errors (layout, rendered HTML, feed) are
// left out: those rules move with site/ in step 3.
//
// Usage: node --import tsx core/scripts/parity.ts /path/to/agent-hacker [report.md]

import { cpSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { checkDataset } from "../src/rules/index.ts";
import { loadV1, slugFromFilename } from "./v1.ts";

type Row = Record<string, string>;
type Case = { name: string; apply: (dir: string) => void };

const v1 = process.argv[2];
if (!v1) {
  console.error("usage: parity.ts <v1 checkout> [report.md]");
  process.exit(2);
}

// ---------- helpers that edit a copied checkout ----------
const catPath = (d: string) => join(d, "data/catalog.json");
const readRows = (d: string) => JSON.parse(readFileSync(catPath(d), "utf8")) as Row[];
const writeRows = (d: string, rows: Row[], indent = 2) =>
  writeFileSync(catPath(d), JSON.stringify(rows, null, indent) + "\n");
const editRow = (pick: (r: Row) => boolean, change: (r: Row) => void) => (d: string) => {
  const rows = readRows(d);
  const r = rows.find(pick);
  if (!r) throw new Error("no row matches");
  change(r);
  writeRows(d, rows);
};
const synthFile = (d: string, suffix: string) => {
  const f = readdirSync(join(d, "syntheses")).find((x) => x.endsWith(suffix));
  if (!f) throw new Error(`no synthesis *${suffix}`);
  return join(d, "syntheses", f);
};
const editSynth = (suffix: string, change: (t: string) => string) => (d: string) => {
  const p = synthFile(d, suffix);
  const before = readFileSync(p, "utf8");
  const after = change(before);
  if (after === before) throw new Error(`edit did nothing in *${suffix}`);
  writeFileSync(p, after);
};
const editMeta = (suffix: string, change: (m: Record<string, unknown>) => void) =>
  editSynth(suffix, (t) =>
    t.replace(/<!-- agent-hacker (\{.*\}) -->/, (_all, j: string) => {
      const m = JSON.parse(j) as Record<string, unknown>;
      change(m);
      return `<!-- agent-hacker ${JSON.stringify(m)} -->`;
    }),
  );
const writeRun = (name: string, data: unknown) => (d: string) =>
  writeFileSync(join(d, "runs", name), typeof data === "string" ? data : JSON.stringify(data, null, 1));

const DEEP = "-CLOUDFLARE-GIT.md";
const LONG = " word".repeat(80);

// ---------- the cases ----------
const cases: Case[] = [
  { name: "baseline (no change)", apply: () => {} },
  // items
  { name: "item: unknown doc_type", apply: editRow((r) => r.doc_type === "Engineering", (r) => (r.doc_type = "Blog")) },
  { name: "item: http URL", apply: editRow((r) => r.doc_type === "Engineering", (r) => (r.article_url = r.article_url!.replace("https://", "http://"))) },
  { name: "item: tracking parameter", apply: editRow((r) => r.doc_type === "Engineering", (r) => (r.article_url += "?utm_source=x")) },
  { name: "item: github.com not GitHub type", apply: editRow((r) => r.doc_type === "GitHub", (r) => (r.doc_type = "Engineering")) },
  { name: "item: arXiv not Research Paper", apply: editRow((r) => r.doc_type === "Research Paper" && r.article_url!.includes("arxiv.org"), (r) => (r.doc_type = "Research")) },
  { name: "item: summary over 600 chars", apply: editRow(() => true, (r) => (r.summary = "x".repeat(700))) },
  { name: "item: filed_by not normalized", apply: editRow(() => true, (r) => (r.filed_by = "lattu")) },
  { name: "item: bare Others org", apply: editRow((r) => r.org!.startsWith("Others/") && r.doc_type === "Engineering", (r) => (r.org = "Others")) },
  { name: "item: 12-month rule", apply: editRow((r) => r.doc_type === "Engineering", (r) => (r.published_date = "2020-01-01")) },
  { name: "item: Books without ISBN", apply: editRow((r) => r.doc_type === "Books", (r) => (r.summary = r.summary!.replace(/ISBN[^,).]*/g, "no number"))) },
  { name: "item: Opinion org not Others/", apply: editRow((r) => r.doc_type === "Opinion", (r) => (r.org = "Anthropic")) },
  { name: "item: title starts with angle label", apply: editRow(() => true, (r) => (r.tab_title = "Angle: " + r.tab_title)) },
  { name: "item: title carries date note", apply: editRow(() => true, (r) => (r.tab_title += " (date unverified)")) },
  { name: "item: bad filed_date", apply: editRow(() => true, (r) => (r.filed_date = "2026-13-01")) },
  { name: "item: published in future", apply: editRow(() => true, (r) => (r.published_date = "2027-06-01")) },
  { name: "item: field order changed", apply: editRow((_r) => true, (r) => { const s = r.summary!; delete r.summary; r.summary = s; }) },
  { name: "item: Drive link in summary", apply: editRow(() => true, (r) => (r.summary += " https://docs.google.com/x")) },
  { name: "item: UUID stamp in summary", apply: editRow(() => true, (r) => (r.summary += " 123e4567-e89b-12d3-a456-426614174000")) },
  { name: "catalog: two rows swapped", apply: (d) => { const rows = readRows(d); [rows[0], rows[1]] = [rows[1]!, rows[0]!]; writeRows(d, rows); } },
  { name: "catalog: 1-space indent", apply: (d) => writeRows(d, readRows(d), 1) },
  { name: "catalog: duplicate row", apply: (d) => { const rows = readRows(d); rows.push({ ...rows[3]! }); writeRows(d, rows); } },
  // articles
  { name: "article: 8-word headline", apply: editSynth(DEEP, (t) => t.replace(/^# .+$/m, "# One Two Three Four Five Six Seven Eight")) },
  { name: "article: headline punctuation", apply: editSynth(DEEP, (t) => t.replace(/^# .+$/m, "# Cloudflare: Has Git")) },
  { name: "article: unknown kind", apply: editMeta(DEEP, (m) => (m.kind = "Opinion")) },
  { name: "article: missing point", apply: editMeta(DEEP, (m) => delete m.point) },
  { name: "article: legacy order field", apply: editMeta(DEEP, (m) => (m.order = 3)) },
  { name: "article: builds_on unknown id", apply: editMeta(DEEP, (m) => (m.builds_on = [...(m.builds_on as string[]), "2026-01-01-nope"])) },
  { name: "article: builds_on itself and duplicate", apply: editMeta(DEEP, (m) => (m.builds_on = ["2026-12-19-2213-cloudflare-git", "2026-12-19-2213-cloudflare-git"])) },
  { name: "article: builds_on missing", apply: editMeta(DEEP, (m) => delete m.builds_on) },
  { name: "article: unfiled external link", apply: editSynth(DEEP, (t) => t.replace("\n## ", "\nSee [this](https://example.com/unfiled).\n\n## ")) },
  { name: "article: link to unknown article", apply: editSynth(DEEP, (t) => t.replace("\n## ", "\nSee [that](#s/2026-01-01-nope).\n\n## ")) },
  { name: "article: wrong Based-on count", apply: editMeta(DEEP, (m) => (m.meta = "Based on 99 items")) },
  { name: "article: meta carries run notes", apply: editMeta(DEEP, (m) => (m.meta = "Based on 10 items · lane rotated")) },
  { name: "article: meta count missing", apply: editMeta(DEEP, (m) => (m.meta = "Ten items")) },
  { name: "article: paragraph over 70 words", apply: editSynth(DEEP, (t) => t.replace("\n## ", `\nLong${LONG}.\n\n## `)) },
  { name: "article: bullet over 45 words", apply: editSynth(DEEP, (t) => t.replace("\n## ", `\n- Long${LONG}.\n\n## `)) },
  { name: "article: Since published bad bullet", apply: editSynth(DEEP, (t) => t.replace(/\n— Filed by|\nFiled by/, (s) => `\n## Since published\n\n- something happened\n${s}`)) },
  { name: "article: Since published not last", apply: editSynth(DEEP, (t) => t + "\n## Since published\n\n- Dec 20: Confirmed by [x](#s/2026-12-19-2148-cloudflare-single-writer).\n\n## After\n\nText.\n") },
  { name: "article: See also section", apply: editSynth(DEEP, (t) => t + "\n## See also\n\n- [x](#s/2026-12-19-2148-cloudflare-single-writer)\n") },
  { name: "article: Proposal without observed/composed", apply: editSynth("-MCP-EVENTS.md", (t) => t.replace(/"point": "/, '"point": "Proposal: ').replace(/observed|composed/gi, "seen")) },
  { name: "article: UUID in body", apply: editSynth(DEEP, (t) => t + "\nid 123e4567-e89b-12d3-a456-426614174000\n") },
  { name: "article: Update with topic", apply: (d) => { const p = synthFile(d, DEEP); const t = readFileSync(p, "utf8").replace('"kind": "Deep dive"', '"kind": "Update"'); writeFileSync(p, t); } },
  // receipts
  { name: "receipt: steered after cutoff, no lanes", apply: writeRun("2026-12-20-1100.json", { run: "2026-12-20T11:00", kind: "steered", agent: "lattu", topic: "x", lanes: [], filed: [], articles: [] }) },
  { name: "receipt: scheduled after cutoff, no lanes", apply: writeRun("2026-12-20-1105.json", { run: "2026-12-20T11:05", kind: "scheduled", agent: "lattu", lanes: [], filed: [], articles: [] }) },
  { name: "receipt: name and run disagree", apply: writeRun("2026-12-20-1110.json", { run: "2026-12-20T11:11", kind: "weekly", agent: "lattu", lanes: [], filed: [], articles: [] }) },
  { name: "receipt: bad kind and agent", apply: writeRun("2026-12-20-1115.json", { run: "2026-12-20T11:15", kind: "daily", agent: "Lattu!", lanes: [], filed: [], articles: [] }) },
  { name: "receipt: weekly with lanes", apply: writeRun("2026-12-20-1120.json", { run: "2026-12-20T11:20", kind: "weekly", agent: "lattu", lanes: [{ id: "org-anthropic", unreachable: "down" }], filed: [], articles: [] }) },
  {
    name: "receipt: refiles a URL, unknown article, thin lane",
    apply: (d) => {
      const url = readRows(d)[0]!.article_url!;
      writeRun("2026-12-20-1125.json", {
        run: "2026-12-20T11:25", kind: "steered", agent: "lattu", topic: "x",
        lanes: [{ id: "x", checked: ["https://a.com"], newest: { title: "", url: "", date: "" }, candidates: [{ url: "https://a.com/1", decision: "rejected" }, { url: "https://a.com/2", decision: "filed" }] }],
        filed: [url, "https://not-in-catalog.example/x"], articles: ["2026-01-01-nope"],
      })(d);
    },
  },
  { name: "receipt: not valid JSON", apply: writeRun("2026-12-20-1130.json", "{ not json") },
];

// ---------- running both checkers ----------
const PAGE_PREFIXES = [
  "news.html", "index.html", "news-data.js", "feed.xml", "_headers", "sitemap.xml", "llms.txt",
  "build ALLOWLIST", "agents/", "CSV", "news ", "embedded", "synthesis archive", "SYNTH_TOTAL",
  "CITED", "mermaid", "Recently filed", "index/news", "syntheses-archive.json", "uncommitted changes",
  "synthesis markdown parse failed", "_redirects",
];
const PAGE_PATTERNS = [
  /^synthesis \S+ (permalink|Based-on link|non-https link|tracking link|body has|svg references)/,
  /^synthesis \S+: (rendered|mermaid|sequence actors|phantom)/,
  /^synthesis slug \S+ has no MD file/,
];
const PRIVACY = /^(\S+): (Drive link|Drive field|UUID stamp\/id present)$/;

function keepPython(msg: string): boolean {
  const pm = PRIVACY.exec(msg);
  if (pm) return /^(data\/catalog\.json|syntheses\/|runs\/)/.test(pm[1]!);
  if (PAGE_PREFIXES.some((p) => msg.startsWith(p))) return false;
  if (PAGE_PATTERNS.some((p) => p.test(msg))) return false;
  return true;
}
// File names become slugs; JSON parser wording differs by language, so only
// the fact that a receipt failed to parse is compared.
const normalize = (msg: string) =>
  msg.replace(/SYNTHESIS-[^\s:'"]+?\.md/g, (f) => slugFromFilename(f) ?? f).replace(/(: not valid JSON): .*$/, "$1");

function runPython(dir: string): { errors: string[]; crashed: string | null } {
  const r = spawnSync("python3", [join(dir, "scripts/check.py")], { cwd: dir, encoding: "utf8", timeout: 300_000 });
  const lines = (r.stdout ?? "").split("\n");
  const errors = lines.filter((l) => l.startsWith("ERROR ")).map((l) => l.slice(6));
  const crashed = !lines.some((l) => / errors$/.test(l)) ? (r.stderr || "no summary line").trim().split("\n").slice(-1)[0]! : null;
  return { errors: errors.filter(keepPython).map(normalize), crashed };
}
const runTs = (dir: string) => checkDataset(loadV1(dir)).map((e) => normalize(e.message));

function diff(a: string[], b: string[]): { onlyA: string[]; onlyB: string[] } {
  const count = (xs: string[]) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>());
  const ca = count(a), cb = count(b);
  const onlyA: string[] = [], onlyB: string[] = [];
  for (const [k, n] of ca) for (let i = 0; i < n - (cb.get(k) ?? 0); i++) onlyA.push(k);
  for (const [k, n] of cb) for (let i = 0; i < n - (ca.get(k) ?? 0); i++) onlyB.push(k);
  return { onlyA, onlyB };
}

const results: { name: string; status: string; python: number; ts: number; detail: string[] }[] = [];
for (const c of cases) {
  const dir = mkdtempSync(join(tmpdir(), "parity-"));
  try {
    cpSync(v1, dir, { recursive: true, filter: (src) => !/\/(\.git|node_modules|__pycache__)(\/|$)/.test(src) });
    c.apply(dir);
    const py = runPython(dir);
    const ts = runTs(dir);
    if (py.crashed) {
      results.push({ name: c.name, status: "v1 crashed", python: py.errors.length, ts: ts.length, detail: [`v1: ${py.crashed}`, ...ts.map((m) => `v2: ${m}`)] });
    } else {
    const { onlyA, onlyB } = diff(py.errors, ts);
    const ok = onlyA.length === 0 && onlyB.length === 0;
    results.push({
      name: c.name,
      status: ok ? "match" : "DIFF",
      python: py.errors.length,
      ts: ts.length,
      detail: [...onlyA.map((m) => `only v1: ${m}`), ...onlyB.map((m) => `only v2: ${m}`)],
    });
    }
  } catch (err) {
    results.push({ name: c.name, status: "case error", python: 0, ts: 0, detail: [String(err)] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const last = results[results.length - 1]!;
  console.log(`${last.status.padEnd(10)} v1 ${String(last.python).padStart(3)} | v2 ${String(last.ts).padStart(3)}  ${c.name}`);
  for (const l of last.detail) console.log(`           ${l.slice(0, 220)}`);
}

const matched = results.filter((r) => r.status === "match").length;
const crashed = results.filter((r) => r.status === "v1 crashed").length;
const summary = `${matched} of ${results.length} cases match` + (crashed ? `; v1 crashed on ${crashed} (v2 reports them)` : "");
console.log(summary);
const out = process.argv[3];
if (out) {
  const lines = [
    "# Rule parity: v1 Python checker vs v2 TypeScript rules",
    "",
    `Generated by \`core/scripts/parity.ts\` against a v1 checkout. ${summary}.`,
    "Each case copies v1, breaks one thing, and compares data-rule errors from both checkers.",
    "Page-rule errors (layout, rendered HTML, feed, headers) are excluded; they move with `site/` in step 3.",
    "",
    "| Case | Result | v1 errors | v2 errors |",
    "| --- | --- | --- | --- |",
    ...results.map((r) => `| ${r.name} | ${r.status} | ${r.python} | ${r.ts} |`),
    "",
    ...results.filter((r) => r.detail.length).flatMap((r) => [`## ${r.name}`, "", ...r.detail.map((d) => `- ${d}`), ""]),
  ];
  writeFileSync(out, lines.join("\n") + "\n");
}
process.exit(matched + crashed === results.length ? 0 : 1);
