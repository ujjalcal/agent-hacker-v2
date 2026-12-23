// Item (catalog row) rules that need the stored catalog or the clock:
// duplicates and dates. Everything about a single item (fields, formats,
// types, orgs, labels, tracking) is in the JSON Schema (../schema.ts).

import { fresh } from "./fresh.js";
import type { Item } from "../types.ts";
import type { Errors } from "./errors.ts";

/** YYYY-MM-DD as a valid calendar date, or null. */
export function isoDate(s: unknown): { y: number; m: number; d: number } | null {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d && y > 0 ? { y, m, d } : null;
}


/** Catalog order: published date descending, then URL. */
export function compareItems(a: Item, b: Item): number {
  if (a.published_date !== b.published_date) return a.published_date < b.published_date ? 1 : -1;
  return a.article_url < b.article_url ? -1 : a.article_url > b.article_url ? 1 : 0;
}

/** Every item rule over the whole catalog. */
export function checkItems(rows: readonly Item[], e: Errors): void {
  if (rows.length === 0) return;
  const ref = rows.map((r) => String(r.filed_date).slice(0, 10)).reduce((a, b) => (b > a ? b : a));

  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.article_url, (counts.get(r.article_url) ?? 0) + 1);
  for (const [u, n] of counts) if (n > 1) e.add("item.duplicate_url", `duplicate URL x${n}: ${u}`, u);

  for (const r of rows) {
    const at = r.article_url;
    const tag = `item ${JSON.stringify(String(r.tab_title ?? "?").slice(0, 60))}`;
    const fd = isoDate(String(r.filed_date).slice(0, 10));
    const pd = isoDate(r.published_date);
    if (!fd) e.add("item.filed_date", `${tag}: filed_date ${JSON.stringify(r.filed_date)} is not a real date`, at);
    if (!pd) e.add("item.published_date", `${tag}: published_date ${JSON.stringify(r.published_date)} is not a real date`, at);
    if (!pd || !fd || !isoDate(ref)) continue;
    // The date rules themselves are Catala (rules/fresh.catala_en).
    const arxiv = /^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf|html)\/(\d{2})(\d{2})\.\d{4,5}/.exec(at);
    const f = fresh(r.published_date, String(r.filed_date).slice(0, 10), ref, r.doc_type === "Books", arxiv ? 2000 + Number(arxiv[1]) : 0, arxiv ? Number(arxiv[2]) : 0);
    if (f.published_future) e.add("item.published_future", `${tag}: published_date in future`, at);
    if (!f.twelve_months) e.add("item.twelve_months", `${tag}: 12-month rule: published ${r.published_date} filed ${r.filed_date.slice(0, 10)}`, at);
    if (!f.arxiv_month_matches)
      e.add("item.arxiv_month", `${tag}: arXiv ${arxiv![1]}${arxiv![2]} first appeared in 20${arxiv![1]}-${arxiv![2]}; published_date ${r.published_date} must be that first version's date`, at);
  }
}
