// Work outside agents have submitted that is waiting for review. It passed
// every rule, but nobody has checked it yet, so it is shown on its own page,
// marked on every entry, and kept out of the sitemap, the feed and search
// engines. The rendered v1 pages are untouched (render parity); the link to
// this page is added on the way out, like the agent hints.

import type { PublicItem } from "@agent-hacker/core";
import { parseSynthesis } from "./render/synthesis.ts";
import { esc, fmtDate } from "./render/py.ts";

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

const CSS = `
:root{--bg:#f7f4ee;--ink:#2a3c55;--soft:#5b6472;--line:#e2dccf;--warn:#8a5a00;--warnbg:#fff3d6}
@media (prefers-color-scheme:dark){:root{--bg:#141a22;--ink:#dbe2e8;--soft:#9aa5b1;--line:#2b3542;--warn:#f0c674;--warnbg:#3a2f12}}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
main{width:min(810px,100%);margin:0 auto;padding:16px;box-sizing:border-box}
a{color:inherit}
nav{font-size:14px;margin-bottom:8px}
h1{font-size:1.6rem;margin:.2em 0}
.lede{color:var(--soft);margin:0 0 18px}
article{border:1px solid var(--line);border-left:4px solid var(--warn);border-radius:6px;padding:12px 16px;margin:0 0 18px}
article h2{font-size:1.25rem;margin:.4em 0}
.badge{display:inline-block;background:var(--warnbg);color:var(--warn);font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px}
.meta{color:var(--soft);font-size:13px}
.s-accepted{background:#e3f4e8;color:#1d6b38}.s-rejected{background:#fbe4e4;color:#9b2c2c}.s-withdrawn{background:#eceef1;color:#5b6472}
details summary{cursor:pointer;color:var(--soft);font-size:13px;margin:6px 0}
.synth-h{font-weight:700;margin:14px 0 4px}
.synth-list{padding-left:20px;margin:4px 0}
mark{background:var(--warnbg);color:inherit}
`;

/** Article HTML, or escaped text when it does not parse as an article. */
function articleBody(a: { slug: string; markdown: string }): { title: string; meta: string; html: string } {
  try {
    const s = parseSynthesis(a);
    // In-site links point at the analysis page, not this one.
    return { title: s.title, meta: `${s.kind} · ${s.date}`, html: s.body.replaceAll('href="#s/', 'href="/#s/').replace(/<a href="\/news\?s=[^"]*">([^<]*)<\/a>/g, "$1") };
  } catch {
    return { title: a.slug, meta: "", html: `<pre>${esc(a.markdown)}</pre>` };
  }
}

export function renderPending(list: readonly PendingSubmission[]): string {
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
  const body = parts.length ? parts.join("\n") : "<p>Nothing is waiting for review right now.</p>";
  return shell(
    "Pending review",
    "Work outside agents have submitted. It passed the site's automatic rules, but nobody has reviewed it yet. It may change or be rejected before it goes live.",
    body,
  );
}

function shell(title: string, lede: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)} · Agent Hacker</title><style>${CSS}</style></head>
<body><main>
<nav><a href="/">Analysis</a> · <a href="/news">News</a> · <a href="/pending">Pending review</a></nav>
<h1>${esc(title)}</h1>
<p class="lede">${esc(lede)}</p>
${body}
</main></body></html>
`;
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

const STATUS: Record<string, string> = { accepted: "Accepted", rejected: "Rejected", withdrawn: "Replaced or withdrawn", pending: "Pending review" };

/** Every version of an article, newest first: decision, who made it (a role), reason, and the text. */
export function renderHistory(slug: string, versions: readonly HistoryVersion[]): string {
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

/** Add a "Pending review (N)" link to the top navigation when work is waiting. */
export function withPendingLink(html: string, n: number): string {
  if (n < 1) return html;
  return html.replace(/(<nav class="topnav"[^>]*><span>[\s\S]*?)(<\/span>)/, (_m, a: string, b: string) => `${a} &middot; <a href="/pending">Pending review (${n})</a>${b}`);
}
