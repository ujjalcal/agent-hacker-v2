// Run receipt rules, ported from v1 scripts/receipts.py (spec #72, #74).

import { DECISIONS, RECEIPT_KINDS, type Item, type Lane } from "../types.ts";
import type { Errors } from "./errors.ts";

/** Items filed and articles dated at or after this ET time need a receipt. */
export const RECEIPT_CUTOFF = "2026-12-20T10:00";

const NAME = /^\d{4}-\d{2}-\d{2}-\d{4}\.json$/;
const RUN_ID = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ARTICLE_STAMP = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})/;

/** A stored receipt and the name it is filed under (v1: runs/<name>). */
export interface NamedReceipt {
  name: string;
  /** Parsed JSON, or an object with `_error` when it did not parse. */
  data: Record<string, unknown>;
  /** The stored text, when kept (scanned for privacy as stored). */
  text?: string;
}

const minutes = (run: string): number => {
  const [d, t] = run.split("T") as [string, string];
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  const [hh, mm] = t.split(":").map(Number) as [number, number];
  return Date.UTC(y, m - 1, day, hh, mm) / 60000;
};

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Lanes a scheduled run at `run` must cover (v1 due_lanes). */
export function dueLanes(run: string, receipts: readonly NamedReceipt[], lanes: readonly Lane[]): string[] {
  const at = minutes(run);
  const due: string[] = [];
  for (const lane of lanes) {
    const n = lane.cadence_days ?? 0;
    if (n === 0) {
      due.push(lane.id);
      continue;
    }
    const since = at - n * 24 * 60;
    const covered = receipts.some(({ data: r }) => {
      const rr = str(r.run);
      return (
        r.kind === "scheduled" && RUN_ID.test(rr) && since <= minutes(rr) && minutes(rr) < at &&
        arr(r.lanes).some((e) => obj(e).id === lane.id)
      );
    });
    if (!covered) due.push(lane.id);
  }
  return due;
}

