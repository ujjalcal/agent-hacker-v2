// Inline markdown and the HTML sanitizer, ported from v1 build.py.

import { esc } from "./py.ts";

/** build.py clean_url (link cleaning for rendered bodies). */
export function cleanUrl(u: string): string {
  u = u.replace(/http:\/\/arxiv\.org\//g, "https://arxiv.org/").replace(/http:\/\/fanpu\.io\//g, "https://fanpu.io/");
  const q = u.indexOf("?");
  if (q >= 0) {
    const base = u.slice(0, q);
    const keep = u.slice(q + 1).replace(/&amp;/g, "&").split("&").filter((p) => !/^(utm_|scid=|ref=)/.test(p));
    u = base + (keep.length ? "?" + keep.join("&") : "");
  }
  return u;
}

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
        out.push(`<a href="${esc(cleanUrl(m[2]!))}" target="_blank" rel="noopener">${inlineMd(m[1]!)}</a>`);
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

// --- sanitizer: allowlisted tags and attributes, https links only ---
const ALLOWED_TAGS = new Set(["p", "ul", "li", "a", "strong", "em", "mark", "br", "div", "svg", "line", "rect", "text", "path", "marker", "defs"]);
const ALLOWED_CLASSES = new Set([
  "synth-meta", "synth-list", "intro-list", "notes-list", "verdict-list", "synth-h", "synth-p", "seq-diagram",
  "seq-actor", "seq-life", "seq-msg", "seq-reply", "seq-label", "seq-actor-label", "seq-note", "seq-note-label",
  "seq-arrow", "seq-frame", "seq-frame-label",
]);
const SVG_ATTRS = new Set(["viewbox", "role", "aria-label", "x", "y", "x1", "y1", "x2", "y2", "width", "height", "rx", "d", "id",
  "markerwidth", "markerheight", "refx", "refy", "orient", "marker-end", "text-anchor"]);
const CASED: Record<string, string> = { viewbox: "viewBox", markerwidth: "markerWidth", markerheight: "markerHeight", refx: "refX", refy: "refY" };
const SVGISH = new Set(["div", "svg", "line", "rect", "text", "path", "marker", "defs"]);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
function unescape(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z]+);/g, (m, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? m;
  });
}

const classes = (v: string | undefined) => (v ?? "").split(/\s+/).filter((c) => ALLOWED_CLASSES.has(c)).join(" ");

function startTag(tag: string, attrs: [string, string][]): string {
  if (!ALLOWED_TAGS.has(tag)) return "";
  const a = new Map(attrs);
  if (tag === "a") {
    const href = a.get("href") ?? "";
    if (/^#s\/[a-z0-9-]+$/.test(href)) return `<a href="${href}" class="synth-link">`;
    if (/^\/news\?s=[a-z0-9-]+$/.test(href)) return `<a href="${href}">`;
    if (/^\/history\/[a-z0-9-]+$/.test(href)) return `<a href="${href}" class="review-link">`;
    if (!href.startsWith("https://")) return "";
    return `<a href="${esc(href)}" target="_blank" rel="noopener">`;
  }
  if (tag === "br") return "<br>";
  const cls = classes(a.get("class"));
  if (SVGISH.has(tag)) {
    let out = cls ? ` class="${cls}"` : "";
    for (const [k, v] of a) {
      if (SVG_ATTRS.has(k) && /^[A-Za-z0-9 .,_#()/-]+$/.test(v)) out += ` ${CASED[k] ?? k}="${esc(v)}"`;
    }
    return `<${tag}${out}>`;
  }
  return cls ? `<${tag} class="${cls}">` : `<${tag}>`;
}

const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s=>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/y;
const ATTR = /([^\s=>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

/**
 * build.py sanitize. The input is HTML the renderer itself produced; this
 * is the same allowlist pass v1 runs, so anything outside it is dropped.
 */
export function sanitize(body: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < body.length) {
    const lt = body.indexOf("<", i);
    const end = lt < 0 ? body.length : lt;
    if (end > i) out.push(esc(unescape(body.slice(i, end)), false));
    if (lt < 0) break;
    TAG.lastIndex = lt;
    const m = TAG.exec(body);
    if (!m) {
      out.push("&lt;");
      i = lt + 1;
      continue;
    }
    const tag = m[2]!.toLowerCase();
    if (m[1]) {
      if (ALLOWED_TAGS.has(tag) && tag !== "br") out.push(`</${tag}>`);
    } else {
      const attrs: [string, string][] = [...m[3]!.matchAll(ATTR)].map((x) => [x[1]!.toLowerCase(), unescape(x[2] ?? x[3] ?? x[4] ?? "")]);
      out.push(startTag(tag, attrs));
    }
    i = lt + m[0].length;
  }
  return out.join("");
}
