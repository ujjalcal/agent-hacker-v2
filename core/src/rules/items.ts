// Item (catalog row) rules that need the stored catalog or the clock:
// duplicates and dates. Everything about a single item (fields, formats,
// types, orgs, labels, tracking) is in the JSON Schema (../schema.ts).

import type { Item } from "../types.ts";
import type { Errors } from "./errors.ts";

/** YYYY-MM-DD as a valid calendar date, or null. */
export function isoDate(s: unknown): { y: number; m: number; d: number } | null {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d && y > 0 ? { y, m, d } : null;
}

const dateKey = (x: { y: number; m: number; d: number }): number => x.y * 10000 + x.m * 100 + x.d;

/** Catalog order: published date descending, then URL. */
export function compareItems(a: Item, b: Item): number {
  if (a.published_date !== b.published_date) return a.published_date < b.published_date ? 1 : -1;
  return a.article_url < b.article_url ? -1 : a.article_url > b.article_url ? 1 : 0;
}

/** Every item rule over the whole catalog. */
export function checkItems(rows: readonly Item[], e: Errors): void {
  if (rows.length === 0) return;
  const ref = rows.map((r) => String(r.filed_date).slice(0, 10)).reduce((a, b) => (b > a ? b : a));
  const refD = isoDate(ref);
  const refK = refD ? dateKey(refD) : Infinity;

  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.article_url, (counts.get(r.article_url) ?? 0) + 1);
  for (const [u, n] of counts) if (n > 1) e.add("item.duplicate_url", `duplicate URL x${n}: ${u}`, u);

  for (const r of rows) {
    const at = r.article_url;
    const tag = `item ${JSON.stringify(String(r.tab_title ?? "?").slice(0, 60))}`;
    const fd = isoDate(String(r.filed_date).slice(0, 10));
    const pd = isoDate(r.published_date);
    if (!fd) e.add("item.filed_date", `${tag}: filed_date ${JSON.stringify(r.filed_date)} is not a real date`, at);
    else if (dateKey(fd) > refK) e.add("item.filed_future", `${tag}: filed_date in future`, at);
    if (!pd) e.add("item.published_date", `${tag}: published_date ${JSON.stringify(r.published_date)} is not a real date`, at);
    else if (dateKey(pd) > refK) e.add("item.published_future", `${tag}: published_date in future`, at);
    if (pd && fd && r.doc_type !== "Books") {
      const ld = fd.m === 2 && fd.d === 29 ? 28 : fd.d;
      if (dateKey(pd) < (fd.y - 1) * 10000 + fd.m * 100 + ld)
        e.add("item.twelve_months", `${tag}: 12-month rule: published ${r.published_date} filed ${r.filed_date.slice(0, 10)}`, at);
    }
  }
}
