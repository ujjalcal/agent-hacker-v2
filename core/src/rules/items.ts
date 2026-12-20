// Item (catalog row) rules, ported from v1 scripts/check.py and add_row.py.

import { DOC_TYPES, ITEM_FIELDS, type Item } from "../types.ts";
import type { Errors } from "./errors.ts";
import {
  W, dateKey, isoDate, parseQsl, pyJsonDumps, pyLen, pyListRepr, pyRepr, pySlice, urlparse,
} from "./py.ts";

const TYPES = new Set<string>(DOC_TYPES);
const FILED_BY = /^[a-z0-9][a-z0-9-]* \(specialization: [^)]+\), \d{4}-\d{2}-\d{2}$/;
const FILED_DATE = /^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?$/;
const ANGLE_TITLE = new RegExp(`^(${W}+ )?Angle:|^Industry:`, "u");
const ANGLE_SUMMARY = new RegExp(`^(${W}+ )?angle:|^Industry:`, "u");
const ISBN = /ISBN[: ]?[0-9][0-9-]{9,16}[0-9Xx]/;
const SINGLE_PAPER_ORGS = new Set(["Others/Agent Memory", "Others/Agent Skills", "Others/ResearchWorld"]);

/** Catalog order: published date descending, then URL (v1 add_row.sort_key). */
export function compareItems(a: Item, b: Item): number {
  const ka = a.published_date ? a.published_date.split("-").map(Number) : null;
  const kb = b.published_date ? b.published_date.split("-").map(Number) : null;
  if (!ka !== !kb) return ka ? -1 : 1;
  if (ka && kb) {
    for (let i = 0; i < 3; i++) {
      const d = (kb[i] ?? 0) - (ka[i] ?? 0);
      if (d !== 0) return d;
    }
  }
  return a.article_url < b.article_url ? -1 : a.article_url > b.article_url ? 1 : 0;
}

/** The catalog file exactly as v1 add_row.py writes it. */
export function canonicalCatalogText(items: readonly Item[]): string {
  return pyJsonDumps([...items].sort(compareItems)) + "\n";
}

/** Check-time ordering key (v1 check.py key()): bad dates sort last. */
function checkOrder(a: Item, b: Item): number {
  const da = isoDate(a.published_date), db = isoDate(b.published_date);
  if (!da !== !db) return da ? -1 : 1;
  if (da && db && dateKey(da) !== dateKey(db)) return dateKey(db) - dateKey(da);
  const ua = a.article_url || "", ub = b.article_url || "";
  return ua < ub ? -1 : ua > ub ? 1 : 0;
}

/**
 * Every rule v1 applies to the catalog. `catalogText`, when given, is the
 * serialized catalog and must be byte-identical to canonicalCatalogText.
 */
