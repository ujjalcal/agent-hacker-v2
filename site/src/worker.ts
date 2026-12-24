// Worker entry. Reaches the API through a service binding (no public hop),
// or API_URL when running against a separate API locally.

import { createSite, siteData } from "./app.ts";
import type { PendingSubmission } from "./pending.ts";
import index from "../templates/index.html";
import news from "../templates/news.html";
import about from "../templates/about.html";
import robots from "../static/robots.txt";
import llms from "../static/llms.txt";
import indexNowKey from "../static/f0b0be7dffab4cd4a3c66896a4a66a31.txt";
import css from "../static/site.css";
import siteJs from "../static/site.js";
import newsJs from "../static/news.js";

interface Env {
  API?: Fetcher;
  API_URL?: string;
}

let site: ReturnType<typeof createSite> | null = null;
// The request being served: the site outlives it, its cache writes must not.
let now: ExecutionContext | null = null;

// /export, kept in Cloudflare's cache under its stamp, so a fresh copy of this
// Worker does not read the whole database again; and the last good copy, served
// when the API cannot answer. The key must be on this site's own address:
// Cloudflare's cache does not keep entries under another host.
let KEEP = "";
const shared = () => (caches as unknown as { default: Cache }).default;
const kept = (body: string) => new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=604800" } });

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    now = ctx;
    KEEP = `${new URL(req.url).origin}/_cache/export/`;
    const call = (path: string) => (env.API ? env.API.fetch(`https://api${path}`) : fetch(`${env.API_URL}${path}`));
    const exportBody = async (stamp?: string): Promise<string> => {
      const hit = stamp ? await shared().match(KEEP + stamp) : undefined;
      if (hit) return hit.text();
      const r = await call("/export").catch(() => null);
      if (!r?.ok) {
        const last = await shared().match(`${KEEP}last`);
        if (last) return last.text();
        throw new Error(`API /export ${r?.status ?? "unreachable"}`);
      }
      const body = await r.text();
      now?.waitUntil(Promise.all([...(stamp ? [shared().put(KEEP + stamp, kept(body))] : []), shared().put(`${KEEP}last`, kept(body))]));
      return body;
    };
    site ??= createSite({
      api: (path, init) => (env.API ? env.API.fetch(`https://api${path}`, init) : fetch(`${env.API_URL}${path}`, init)),
      loadStamp: async () => {
        const r = await call("/export/stamp");
        if (!r.ok) throw new Error(`API /export/stamp ${r.status}`);
        return ((await r.json()) as { stamp: string }).stamp;
      },
      exportBody,
      loadData: async (stamp) => siteData(JSON.parse(await exportBody(stamp))),
      loadPending: async () => {
        const r = env.API ? await env.API.fetch("https://api/pending?limit=50") : await fetch(`${env.API_URL}/pending?limit=50`);
        if (!r.ok) throw new Error(`API /pending ${r.status}`);
        return ((await r.json()) as { pending: PendingSubmission[] }).pending;
      },
      templates: { index, news, about },
      statics: {
        "/site.css": css,
        "/site.js": siteJs,
        "/news.js": newsJs,
        "/robots.txt": robots,
        "/llms.txt": llms,
        "/f0b0be7dffab4cd4a3c66896a4a66a31.txt": indexNowKey,
      },
    });
    return site.fetch(req, env, ctx);
  },
};
