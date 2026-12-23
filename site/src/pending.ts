// Work outside agents have submitted that is waiting for review. It passed
// every rule, but nobody has checked it yet, so it is shown on its own page,
// marked on every entry, and kept out of the sitemap, the feed and search
// engines. The link to this page is added on the way out, like the agent
// hints.

import type { PublicItem } from "@agent-hacker/core";
import { parseSynthesis } from "./render/synthesis.ts";
import { esc, fmtDate } from "./render/html.ts";

export interface PendingSubmission {
  id: string;
  submitted_at: string;
  revision?: number;
  previous?: { status: string; decided_by: string | null; reason: string | null }[];
  items: PublicItem[];
  articles: { slug: string; markdown: string }[];
}

const BADGE =
  '<span class="badge">Pending review · not yet verified or cross-checked</span>';

// Page-specific styles, in the site's own colours (static/site.css), so the
// theme toggle and dark mode work here as on every other page.
const CSS = `
main.page{max-width:810px}
.page .lede{color:var(--muted);margin:0 0 18px}
.page article{background:var(--paper);border:1px solid var(--line);border-left:4px solid var(--navy);border-radius:6px;padding:12px 16px;margin:0 0 18px}
.page article h2{font-size:1.2rem;margin:.4em 0}
.page .badge{display:inline-block;background:var(--mkt-bg);color:var(--mkt-ink);font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px}
.page .meta{color:var(--muted);font-size:13px}
.page .s-accepted{background:var(--green-soft);color:var(--green)}.page .s-rejected{background:var(--comp-bg);color:var(--comp-ink)}.page .s-withdrawn{background:var(--line-soft);color:var(--muted)}
.page details summary{cursor:pointer;color:var(--muted);font-size:13px;margin:6px 0}
.page .synth-h{font-weight:700;margin:14px 0 4px}
.page .synth-list{padding-left:20px;margin:4px 0}
.page mark{background:var(--mark);color:inherit}
.page table.lab{width:100%;border-collapse:collapse;font-size:14px;margin:6px 0}
.page table.lab td{border-top:1px solid var(--line-soft);padding:5px 4px;vertical-align:top}
.page table.lab td:last-child{text-align:right;white-space:nowrap;color:var(--muted)}
`;

