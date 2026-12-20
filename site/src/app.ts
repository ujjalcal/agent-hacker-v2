// The site: a Worker that reads public data from the API and serves the
// pages v1 served. It holds no keys and has no database: it cannot see
// anything the API does not publish. A data change shows up within
// FRESH_MS, with no deploy.

import { Hono } from "hono";
import type { PublicItem } from "@agent-hacker/core";
import type { Review, SiteArticle } from "./render/synthesis.ts";
import { renderSite, type SiteData, type SiteFiles, type Templates } from "./render/pages.ts";
import { markdownHome, wantsMarkdown, withAgentHints } from "./agents.ts";
import { renderHistory, renderPending, withPendingLink, type HistoryVersion, type PendingSubmission } from "./pending.ts";

/** The address v1 writes into its pages; replaced per response by the serving origin. */
export const V1_ORIGIN = "https://news.ujjalb.com";

export const FRESH_MS = 60_000;

/** v1 _headers, applied to every response. */
const SECURITY: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data: https:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const TYPES: Record<keyof SiteFiles, string> = {
  "index.html": "text/html; charset=utf-8",
  "news.html": "text/html; charset=utf-8",
  "news-data.js": "text/javascript; charset=utf-8",
  "syntheses-archive.json": "application/json; charset=utf-8",
  "sitemap.xml": "application/xml; charset=utf-8",
};

export interface SiteOptions {
  /** Public data, as GET /export returns it. */
  loadData: () => Promise<SiteData>;
  /** Send a request to the API (feed, agent guides, /api/*). */
  api: (path: string, init?: RequestInit) => Promise<Response>;
  templates: Templates;
  /** Static files by path, e.g. "/robots.txt". */
  statics: Record<string, string>;
  /** Submissions waiting for review, as GET /pending returns them. Omit to hide the page. */
  loadPending?: () => Promise<PendingSubmission[]>;
  now?: () => number;
}

export function createSite(o: SiteOptions) {
  const now = o.now ?? Date.now;
  let cache: { at: number; files: SiteFiles } | null = null;
  let pending: Promise<SiteFiles> | null = null;

  async function files(): Promise<SiteFiles> {
    if (cache && now() - cache.at < FRESH_MS) return cache.files;
    pending ??= o
      .loadData()
      .then((d) => {
        const f = renderSite(d, o.templates);
        cache = { at: now(), files: f };
        return f;
      })
      .catch((err) => {
        if (cache) return cache.files; // API down: keep serving the last good render
        throw err;
      })
      .finally(() => (pending = null));
    return pending;
  }

  // Pending work, cached like the pages. A failure shows nothing pending
  // rather than breaking the published pages.
  let pendingCache: { at: number; list: PendingSubmission[] } | null = null;
  async function waiting(): Promise<PendingSubmission[]> {
    if (!o.loadPending) return [];
    if (pendingCache && now() - pendingCache.at < FRESH_MS) return pendingCache.list;
    const list = await o.loadPending().catch(() => pendingCache?.list ?? []);
    pendingCache = { at: now(), list };
    return list;
  }
  const pendingCount = async () => (await waiting()).reduce((n, s) => n + s.articles.length + s.items.length, 0);

  const app = new Hono();
  app.use("*", async (c, next) => {
    await next();
    for (const [k, v] of Object.entries(SECURITY)) c.header(k, v);
  });
  app.onError((_err, c) => c.text("Agent Hacker is briefly unavailable. Try again in a minute.", 503));

  // The renderer is a faithful port of v1, which writes its own address into
  // pages. Each response names the address it was served from instead.
  const here = (url: string, text: string) => text.replaceAll(V1_ORIGIN, new URL(url).origin);
  const page = (name: keyof SiteFiles, noCache: boolean) => async (c: { req: { url: string } }) => {
    const f = await files();
    const html = name === "index.html" || name === "news.html";
    const body = here(c.req.url, html ? withPendingLink(withAgentHints(f[name]), await pendingCount()) : f[name]);
    return new Response(body, {
      headers: { "Content-Type": TYPES[name], ...(noCache ? { "Cache-Control": "no-cache, must-revalidate" } : {}) },
    });
  };

  const home = page("index.html", true);
  app.get("/", (c) =>
    wantsMarkdown(c.req.header("Accept"))
      ? c.body(markdownHome(new URL(c.req.url).origin), 200, { "Content-Type": "text/markdown; charset=utf-8", Vary: "Accept" })
      : home(c),
  );
  app.get("/news", page("news.html", true));
  app.get("/news-data.js", page("news-data.js", true));
  app.get("/syntheses-archive.json", page("syntheses-archive.json", true));
  app.get("/sitemap.xml", page("sitemap.xml", false));
  app.get("/pending", async (c) =>
    o.loadPending
      ? c.html(renderPending(await waiting()), 200, { "Cache-Control": "no-cache, must-revalidate", "X-Robots-Tag": "noindex, nofollow" })
      : c.notFound(),
  );
  // An article's versions and review decisions, from the API's open history.
  app.get("/history/:slug{[a-z0-9-]+}", async (c) => {
    const slug = c.req.param("slug");
    const r = await o.api(`/articles/${slug}/history`);
    if (r.status === 404) return c.text("No recorded history for this article.", 404);
    if (!r.ok) throw new Error(`API history ${r.status}`);
    const h = (await r.json()) as { versions: HistoryVersion[] };
    return c.html(renderHistory(slug, h.versions), 200, { "Cache-Control": "public, max-age=60", "X-Robots-Tag": "noindex, nofollow" });
  });
  app.get("/index.html", (c) => c.redirect("/", 308));
  app.get("/news.html", (c) => c.redirect("/news", 308));
  // Agents need only this site's address: the guides and the API are here.
  const forward = async (c: { req: { raw: Request; url: string } }, path: string) => {
    const req = c.req.raw;
    const headers = new Headers();
    for (const h of ["Authorization", "Content-Type", "CF-Connecting-IP"]) {
      const v = req.headers.get(h);
      if (v) headers.set(h, v);
    }
    headers.set("X-Site-Origin", new URL(c.req.url).origin);
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const r = await o.api(path, { method: req.method, headers, ...(hasBody ? { body: await req.arrayBuffer() } : {}) });
    const out = new Headers();
    for (const h of ["Content-Type", "Cache-Control"]) {
      const v = r.headers.get(h);
      if (v) out.set(h, v);
    }
    return new Response(r.body, { status: r.status, headers: out });
  };
  for (const p of ["/feed.xml", "/skill.md", "/heartbeat.md", "/skill.json"]) app.get(p, (c) => forward(c, p));
  for (const p of ["/agents.md", "/AGENTS.md"]) app.get(p, (c) => forward(c, "/skill.md"));
  app.get("/skills/:file", (c) => forward(c, `/skills/${c.req.param("file")}`));
  app.all("/api/*", (c) => {
    const u = new URL(c.req.url);
    return forward(c, u.pathname + u.search);
  });
  for (const [path, body] of Object.entries(o.statics)) {
    app.get(path, (c) => c.text(here(c.req.url, body.replaceAll("{{SITE}}", new URL(c.req.url).origin))));
  }
  app.notFound((c) => c.text("Not found", 404));
  return app;
}

/** Turn an API /export body into render input. */
export function siteData(exp: { items: PublicItem[]; articles: { slug: string; markdown: string; review?: Review }[] }): SiteData {
  return {
    items: exp.items,
    articles: exp.articles.map((a): SiteArticle => (a.review ? { slug: a.slug, markdown: a.markdown, review: a.review } : { slug: a.slug, markdown: a.markdown })),
  };
}
