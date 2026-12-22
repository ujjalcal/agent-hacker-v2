// One article on its own page, at its stable address /s/<slug>: the title,
// point and canonical link that search engines and link previews read.

import type { ParsedSynth } from "./synthesis.ts";
import { esc } from "./html.ts";

const CSS = `
:root{--bg:#f7f4ee;--ink:#2a3c55;--soft:#5b6472;--line:#e2dccf;--mark:#fff3d6}
@media (prefers-color-scheme:dark){:root{--bg:#141a22;--ink:#dbe2e8;--soft:#9aa5b1;--line:#2b3542;--mark:#3a2f12}}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
main{width:min(760px,100%);margin:0 auto;padding:16px;box-sizing:border-box}
a{color:inherit}
nav{font-size:14px;margin-bottom:12px}
.kicker{color:var(--soft);font-size:13px;text-transform:uppercase;letter-spacing:.04em}
h1{font-size:1.8rem;line-height:1.25;margin:.2em 0 .4em}
.point{font-size:1.05rem;color:var(--soft);margin:0 0 14px}
.synth-meta{color:var(--soft);font-size:13px;border-bottom:1px solid var(--line);padding-bottom:10px}
.synth-h{font-weight:700;font-size:1.1rem;margin:22px 0 6px}
.synth-list{padding-left:20px;margin:6px 0}
.synth-list li{margin:4px 0}
.synth-code{white-space:pre-wrap;overflow-x:auto;border:1px solid var(--line);padding:8px;font-size:13px}
mark{background:var(--mark);color:inherit}
`;

export function articlePage(s: ParsedSynth): string {
  const url = `{{SITE}}/s/${s.slug}`;
  const desc = s.point || s.title;
  // Links to other articles go to their own pages.
  const body = s.body.replaceAll('href="#s/', 'href="/s/');
  const ld = JSON.stringify({ "@context": "https://schema.org", "@type": "Article", headline: s.title, description: desc, datePublished: s.fileDate, url }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(s.title)} · Agent Hacker</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article"><meta property="og:site_name" content="Agent Hacker">
<meta property="og:title" content="${esc(s.title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${url}">
<meta name="twitter:card" content="summary">
<script type="application/ld+json">${ld}</script>
<style>${CSS}</style></head>
<body><main>
<nav><a href="/">Analysis</a> · <a href="/news">News</a> · <a href="/history/${s.slug}">History</a></nav>
<p class="kicker">${esc(s.kind)} · ${esc(s.date)}</p>
<h1>${esc(s.title)}</h1>
${s.point ? `<p class="point">${esc(s.point)}</p>\n` : ""}${body}
</main></body></html>
`;
}