/** Every receipt rule. `articleSlugs` are all stored article slugs. */
export function checkReceipts(
  receipts: readonly NamedReceipt[],
  lanes: readonly Lane[],
  items: readonly Item[],
  articleSlugs: ReadonlySet<string>,
  e: Errors,
): void {
  const laneIds = new Set(lanes.map((l) => l.id));
  if (laneIds.size !== lanes.length) e.add("lanes.duplicate", "data/lanes.json: duplicate lane id");
  const catalogUrls = new Set(items.map((r) => r.article_url));
  const filedIn = new Map<string, string>();
  const articlesIn = new Set<string>();
  const sorted = [...receipts].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (const { name, data: r } of sorted) {
    const at = `runs/${name}`;
    if ("_error" in r) {
      e.add("receipt.json", `${at}: not valid JSON: ${str(r._error)}`, name);
      continue;
    }
    if (!NAME.test(name)) e.add("receipt.name", `${at}: name must be YYYY-MM-DD-HHMM.json`, name);
    const run = str(r.run);
    if (!RUN_ID.test(run) || name !== run.replace("T", "-").replace(":", "") + ".json") {
      e.add("receipt.run", `${at}: run must be YYYY-MM-DDTHH:MM matching the file name`, name);
      continue;
    }
    const kind = r.kind;
    if (!(RECEIPT_KINDS as readonly unknown[]).includes(kind))
      e.add("receipt.kind", `${at}: kind must be one of ('scheduled', 'steered', 'weekly')`, name);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(str(r.agent))) e.add("receipt.agent", `${at}: agent handle missing or malformed`, name);
    const entries = arr(r.lanes).map(obj);
    const seen = new Set<string>();
    for (const lane of entries) {
      const lid = str(lane.id);
      if (seen.has(lid)) e.add("receipt.lane_twice", `${at}: lane ${lid} listed twice`, name);
      seen.add(lid);
      if (kind !== "steered" && !laneIds.has(lid)) e.add("receipt.lane_unknown", `${at}: unknown lane ${lid}`, name);
      if (lane.unreachable) continue;
      if (!arr(lane.checked).length) e.add("receipt.lane_checked", `${at}: lane ${lid} has no checked pages`, name);
      const nw = obj(lane.newest);
      if (!(str(nw.url).startsWith("http") && nw.title && DAY.test(str(nw.date))))
        e.add("receipt.lane_newest", `${at}: lane ${lid} needs newest {title, url, date} or unreachable: <reason>`, name);
      for (const c of arr(lane.candidates).map(obj)) {
        if (!(DECISIONS as readonly unknown[]).includes(c.decision))
          e.add("receipt.decision", `${at}: lane ${lid} candidate decision must be one of ('filed', 'duplicate', 'rejected', 'skipped')`, name);
        if ((c.decision === "rejected" || c.decision === "skipped") && !c.reason)
          e.add("receipt.reason", `${at}: lane ${lid} rejected candidate needs a reason`, name);
      }
    }
    if (kind === "scheduled") {
      const missing = dueLanes(run, receipts, lanes).filter((l) => !seen.has(l));
      if (missing.length)
        e.add(
          "receipt.due_lanes",
          `${at}: scheduled run missing due lanes: ` + missing.slice(0, 8).join(", ") + (missing.length > 8 ? ` (+${missing.length - 8})` : ""),
          name,
        );
    }
    if (kind === "steered" && !r.topic) e.add("receipt.topic", `${at}: steered run needs topic`, name);
    const filed = arr(r.filed).map(str);
    if (run >= RECEIPT_CUTOFF) {
      // spec #74: the receipt is the work log
      const laneFiled = new Set(
        entries.flatMap((l) => arr(l.candidates).map(obj)).filter((c) => c.decision === "filed").map((c) => c.url),
      );
      const topFiled = new Set(filed);
      for (const u of [...topFiled].filter((u) => !laneFiled.has(u)).sort())
        e.add("receipt.filed_not_candidate", `${at}: filed ${u} is not a filed candidate in any lane (spec #74)`, name);
      for (const u of [...laneFiled].filter((u) => !topFiled.has(str(u))).map(str).sort())
        e.add("receipt.candidate_not_filed", `${at}: lane candidate ${u} marked filed but missing from filed (spec #74)`, name);
      if (kind === "steered" && !entries.some((l) => arr(l.checked).length))
        e.add("receipt.steered_lane", `${at}: steered run needs at least one lane with checked pages (spec #74)`, name);
      const times = items.filter((row) => topFiled.has(row.article_url)).map((row) => row.filed_date);
      // v2: a revision keeps its article's slug, so that slug's time may be
      // earlier than the run. The API sets `revising` (see POST /submit).
      const listed = new Set(arr(r.articles).map(str));
      const revising = new Set(arr(r.revising).map(str));
      for (const s of revising)
        if (!listed.has(s)) e.add("receipt.revising_unknown", `${at}: revising ${s}, which is not in this receipt's articles`, name);
      for (const sl of arr(r.articles).map(str).filter((s) => !revising.has(s))) {
        const m = ARTICLE_STAMP.exec(sl);
        if (m) times.push(`${m[1]}T${m[2]}:${m[3]}`);
      }
      if (times.length) {
        const first = times.reduce((a, b) => (b < a ? b : a));
        if (first < run)
          e.add("receipt.started_late", `${at}: receipt started at ${run}, after work dated ${first}; start it first (spec #74)`, name);
      }
    }
    if (kind === "weekly" && (entries.length || filed.length))
      e.add("receipt.weekly", `${at}: weekly is consolidation only: no lanes, no filed items`, name);
    for (const u of filed) {
      if (!catalogUrls.has(u)) e.add("receipt.filed_unknown", `${at}: filed URL not in catalog: ${u}`, name);
      const prev = filedIn.get(u);
      if (prev !== undefined) e.add("receipt.filed_twice", `${at}: ${u} also filed in ${prev}`, name);
      filedIn.set(u, name);
    }
    for (const s of arr(r.articles).map(str)) {
      if (!articleSlugs.has(s)) e.add("receipt.article_unknown", `${at}: article ${s} has no synthesis`, name);
      articlesIn.add(s);
    }
  }
  for (const row of items) {
    if (row.filed_date >= RECEIPT_CUTOFF && !filedIn.has(row.article_url))
      e.add("item.no_receipt", `row filed ${row.filed_date} has no run receipt: ${[...row.tab_title].slice(0, 50).join("")} (spec #72)`, row.article_url);
  }
  for (const slug of articleSlugs) {
    const m = ARTICLE_STAMP.exec(slug);
    if (m && `${m[1]}T${m[2]}:${m[3]}` >= RECEIPT_CUTOFF && !articlesIn.has(slug))
      e.add("article.no_receipt", `synthesis ${slug} has no run receipt (spec #72)`, slug);
  }
}
