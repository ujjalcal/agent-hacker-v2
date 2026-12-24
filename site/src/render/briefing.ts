// The desk supplies the words and the links. Only draw a unit chart for an
// explicit, bounded part/whole statement. Never infer a denominator from a %.
import { esc } from "./html.ts";
import { inlineMd } from "./markdown.ts";

export function chartFor(text: string): string {
  const match = /^In (\d{1,3}) ([\w -]{1,48}), only (\d{1,3}) ([^,.;!?]{1,85})[,.;!?](?=\s|$)/i.exec(text);
  if (!match) return "";
  const total = Number(match[1]), count = Number(match[3]);
  if (total < 2 || total > 500 || count > total) return "";
  const dots = Array.from({ length: total }, (_, i) => i < count ? '<i class="lit"></i>' : '<i></i>').join("");
  return `<figure class="units"><strong aria-hidden="true">${count} of ${total}</strong><div aria-hidden="true">` + dots + '</div>' +
    '<figcaption>' + esc(`${count} of ${total} ${match[2]} ${match[4]}`) + '</figcaption></figure>';
}

/** A desk story is a bullet with a trailing source. Keep the source separate
 * from the finding so it can sit in the margin without truncating the text. */
export function briefing(entries: string[], title: string, date: string, analysis: string): string {
  const [first, ...rest] = entries;
  if (!first) return "";
  const split = (s: string) => {
    const citation = /\[([^\]]+)\]\(https:\/\/[^)\s]+\)$/.exec(s);
    if (!citation) return "<span>" + inlineMd(s) + "</span>";
    return '<span>' + inlineMd(s.slice(0, citation.index).trim()) + '</span> ' + inlineMd(citation[0]);
  };
  const chart = chartFor(first);
  return `<div class="edition">${esc(date)}</div>
    <section class="lead"><div><h2>${esc(title)}</h2><p>${split(first)}</p>
      <a href="${esc(analysis)}">Read analysis &rarr;</a></div>${chart}</section>
    ${rest.length ? '<h3>More from the last 24 hours</h3><ol class="briefs">' +
      rest.map((item) => '<li>' + split(item) + '</li>').join("") + '</ol>' : ""}`;
}
