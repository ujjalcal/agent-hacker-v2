// Inline markdown. Everything it emits is escaped text or a tag it built itself,
// so article bodies need no sanitizer.

import { esc } from "./html.ts";

const LINK = /^\[([^\]]+)\]\((https:\/\/[^)\s]+|#s\/[a-z0-9-]+)\)/;

/** ==mark==, **strong**, *em*, [text](https-url), [title](#s/<id>); rest escaped. */
export function inlineMd(text: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text.startsWith("==", i) && text.indexOf("==", i + 2) >= 0) {
      const j = text.indexOf("==", i + 2);
      out.push("<mark>" + inlineMd(text.slice(i + 2, j)) + "</mark>");
      i = j + 2;
    } else if (text.startsWith("**", i) && text.indexOf("**", i + 2) >= 0) {
      const j = text.indexOf("**", i + 2);
      out.push("<strong>" + inlineMd(text.slice(i + 2, j)) + "</strong>");
      i = j + 2;
    } else if (text[i] === "[") {
      const m = LINK.exec(text.slice(i));
      if (m && m[2]!.startsWith("#s/")) {
        out.push(`<a href="${m[2]}" class="synth-link">${inlineMd(m[1]!)}</a>`);
        i += m[0].length;
      } else if (m) {
        out.push(`<a href="${esc(m[2]!)}" target="_blank" rel="noopener">${inlineMd(m[1]!)}</a>`);
        i += m[0].length;
      } else {
        out.push(esc(text[i]!, false));
        i += 1;
      }
    } else if (text[i] === "*" && text.indexOf("*", i + 1) >= 0) {
      const j = text.indexOf("*", i + 1);
      out.push("<em>" + inlineMd(text.slice(i + 1, j)) + "</em>");
      i = j + 1;
    } else {
      let j = i + 1;
      while (j < text.length && !text.startsWith("==", j) && !text.startsWith("**", j) && text[j] !== "[" && text[j] !== "*") j++;
      out.push(esc(text.slice(i, j), false));
      i = j;
    }
  }
  return out.join("");
}