export function checkItems(rows: readonly Item[], e: Errors, catalogText?: string): void {
  if (catalogText !== undefined && catalogText !== canonicalCatalogText(rows)) {
    e.add(
      "catalog.not_canonical",
      "data/catalog.json is not as scripts/add_row.py writes it (order, indent or escaping changed): " +
        "file rows only through add_row.py (spec #75)",
    );
  }
  if (rows.length === 0) return;
  const ref = rows.map((r) => String(r.filed_date).slice(0, 10)).reduce((a, b) => (b > a ? b : a));
  const refD = isoDate(ref);
  const refK = refD ? dateKey(refD) : Infinity;

  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.article_url, (counts.get(r.article_url) ?? 0) + 1);
  for (const [u, n] of counts) if (n > 1) e.add("item.duplicate_url", `duplicate URL x${n}: ${u}`, u);

  rows.forEach((r, i) => {
    const rec = r as unknown as Record<string, unknown>;
    const tag = `row ${i} ${pySlice(typeof rec.tab_title === "string" ? rec.tab_title : "?", 60)}`;
    const keys = Object.keys(rec);
    if (keys.length !== ITEM_FIELDS.length || keys.some((k, j) => k !== ITEM_FIELDS[j])) {
      e.add("item.fields", `${tag}: fields ${pyListRepr(keys)} != ${pyListRepr(ITEM_FIELDS)}`, r.article_url);
      return;
    }
    for (const f of ["filed_date", "org", "doc_type", "tab_title", "article_url", "summary", "filed_by"] as const) {
      const v = rec[f];
      if (typeof v !== "string" || !v.trim()) e.add("item.empty_field", `${tag}: ${f} empty/not string`, r.article_url);
    }
    if (!TYPES.has(r.doc_type)) e.add("item.doc_type", `${tag}: doc_type ${r.doc_type}`, r.article_url);

    if (!FILED_DATE.test(r.filed_date)) {
      e.add("item.filed_date", `${tag}: bad filed_date ${pyRepr(r.filed_date)}`, r.article_url);
    } else {
      const fd = isoDate(r.filed_date.slice(0, 10));
      if (!fd) e.add("item.filed_date", `${tag}: bad filed_date`, r.article_url);
      else {
        if (dateKey(fd) > refK) e.add("item.filed_future", `${tag}: filed_date in future`, r.article_url);
      }
    }
    if (!r.published_date) {
      e.add("item.published_required", `${tag}: published_date required`, r.article_url);
    } else {
      const pd = isoDate(r.published_date);
      const fd = isoDate(String(r.filed_date).slice(0, 10));
      if (!pd || !fd) {
        // v1 parses published, then filed; either failing lands here
        e.add("item.published_date", `${tag}: bad published_date ${pyRepr(String(r.published_date))}`, r.article_url);
      } else {
        if (dateKey(pd) > refK) e.add("item.published_future", `${tag}: published_date in future`, r.article_url);
        if (r.doc_type !== "Books") {
          let ly = fd.y - 1, lm = fd.m, ld = fd.d;
          if (lm === 2 && ld === 29) ld = 28;
          if (dateKey(pd) < ly * 10000 + lm * 100 + ld) {
            e.add(
              "item.twelve_months",
              `${tag}: 12-month rule: published ${r.published_date} filed ${r.filed_date.slice(0, 10)}`,
              r.article_url,
            );
          }
        }
      }
    }
    if (ANGLE_TITLE.test(r.tab_title)) e.add("item.title_label", `${tag}: title starts with an internal angle label`, r.article_url);
    if (ANGLE_SUMMARY.test(r.summary))
      e.add("item.summary_label", `${tag}: summary starts with an internal angle label (spec #60)`, r.article_url);
    if (/corroborated|date (?:note|unverified|unknown)/i.test(r.tab_title))
      e.add("item.title_date_note", `${tag}: title carries a date note`, r.article_url);
    const u = urlparse(r.article_url);
    if (u.scheme !== "https") e.add("item.https", `${tag}: URL not https`, r.article_url);
    for (const [k] of parseQsl(u.query)) {
      if (k.startsWith("utm_") || k === "scid" || k === "ref") e.add("item.tracking", `${tag}: tracking param ${k}`, r.article_url);
    }
    if (u.hostname && u.hostname.endsWith("github.com") && r.doc_type !== "GitHub")
      e.add("item.github_type", `${tag}: github.com row must be doc_type=GitHub`, r.article_url);
    if (u.hostname && u.hostname.endsWith("arxiv.org") && r.doc_type !== "Research Paper")
      e.add("item.arxiv_type", `${tag}: arXiv row must be Research Paper`, r.article_url);
    if (pyLen(r.summary) > 600) e.add("item.summary_length", `${tag}: summary ${pyLen(r.summary)} > 600 chars`, r.article_url);
    if (!FILED_BY.test(r.filed_by)) e.add("item.filed_by", `${tag}: filed_by not normalized: ${r.filed_by}`, r.article_url);
    if (r.filed_by.startsWith("lattu (specialization: lab watch)"))
      e.add("item.filed_by_watch", `${tag}: scheduled run must stamp agentic-research-lab-watch`, r.article_url);
    if (SINGLE_PAPER_ORGS.has(r.org)) e.add("item.org_topic", `${tag}: single-paper topic org ${r.org}; use affiliation`, r.article_url);
    if (r.org === "Others") e.add("item.org_bare", `${tag}: bare Others org; use Others/<name>`, r.article_url);
    if ((r.doc_type === "Opinion" || r.doc_type === "Books") && !r.org.startsWith("Others/")) {
      e.add(
        "item.org_author",
        `${tag}: ${r.doc_type} org must be Others/<author> (Books may use Others/<publisher>), got ${r.org}`,
        r.article_url,
      );
    }
    if (r.doc_type === "Books") {
      if (!ISBN.test(r.summary)) e.add("item.books_isbn", `${tag}: Books summary must carry a verifiable ISBN`, r.article_url);
      if (u.hostname && u.hostname.includes("amazon."))
        e.add("item.books_amazon", `${tag}: Books link must be publisher/author, not Amazon`, r.article_url);
    }
    if (r.org.startsWith("Others/") && r.doc_type === "Marketing")
      e.add("item.others_marketing", `${tag}: Others marketing-only row; skip it`, r.article_url);
  });

  const sorted = [...rows].sort(checkOrder);
  if (sorted.some((r, i) => r !== rows[i] && JSON.stringify(r) !== JSON.stringify(rows[i]))) {
    e.add(
      "catalog.order",
      "catalog.json not in deterministic order (published desc, URL); run the sort or scripts/build.py after fixing",
    );
  }
}
