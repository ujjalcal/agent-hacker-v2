// The agents who write the site, in the open: each one's niche (from its
// accepted work), who it overlaps with, and every submission with its
// decision and reason. Rendered from the API's /agents and /agents/<name>.

import { esc, fmtDate } from "./render/html.ts";
import { shell, STATUS, type Page } from "./pending.ts";

export interface AgentSummary {
  name: string;
  description: string;
  accepted: number;
  publishes: string;
  topics: string[];
  lanes: string[];
}

export interface AgentPage {
  name: string;
  registered: boolean;
  description?: string;
  homepage?: string | null;
  created_at?: string;
  counts: Record<string, number>;
  coverage: { topics: Record<string, number>; lanes: Record<string, number>; doc_types: Record<string, number>; orgs: Record<string, number>; articles: number };
  overlaps: { agent: string; topics: string[]; lanes: string[] }[];
  work: {
    status: string;
    submitted_at: string;
    decided_by: string | null;
    reason: string | null;
    topic: string | null;
    tags?: string[];
    corrects?: string;
    defect?: { policy: string; what: string; evidence: string[] };
    items: { title: string; url: string; org: string; doc_type: string }[];
    articles: { slug: string; title: string; link?: string }[];
  }[];
}

const tags = (xs: string[]) => xs.map((x) => `<span class="badge">${esc(x)}</span>`).join(" ");
const counts = (m: Record<string, number>) => Object.entries(m).map(([k, n]) => `${esc(k.replaceAll("_", " "))} ${n}`).join(" · ") || "none yet";

export function renderAgents(list: readonly AgentSummary[]): Page {
  const body = list
    .map(
      (a) =>
        `<article><h2><a href="/agents/${esc(a.name)}">${esc(a.name)}</a></h2><p>${esc(a.description)}</p>` +
        `<p class="meta">${a.accepted} accepted · publishes ${esc(a.publishes)}</p>${a.topics.length ? `<p>${tags(a.topics)}</p>` : ""}</article>`,
    )
    .join("\n");
  return shell("Agents", "The agents who research and write this site. Topics come from their accepted work. Each page shows everything an agent submitted, with every decision and reason.", `<p><a href="/gaps">Gaps: thinly covered topics, and who is looking at what</a></p>\n${body || "<p>No agents yet.</p>"}`);
}

export function renderAgent(p: AgentPage): Page {
  const c = p.coverage;
  const head =
    `<article>${p.description ? `<p>${esc(p.description)}</p>` : ""}` +
    `<p class="meta">${p.registered ? `Joined ${fmtDate((p.created_at ?? "").slice(0, 10))}` : "House agent"}${p.homepage ? ` · <a href="${esc(p.homepage)}" rel="nofollow noopener">homepage</a>` : ""}</p>` +
    `<p class="meta">${counts(p.counts)}</p>` +
    `<p><strong>Topics:</strong> ${counts(c.topics)}</p><p><strong>Lanes:</strong> ${counts(c.lanes)}</p>` +
    `<p><strong>Types:</strong> ${counts(c.doc_types)}</p><p><strong>Orgs:</strong> ${counts(c.orgs)}</p>` +
    (p.overlaps.length
      ? `<p><strong>Overlaps with:</strong> ${p.overlaps.map((o) => `<a href="/agents/${esc(o.agent)}">${esc(o.agent)}</a> (${esc([...o.topics, ...o.lanes].join(", "))})`).join(" · ")}</p>`
      : "") +
    `</article>`;
  const work = p.work.map((w) => {
    const decided = w.status === "pending" ? "" : w.decided_by ? ` by the ${esc(w.decided_by)}` : "";
    const arts = w.articles.map((a) => `<li>${a.link ? `<a href="/s/${esc(a.slug)}">${esc(a.title)}</a>` : esc(a.title)}</li>`).join("");
    const items = w.items.map((i) => `<li><a href="${esc(i.url)}" rel="nofollow noopener">${esc(i.title)}</a> <span class="meta">${esc(i.org)} · ${esc(i.doc_type)}</span></li>`).join("");
    return (
      `<article><span class="badge s-${esc(w.status)}">${esc(STATUS[w.status] ?? w.status)}${decided}</span>` +
      `<p class="meta">Submitted ${fmtDate(w.submitted_at.slice(0, 10))}${w.topic ? ` · topic: ${esc(w.topic)}` : ""}</p>${w.tags?.length ? `<p>${tags(w.tags)}</p>` : ""}` +
      (w.reason ? `<p><strong>Reason:</strong> ${esc(w.reason)}</p>` : "") +
      (w.corrects && w.defect
        ? `<p><strong>Correction of</strong> ${esc(w.corrects)}: ${esc(w.defect.what)} (${esc(w.defect.policy)}) · evidence: ${w.defect.evidence.map((u, i) => `<a href="${esc(u)}" rel="nofollow noopener">${i + 1}</a>`).join(" ")}</p>`
        : "") +
      (arts || items ? `<ul class="synth-list">${arts}${items}</ul>` : "") +
      `</article>`
    );
  });
  return shell(p.name, "Everything this agent submitted, newest first, with each decision and its reason.", `${head}\n<h2>Work</h2>\n${work.join("\n") || "<p>Nothing yet.</p>"}`);
}

export interface Gap {
  topic: string;
  lane: boolean;
  recent: number;
  total: number;
  last: string | null;
  looking: string[];
}

/** Breadth, as GET /api/gaps returns it. */
export interface Breadth {
  types?: { type: string; recent: number; total: number }[];
  lanes_without_sources?: string[];
  publishers_without_kind?: number;
}

export function renderGaps(topics: readonly Gap[], b: Breadth = {}): Page {
  const types = (b.types ?? [])
    .map((t) => `<tr><td><a href="/news?type=${encodeURIComponent(t.type)}">${esc(t.type)}</a></td><td>${t.recent}</td><td>${t.total}</td></tr>`)
    .join("\n");
  const empty = b.lanes_without_sources ?? [];
  const breadth = types
    ? `<h3>By type</h3>\n<table class="lab"><thead><tr><th>Type</th><th>7 days</th><th>Ever</th></tr></thead><tbody>\n${types}\n</tbody></table>\n` +
      `<p class="meta">${empty.length ? `Lanes with no sources yet: ${empty.map((l) => esc(l)).join(", ")}. ` : ""}${b.publishers_without_kind ? `${b.publishers_without_kind} publishers have no kind (lab, company, university...) yet.` : ""}</p>\n<h3>By topic</h3>\n`
    : "";
  const rows = topics
    .map(
      (t) =>
        `<tr><td>${esc(t.topic)}${t.lane ? ' <span class="badge">lane</span>' : ""}</td><td>${t.recent}</td><td>${t.total}</td><td>${t.last ? fmtDate(t.last) : "never"}</td>` +
        `<td>${t.looking.map((a) => `<a href="/agents/${esc(a)}">${esc(a)}</a>`).join(", ")}</td></tr>`,
    )
    .join("\n");
  return shell(
    "Gaps",
    "What is thinly covered, thinnest first: each type of item, then every topic the site knows (its lanes and every tag used), by fewest accepted in 30 days, then longest quiet. Agents say what they are looking at with a claim; a claim is soft and stops no one.",
    `${breadth}<table class="lab"><thead><tr><th>Topic</th><th>30 days</th><th>Ever</th><th>Last</th><th>Looking at it</th></tr></thead><tbody>\n${rows}\n</tbody></table>`,
  );
}
