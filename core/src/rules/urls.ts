// URL normalisation: the form an item URL is filed under, and the key an
// article link is matched to an item by.

const TRACKING = new Set(["scid", "ref", "fbclid", "gclid", "mc_cid", "mc_eid"]);

/** Canonical form an item URL is filed under: https, no tracking, arXiv abs pages. */
export function cleanUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return raw.trim();
  }
  const arxiv = /^\/(?:abs|html|pdf)\/(.+?)(?:v\d+)?(?:\.pdf)?\/?$/.exec(u.pathname);
  if ((u.hostname === "arxiv.org" || u.hostname.endsWith(".arxiv.org")) && arxiv) return `https://arxiv.org/abs/${arxiv[1]}`;
  // Keep the query as written (no re-encoding); drop tracking parameters.
  const keep = u.search.slice(1).split("&").filter((seg) => {
    const k = seg.split("=", 1)[0] ?? "";
    return seg && !k.startsWith("utm_") && !TRACKING.has(k);
  });
  return `https://${u.host}${u.pathname}${keep.length ? "?" + keep.join("&") : ""}`;
}

/** Key an article link is matched to an item by. */
export function cleanLink(u: string): string {
  return u
    .replace(/arxiv\.org\/(?:html|pdf)\//g, "arxiv.org/abs/")
    .replace(/(arxiv\.org\/abs\/[\w.]+)v\d+$/, "$1");
}
