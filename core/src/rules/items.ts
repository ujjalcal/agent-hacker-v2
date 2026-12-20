// Item (catalog row) rules that need more than the schema: the stored
// catalog, dates against each other, and editorial policy. Field presence,
// types, doc_type, https, summary length and filed_by format are in the
// JSON Schema (../schema.ts).

import type { Item } from "../types.ts";
import type { Errors } from "./errors.ts";

const ANGLE_TITLE = /^([\p{L}\p{N}_]+ )?Angle:|^Industry:/u;
const ANGLE_SUMMARY = /^([\p{L}\p{N}_]+ )?angle:|^Industry:/u;
const ISBN = /ISBN[: ]?[0-9][0-9-]{9,16}[0-9Xx]/;
const SINGLE_PAPER_ORGS = new Set(["Others/Agent Memory", "Others/Agent Skills", "Others/ResearchWorld"]);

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

function host(u: string): string {
  try {
    return new URL(u).hostname;
  } catch {
    return "";
  }
}

function params(u: string): string[] {
  try {
    return [...new URL(u).searchParams.keys()];
  } catch {
    return [];
  }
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
    if (ANGLE_TITLE.test(r.tab_title)) e.add("item.title_label", `${tag}: title starts with an internal angle label`, at);
    if (ANGLE_SUMMARY.test(r.summary)) e.add("item.summary_label", `${tag}: summary starts with an internal angle label`, at);
    if (/corroborated|date (?:note|unverified|unknown)/i.test(r.tab_title)) e.add("item.title_date_note", `${tag}: title carries a date note`, at);
    for (const k of params(r.article_url))
      if (k.startsWith("utm_") || k === "scid" || k === "ref") e.add("item.tracking", `${tag}: tracking param ${k}`, at);
    const h = host(r.article_url);
    if (h.endsWith("github.com") && r.doc_type !== "GitHub") e.add("item.github_type", `${tag}: github.com item must be doc_type GitHub`, at);
    if (h.endsWith("arxiv.org") && r.doc_type !== "Research Paper") e.add("item.arxiv_type", `${tag}: arXiv item must be Research Paper`, at);
    if (SINGLE_PAPER_ORGS.has(r.org)) e.add("item.org_topic", `${tag}: single-paper topic org ${r.org}; use affiliation`, at);
    if (r.org === "Others") e.add("item.org_bare", `${tag}: bare Others org; use Others/<name>`, at);
    if ((r.doc_type === "Opinion" || r.doc_type === "Books") && !r.org.startsWith("Others/"))
      e.add("item.org_author", `${tag}: ${r.doc_type} org must be Others/<author> (Books may use Others/<publisher>), got ${r.org}`, at);
    if (r.doc_type === "Books") {
      if (!ISBN.test(r.summary)) e.add("item.books_isbn", `${tag}: Books summary must carry a verifiable ISBN`, at);
      if (h.includes("amazon.")) e.add("item.books_amazon", `${tag}: Books link must be publisher/author, not Amazon`, at);
    }
    if (r.org.startsWith("Others/") && r.doc_type === "Marketing") e.add("item.others_marketing", `${tag}: Others marketing-only item; skip it`, at);
  }
}