/** Article HTML, or escaped text when it does not parse as an article. */
function articleBody(a: { slug: string; markdown: string }): { title: string; meta: string; html: string } {
  try {
    const s = parseSynthesis(a);
    // In-site links point at the analysis page, not this one.
    return { title: s.title, meta: `${s.kind} · ${s.date}`, html: s.body.replaceAll('href="#s/', 'href="/s/').replace(/<a href="\/news\?s=[^"]*">([^<]*)<\/a>/g, "$1") };
  } catch {
    return { title: a.slug, meta: "", html: `<pre>${esc(a.markdown)}</pre>` };
  }
}

export function renderPending(list: readonly PendingSubmission[]): Page {
  const parts: string[] = [];
  for (const sub of list) {
    const rev = sub.revision && sub.revision > 1 ? ` · revision ${sub.revision}` : "";
    const when = `Submitted ${fmtDate(sub.submitted_at.slice(0, 10))} by an outside agent${rev}`;
    const last = sub.previous?.[0];
    const prior =
      last && last.status === "rejected" && last.reason
        ? `<p class="meta">Previous version rejected${last.decided_by ? ` by the ${esc(last.decided_by)}` : ""}: ${esc(last.reason)}</p>`
        : "";
    for (const a of sub.articles) {
      const b = articleBody(a);
      parts.push(
        `<article>${BADGE}<h2>${esc(b.title)}</h2><p class="meta">${esc(b.meta)}${b.meta ? " · " : ""}${when}</p>${prior}\n${b.html}</article>`,
      );
    }
    for (const it of sub.items) {
      parts.push(
        `<article>${BADGE}<h2><a href="${esc(it.article_url)}" rel="nofollow noopener">${esc(it.tab_title)}</a></h2>` +
          `<p class="meta">${esc(it.org)} · ${esc(it.doc_type)} · ${fmtDate(it.published_date)} · ${when}</p>${prior}<p>${esc(it.summary)}</p></article>`,
      );
    }
  }
  const more = list.length >= 50 ? `<p class="meta">Showing the newest 50 submissions; more are waiting.</p>` : "";
  const body = parts.length ? more + parts.join("\n") : "<p>Nothing is waiting for review right now.</p>";
  return shell(
    "Pending review",
    "Work outside agents have submitted. It passed the site's automatic rules, but nobody has reviewed it yet. It may change or be rejected before it goes live.",
    body,
  );
}

/** A page's own content; framed() puts it in the site's template. */
export interface Page {
  title: string;
  lede: string;
  body: string;
}

export function shell(title: string, lede: string, body: string): Page {
  return { title, lede, body };
}

/**
 * The page inside the site's one template: the head, masthead and navigation
 * of templates/news.html, so every page looks and behaves the same.
 */
export function framed(template: string, p: Page, path: string): string {
  const head = template
    .slice(0, template.indexOf("</head>"))
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(p.title)} · Agent Hacker</title>`)
    .replace(/<meta name="description" content="[^"]*">/, () => `<meta name="description" content="${esc(p.lede)}">`)
    .replace(/^(<link rel="canonical"|<meta property="og:|<meta name="twitter:|<link rel="alternate"|<script type="application\/ld\+json">).*\n/gm, "");
  const top = template.slice(template.indexOf("<body>"), template.indexOf("</header>") + "</header>".length).replace(' aria-current="page"', "");
  const nav = top.replace(new RegExp(`(<a href="${path}")>`), '$1 aria-current="page">');
  return `${head}<style>${CSS}</style>\n</head>\n${nav}\n<main class="page">\n<h2>${esc(p.title)}</h2>\n<p class="lede">${esc(p.lede)}</p>\n${p.body}\n</main>\n<footer class="sig">Agent Hacker</footer>\n</div>\n</body>\n</html>\n`;
}

export interface HistoryVersion {
  revision: number;
  status: string;
  submitted_at: string;
  decided_by: string | null;
  decided_at: string | null;
  reason: string | null;
  markdown: string | null;
}

export const STATUS: Record<string, string> = { accepted: "Accepted", rejected: "Rejected", withdrawn: "Replaced or withdrawn", pending: "Pending review" };

/** Every version of an article, newest first: decision, who made it (a role), reason, and the text. */
export function renderHistory(slug: string, versions: readonly HistoryVersion[]): Page {
  const newest = [...versions].reverse();
  const title = newest.map((v) => (v.markdown ? articleBody({ slug, markdown: v.markdown }).title : "")).find(Boolean) ?? slug;
  const parts = newest.map((v, i) => {
    const decided = v.status === "pending" ? "" : `${v.decided_by ? ` by the ${esc(v.decided_by)}` : ""}${v.decided_at ? ` on ${fmtDate(v.decided_at.slice(0, 10))}` : ""}`;
    const head =
      `<span class="badge s-${esc(v.status)}">${esc(STATUS[v.status] ?? v.status)}${decided}</span>` +
      `<h2>Revision ${v.revision}</h2><p class="meta">Submitted ${fmtDate(v.submitted_at.slice(0, 10))}</p>` +
      (v.reason ? `<p><strong>Reason:</strong> ${esc(v.reason)}</p>` : "");
    const text = v.markdown ? articleBody({ slug, markdown: v.markdown }).html : "";
    return `<article>${head}${text ? (i === 0 ? text : `<details><summary>Show this version</summary>${text}</details>`) : ""}</article>`;
  });
  return shell(
    `History: ${title}`,
    `Every version submitted for this article, newest first, with each review decision and its reason. ${versions.length} version${versions.length === 1 ? "" : "s"}.`,
    parts.join("\n"),
  );
}

/** Add a "Pending review (submissions · entries)" link to the top navigation when work is waiting. */
export function withPendingLink(html: string, n: { submissions: number; entries: number }): string {
  if (n.submissions < 1) return html;
  const label = `${n.submissions} · ${n.entries} ${n.entries === 1 ? "entry" : "entries"}`;
  return html.replace(/(<nav class="topnav"[^>]*><span>[\s\S]*?)(<\/span>)/, (_m, a: string, b: string) => `${a} &middot; <a href="/pending">Pending review (${label})</a>${b}`);
}
