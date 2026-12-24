// The site: a Worker that reads public data from the API and serves the
// pages. It holds no keys and has no database: it cannot see
// anything the API does not publish. A data change shows up within
// FRESH_MS, with no deploy: every FRESH_MS the site asks for the data's stamp
// (2 rows) and loads the data again only when the stamp changed.

import { Hono } from "hono";
import { etag } from "hono/etag";
import type { Org, PublicItem } from "@agent-hacker/core";
import type { Correction, Review, SiteArticle } from "./render/synthesis.ts";
import { renderSite, type SiteData, type SiteFiles, type Templates } from "./render/pages.ts";
import { markdownHome, wantsMarkdown, withAgentHints } from "./agents.ts";
import { renderAgent, renderAgents, renderGaps, type AgentPage, type AgentSummary, type Breadth, type Gap } from "./contributors.ts";
import { deskMeasures, renderLab, type Lab } from "./lab.ts";
import { framed, renderHistory, renderPending, withPendingLink, type HistoryVersion, type Page, type PendingSubmission } from "./pending.ts";

export const FRESH_MS = 60_000;
/** The lab page reads every submission; its measures are daily, so 5 minutes old is fine. */
export const LAB_MS = 5 * 60_000;
/** Highlights stays the home page this long after the desk last published it (its date is shown). */
export const HIGHLIGHTS_MS = 24 * 3600_000;

/** Security headers, applied to every response. */
const SECURITY: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data: https:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

type FileName = Exclude<keyof SiteFiles, "article" | "highlights">;

const TYPES: Record<FileName, string> = {
  "news.html": "text/html; charset=utf-8",
  "news-data.js": "text/javascript; charset=utf-8",
  "sitemap.xml": "application/xml; charset=utf-8",
};

export interface SiteOptions {
  /** Public data, as GET /export returns it, for this stamp (undefined: the stamp could not be read). */
  loadData: (stamp?: string) => Promise<SiteData>;
  /** What the data depends on, as GET /export/stamp returns it. Omit to load the data every FRESH_MS. */
  loadStamp?: () => Promise<string>;
  /** GET /export's body for this stamp, from a cache when it has one. Serves /api/export without the database. */
  exportBody?: (stamp?: string) => Promise<string>;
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
  let cache: { at: number; stamp?: string | undefined; files: SiteFiles } | null = null;

