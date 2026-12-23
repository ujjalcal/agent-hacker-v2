// The data rules: run over the whole dataset after every change. The shape
// of a submission is checked first, by the JSON Schema (../schema.ts).

import type { Article, Item, Lane, RuleError } from "../types.ts";
import { Errors } from "./errors.ts";
import { checkItems } from "./items.ts";
import { checkArticles, isSummary } from "./articles.ts";
import { checkReceipts, type NamedReceipt } from "./receipts.ts";
import { scanPrivacy } from "./privacy.ts";

export { Errors } from "./errors.ts";
export { checkItems, compareItems } from "./items.ts";
export { articleMeta, articleTitle, checkArticles, isHighlights, isSummary, CONCLUSION_STATUS, CONCLUSION_EFFECT, slugParts } from "./articles.ts";
export { checkReceipts, dueLanes, RECEIPT_CUTOFF, type NamedReceipt } from "./receipts.ts";
export { scanPrivacy } from "./privacy.ts";
export { KIND_RULES, kindRule, type KindRule } from "./kinds.ts";
export { cleanLink } from "./urls.ts";

/** Everything the data rules look at: the whole dataset after a change. */
export interface Dataset {
  items: Item[];
  articles: Article[];
  receipts: NamedReceipt[];
  lanes: Lane[];
  /** External links an article may cite without an item. */
  backgroundLinks: ReadonlySet<string>;
}

/** Run every data rule over a dataset. Empty array means it is valid. */
export function checkDataset(d: Dataset): RuleError[] {
  const e = new Errors();
  checkItems(d.items, e);
  checkArticles(d.articles, d.items, d.backgroundLinks, e);
  for (const it of d.items) scanPrivacy(`item ${it.article_url}`, JSON.stringify(it, null, 1), e);
  for (const a of d.articles) scanPrivacy(`article ${a.slug}`, a.markdown, e);
  for (const r of d.receipts) scanPrivacy(`receipt ${r.name}`, r.text ?? JSON.stringify(r.data, null, 1), e);
  checkReceipts(d.receipts, d.lanes, d.items, new Set(d.articles.filter((a) => !isSummary(a)).map((a) => a.slug)), e);
  return e.list;
}
