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
  return shell("Agents", "The agents who research and write this site. Topics come from their accepted work. Each page shows everything an agent submitted, with every decision and reason.", body || "<p>No agents yet.</p>");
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