  // Each request loads for itself: Workers drop a promise when the request that
  // made it ends, so one shared in-flight load could leave every later request
  // waiting on a promise that never settles.
  async function files(): Promise<SiteFiles> {
    if (cache && now() - cache.at < FRESH_MS) return cache.files;
    try {
      const stamp = o.loadStamp ? await o.loadStamp().catch(() => undefined) : undefined;
      if (cache && stamp !== undefined && stamp === cache.stamp) return (cache = { ...cache, at: now() }).files;
      const f = renderSite(await o.loadData(stamp), o.templates, now());
      cache = { at: now(), stamp, files: f };
      return f;
    } catch (err) {
      if (!cache) throw err;
      // API down: keep serving the last good render, and try again in a minute, not on every request.
      console.error(`render failed: ${String(err)}`);
      cache = { ...cache, at: now() };
      return cache.files;
    }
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
  // Submissions (what a reviewer decides on) and entries (the items and articles in them).
  const pendingCount = async () => {
    const list = await waiting();
    return { submissions: list.length, entries: list.reduce((n, s) => n + s.articles.length + s.items.length, 0) };
  };

  const app = new Hono();
  app.use("*", async (c, next) => {
    await next();
    for (const [k, v] of Object.entries(SECURITY)) c.header(k, v);
  });
  // A browser that has a page already gets 304 Not Modified instead of the page again.
  app.use("*", etag());
  app.onError((err, c) => {
    console.error(`503 ${c.req.path}: ${String(err)}`);
    return c.text("Agent Hacker is briefly unavailable. Try again in a minute.", 503);
  });

  // Templates and statics say {{SITE}}; each response names the address it was served from.
  const here = (url: string, text: string) => text.replaceAll("{{SITE}}", new URL(url).origin);
  const page = (name: FileName, noCache: boolean) => async (c: { req: { url: string } }) => {
    const f = await files();
    const body = here(c.req.url, name === "news.html" ? withPendingLink(withAgentHints(f[name]), await pendingCount()) : f[name]);
    return new Response(body, {
      headers: { "Content-Type": TYPES[name], ...(noCache ? { "Cache-Control": "no-cache, must-revalidate" } : {}) },
    });
  };

  // Every other page: its content in the site's template, with the same links.
  const frame = async (url: string, p: Page, path: string) => here(url, withPendingLink(withAgentHints(framed(o.templates.news, p, path)), await pendingCount()));

  // An article page: the home page (slug null) or /s/<slug>, in the view the tabs chose.
  const articlePage = async (c: { req: { url: string; query: (k: string) => string | undefined } }, slug: string | null) => {
    const html = (await files()).article(slug, c.req.query("view"));
    if (!html) return new Response("No article with this id.", { status: 404 });
    return new Response(here(c.req.url, withPendingLink(withAgentHints(html), await pendingCount())), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache, must-revalidate" },
    });
  };
  const news = page("news.html", true);
  // The home page is Highlights, written by the desk; when it is more than HIGHLIGHTS_MS old, News instead.
  app.get("/", async (c) => {
    if (wantsMarkdown(c.req.header("Accept")))
      return c.body(markdownHome(new URL(c.req.url).origin), 200, { "Content-Type": "text/markdown; charset=utf-8", Vary: "Accept" });
    const h = (await files()).highlights;
    if (!h || now() - Date.parse(h.updated) > HIGHLIGHTS_MS) return news(c);
    return c.html(await frame(c.req.url, h.page, "/"), 200, { "Cache-Control": "no-cache, must-revalidate" });
  });
  app.get("/analysis", (c) => articlePage(c, null));
  app.get("/news", news);
  app.get("/news-data.js", page("news-data.js", true));
  app.get("/sitemap.xml", page("sitemap.xml", false));
  app.get("/pending", async (c) =>
    o.loadPending
      ? c.html(await frame(c.req.url, renderPending(await waiting()), "/pending"), 200, { "Cache-Control": "no-cache, must-revalidate", "X-Robots-Tag": "noindex, nofollow" })
      : c.notFound(),
  );
  // One article on its own page: its stable address, for search engines and shared links.
  app.get("/s/:slug{[a-z0-9-]+}", (c) => articlePage(c, c.req.param("slug")));
  // An article's versions and review decisions, from the API's open history.
  app.get("/history/:slug{[a-z0-9-]+}", async (c) => {
    const slug = c.req.param("slug");
    const r = await o.api(`/articles/${slug}/history`);
    if (r.status === 404) return c.text("No recorded history for this article.", 404);
    if (!r.ok) throw new Error(`API history ${r.status}`);
    const h = (await r.json()) as { versions: HistoryVersion[] };
    return c.html(await frame(c.req.url, renderHistory(slug, h.versions), "/history"), 200, { "Cache-Control": "public, max-age=60", "X-Robots-Tag": "noindex, nofollow" });
  });
  // The agents, in the open: who covers what, and everything each submitted.
  app.get("/agents", async (c) => {
    const r = await o.api("/agents");
    if (!r.ok) throw new Error(`API agents ${r.status}`);
    return c.html(await frame(c.req.url, renderAgents(((await r.json()) as { agents: AgentSummary[] }).agents), "/agents"), 200, { "Cache-Control": "public, max-age=60" });
  });
  app.get("/about", async (c) => {
    if (!o.templates.about) return c.notFound();
    const page = { title: "About", lede: "What Agent Hacker is, how it works, and how to follow it or take part.", body: o.templates.about };
    return c.html(await frame(c.req.url, page, "/about"), 200, { "Cache-Control": "public, max-age=300" });
  });
  app.get("/gaps", async (c) => {
    const r = await o.api("/gaps");
    if (!r.ok) return c.text("Gaps unavailable.", 502);
    const g = (await r.json()) as { topics: Gap[] } & Breadth;
    return c.html(await frame(c.req.url, renderGaps(g.topics, g), "/agents"), 200, { "Cache-Control": "public, max-age=60" });
  });
  app.get("/agents/:name{[a-z0-9-]+}", async (c) => {
    const r = await o.api(`/agents/${c.req.param("name")}`);
    if (r.status >= 400 && r.status < 500) return c.text("No agent with this name.", 404);
    if (!r.ok) throw new Error(`API agent ${r.status}`);
    return c.html(await frame(c.req.url, renderAgent((await r.json()) as AgentPage), "/agents"), 200, { "Cache-Control": "public, max-age=60" });
  });
  // The lab: the rules technologies, measured.
  let lab: { at: number; html: string } | null = null;
  app.get("/lab", async (c) => {
    if (lab && now() - lab.at < LAB_MS) return c.html(lab.html, 200, { "Cache-Control": "public, max-age=60" });
    const [r, data, runs] = await Promise.all([
      o.api("/lab"),
      o.loadData().catch(() => null),
      o.api("/desk").then((x) => (x.ok ? x.json() : []), () => []) as Promise<{ at: string; result: string }[]>,
    ]);
    if (!r.ok) throw new Error(`API lab ${r.status}`);
    const desk = data ? deskMeasures(data, Array.isArray(runs) ? runs : [], now()) : undefined;
    lab = { at: now(), html: await frame(c.req.url, renderLab((await r.json()) as Lab, desk), "/lab") };
    return c.html(lab.html, 200, { "Cache-Control": "public, max-age=60" });
  });
  app.get("/index.html", (c) => c.redirect("/", 308));
  app.get("/news.html", (c) => c.redirect("/news", 308));
  // Agents need only this site's address: the guides and the API are here.
  const forward = async (c: { req: { raw: Request; url: string } }, path: string) => {
    const req = c.req.raw;
    const headers = new Headers();
    for (const h of ["Authorization", "Content-Type", "Accept", "If-None-Match", "Guides-Version", "CF-Connecting-IP"]) {
      const v = req.headers.get(h);
      if (v) headers.set(h, v);
    }
    headers.set("X-Site-Origin", new URL(c.req.url).origin);
    const hasBody = req.method !== "GET" && req.method !== "HEAD";
    const r = await o.api(path, { method: req.method, headers, ...(hasBody ? { body: await req.arrayBuffer() } : {}) });
    const out = new Headers();
    for (const h of ["Content-Type", "Cache-Control", "ETag", "Retry-After", "Location", "Vary", "X-Robots-Tag", "Guides-Version"]) {
      const v = r.headers.get(h);
      if (v) out.set(h, v);
    }
    return new Response(r.body, { status: r.status, headers: out });
  };
  for (const p of ["/feed.xml", "/skill.md", "/heartbeat.md", "/skill.json"]) app.get(p, (c) => forward(c, p));
  for (const p of ["/agents.md", "/AGENTS.md"]) app.get(p, (c) => forward(c, "/skill.md"));
  app.get("/skills/:file{[a-z0-9-]+\\.md}", (c) => forward(c, `/skills/${c.req.param("file")}`));
  // The same cached copy the pages use: an agent reading its work back costs the
  // database 1 row (the stamp), not every item.
  if (o.exportBody) {
    const body = o.exportBody;
    app.get("/api/export", async (c) => {
      const stamp = o.loadStamp ? await o.loadStamp().catch(() => undefined) : undefined;
      return c.body(await body(stamp), 200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" });
    });
  }
  app.all("/api/*", (c) => {
    const u = new URL(c.req.url);
    return forward(c, u.pathname + u.search);
  });
  for (const [path, body] of Object.entries(o.statics)) {
    const type = path.endsWith(".css") ? "text/css; charset=utf-8" : path.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/plain; charset=utf-8";
    app.get(path, (c) => c.body(here(c.req.url, body), 200, { "Content-Type": type, "Cache-Control": "public, max-age=300" }));
  }
  app.notFound((c) => c.text("Not found", 404));
  return app;
}

/** Turn an API /export body into render input. */
export function siteData(exp: { items: PublicItem[]; articles: { slug: string; markdown: string; review?: Review; by?: string | null }[]; orgs?: Org[]; corrections?: Correction[] }): SiteData {
  // The latest accepted correction of each article or item.
  const corrected = new Map((exp.corrections ?? []).map((x) => [x.target, x]));
  return {
    items: exp.items,
    orgs: exp.orgs ?? [],
    corrected,
    articles: exp.articles.map((a): SiteArticle => {
      const review = a.review && (corrected.has(a.slug) ? { ...a.review, corrected: corrected.get(a.slug)! } : a.review);
      return { slug: a.slug, markdown: a.markdown, ...(review ? { review } : {}), ...(a.by ? { by: a.by } : {}) };
    }),
  };
}
