// URL normalisation, ported from v1 add_row.py clean_url and check.py
// clean_link.

import { urlparse } from "./py.ts";

const TRACKING = new Set(["scid", "ref", "fbclid", "gclid", "mc_cid", "mc_eid"]);

/** Canonical form an item URL is filed under (v1 add_row.clean_url). */
export function cleanUrl(raw: string): string {
  const u = raw.trim();
  const p = urlparse(u);
  const host = p.hostname ?? "";
  // path without query/fragment, after the netloc
  const afterScheme = u.replace(/^[A-Za-z][A-Za-z0-9+.-]*:/, "");
  let netloc = "";
  let rest = afterScheme;
  if (rest.startsWith("//")) {
    rest = rest.slice(2);
    const end = rest.search(/[/?#]/);
    netloc = end === -1 ? rest : rest.slice(0, end);
    rest = end === -1 ? "" : rest.slice(end);
  }
  const path = rest.split(/[?#]/)[0] ?? "";
  if (host === "arxiv.org" || host.endsWith(".arxiv.org")) {
    const m = /^\/(?:abs|html|pdf)\/(.+?)(?:v\d+)?(?:\.pdf)?\/?$/.exec(path);
    if (m) return `https://arxiv.org/abs/${m[1]}`;
  }
  const keep = p.query
    .split("&")
    .filter((seg) => {
      if (!seg) return false;
      const k = seg.split("=", 1)[0] ?? "";
      return !k.startsWith("utm_") && !TRACKING.has(k);
    });
  return "https://" + netloc + path + (keep.length ? "?" + keep.join("&") : "");
}

/** Key a synthesis link is matched to an item by (v1 check.clean_link). */
export function cleanLink(u: string): string {
  return u
    .replace(/arxiv\.org\/(?:html|pdf)\//g, "arxiv.org/abs/")
    .replace(/(arxiv\.org\/abs\/[\w.]+)v\d+$/, "$1");
}
