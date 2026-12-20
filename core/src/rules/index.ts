// The data rules, ported from v1 scripts/check.py, receipts.py and add_row.py.
// Page rules (layout, rendered HTML, feed, headers) stay with site/ (step 3).

import type { Article, Item, Lane, RuleError } from "../types.ts";
import { Errors } from "./errors.ts";
import { canonicalCatalogText, checkItems } from "./items.ts";
import { checkArticles } from "./articles.ts";
import { checkReceipts, type NamedReceipt } from "./receipts.ts";
import { scanPrivacy } from "./privacy.ts";

export { Errors } from "./errors.ts";
export { canonicalCatalogText, checkItems, compareItems } from "./items.ts";
export { articleMeta, articleTitle, checkArticles, citedUrls, evidenceLinks, slugParts } from "./articles.ts";
export { checkReceipts, dueLanes, RECEIPT_CUTOFF, type NamedReceipt } from "./receipts.ts";
export { scanPrivacy } from "./privacy.ts";
export { KIND_RULES, kindRule, type KindRule } from "./kinds.ts";
export { cleanLink, cleanUrl } from "./urls.ts";

/** Everything the data rules look at: the whole dataset after a change. */
export interface Dataset {
  items: Item[];
  articles: Article[];
  receipts: NamedReceipt[];
  lanes: Lane[];
  /** External links an article may cite without an item. */
  backgroundLinks: ReadonlySet<string>;
  /** Serialized catalog to check byte-for-byte; omit when not stored as a file. */
  catalogText?: string;
}

/** Run every data rule over a dataset. Empty array means it is valid. */
export function checkDataset(d: Dataset): RuleError[] {
  const e = new Errors();
  checkItems(d.items, e, d.catalogText);
  checkArticles(d.articles, d.items, d.backgroundLinks, e);
  scanPrivacy("data/catalog.json", d.catalogText ?? canonicalCatalogText(d.items), e);
  for (const a of d.articles) scanPrivacy(`syntheses/${a.slug}`, a.markdown, e);
  for (const r of d.receipts) scanPrivacy(`runs/${r.name}`, r.text ?? JSON.stringify(r.data, null, 1), e);
  checkReceipts(d.receipts, d.lanes, d.items, new Set(d.articles.map((a) => a.slug)), e);
  return e.list;
}
