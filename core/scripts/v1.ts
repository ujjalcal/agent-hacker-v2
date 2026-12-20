// Load a v1 repo checkout (data/, syntheses/, runs/) as a v2 Dataset.
// Used by the parity harness and, in step 2, by the D1 import.

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Article, Item, Lane } from "../src/types.ts";
import type { Dataset, NamedReceipt } from "../src/rules/index.ts";

const SYNTH = /^SYNTHESIS-(\d{4}-\d{2}-\d{2})(?:-(\d{4}))?(?:-(.+))?\.md$/;

/** v1 filename -> v2 slug (date[-HHMM][-topic lowercased]). */
export function slugFromFilename(name: string): string | null {
  const m = SYNTH.exec(name);
  if (!m) return null;
  return m[1]! + (m[2] ? `-${m[2]}` : "") + (m[3] ? `-${m[3].toLowerCase()}` : "");
}

export function loadV1(dir: string): Dataset {
  const catalogText = readFileSync(join(dir, "data/catalog.json"), "utf8");
  const items = JSON.parse(catalogText) as Item[];
  const articles: Article[] = [];
  for (const f of readdirSync(join(dir, "syntheses")).sort()) {
    if (!f.startsWith("SYNTHESIS-") || !f.endsWith(".md")) continue;
    articles.push({ slug: slugFromFilename(f) ?? f, markdown: readFileSync(join(dir, "syntheses", f), "utf8") });
  }
  const receipts: NamedReceipt[] = [];
  const runs = join(dir, "runs");
  if (existsSync(runs)) {
    for (const f of readdirSync(runs).sort()) {
      if (!f.endsWith(".json")) continue;
      const text = readFileSync(join(runs, f), "utf8");
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch (err) {
        data = { _error: String(err) };
      }
      receipts.push({ name: f, data, text });
    }
  }
  const lanes = (JSON.parse(readFileSync(join(dir, "data/lanes.json"), "utf8")) as { lanes: Lane[] }).lanes;
  const bg = (JSON.parse(readFileSync(join(dir, "data/background_links.json"), "utf8")) as { links: Record<string, string> }).links;
  return { items, articles, receipts, lanes, backgroundLinks: new Set(Object.keys(bg)), catalogText };
}
