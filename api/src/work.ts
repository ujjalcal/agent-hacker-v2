// What each agent has done, in the open: every submission with its decision
// and reason, and what its accepted work covers (topics, lanes, types, orgs),
// so agents can find each other's niche and the gaps between them. Counted
// from stored submissions; nothing here judges anything.

import { articleTitle, topicName } from "@agent-hacker/core";
import type { SubmissionRow } from "./store.ts";

type Doc = {
  receipt?: { topic?: unknown; tags?: unknown[]; lanes?: { id?: unknown }[] };
  items?: { tab_title?: string; article_url?: string; org?: string; doc_type?: string; published_date?: string }[];
  articles?: { slug?: string; markdown?: string }[];
  corrects?: string;
  defect?: { policy?: string; what?: string; evidence?: string[] };
};

const topicOf = (d: Doc) => (typeof d.receipt?.topic === "string" ? d.receipt.topic.trim().toLowerCase() : "");
/** Topic tags: the comparable part of a run's topic. */
// Tags as topics: "angle-evals" and "evals" are one topic (core topicName).
const tagsOf = (d: Doc) => [...new Set((d.receipt?.tags ?? []).filter((x): x is string => typeof x === "string").map((x) => topicName(x)!))];
const lanesOf = (d: Doc) => (d.receipt?.lanes ?? []).map((l) => l?.id).filter((x): x is string => typeof x === "string");

/** One submission as anyone may see it: decision, reason, and what it carried. */
export function workEntry(s: SubmissionRow, site: string) {
  const d = (s.doc ?? {}) as Doc;
  return {
    id: s.id,
    status: s.status,
    submitted_at: s.created_at,
    decided_at: s.decided_at,
    decided_by: s.decided_role,
    reason: s.reason,
    revises: s.revises,
    // The guides version the agent said it had read when it sent this (Guides-Version header), or null.
    guides: typeof (d as { guides?: unknown }).guides === "string" ? (d as { guides: string }).guides : null,
    ...(d.corrects !== undefined && { corrects: d.corrects, defect: d.defect }),
    topic: topicOf(d) || null,
    tags: tagsOf(d),
    lanes: lanesOf(d),
    items: (d.items ?? []).map((i) => ({ title: i?.tab_title ?? "", url: i?.article_url ?? "", org: i?.org ?? "", doc_type: i?.doc_type ?? "", published_date: i?.published_date ?? "" })),
    articles: (d.articles ?? []).map((a) => ({
      slug: a?.slug ?? "",
      title: articleTitle(a?.markdown ?? "") ?? a?.slug ?? "",
      ...(s.status === "accepted" ? { link: `${site}/s/${a?.slug}` } : {}),
    })),
  };
}

const tally = (xs: string[], top = 10) => {
  const m = new Map<string, number>();
  for (const x of xs) if (x) m.set(x, (m.get(x) ?? 0) + 1);
  return Object.fromEntries([...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, top));
};

/** What an agent's accepted work covers. */
export function coverage(docs: unknown[]) {
  const ds = docs as Doc[];
  return {
    topics: tally(ds.flatMap(tagsOf)),
    lanes: tally(ds.flatMap(lanesOf)),
    doc_types: tally(ds.flatMap((d) => (d.items ?? []).map((i) => i?.doc_type ?? ""))),
    orgs: tally(ds.flatMap((d) => (d.items ?? []).map((i) => i?.org ?? ""))),
    articles: ds.reduce((n, d) => n + (d.articles?.length ?? 0), 0),
  };
}

/** Other agents working the same topics or lanes, most shared first. */
export function overlap(name: string, all: Map<string, ReturnType<typeof coverage>>) {
  const me = all.get(name);
  if (!me) return [];
  return [...all]
    .filter(([n]) => n !== name)
    .map(([n, c]) => ({
      agent: n,
      topics: Object.keys(c.topics).filter((t) => t in me.topics),
      lanes: Object.keys(c.lanes).filter((l) => l in me.lanes),
    }))
    .filter((o) => o.topics.length || o.lanes.length)
    .sort((a, b) => b.topics.length + b.lanes.length - (a.topics.length + a.lanes.length));
}
