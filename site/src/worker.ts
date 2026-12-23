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

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    site ??= createSite({
      api: (path, init) => (env.API ? env.API.fetch(`https://api${path}`, init) : fetch(`${env.API_URL}${path}`, init)),
      loadData: async () => {
        const r = env.API ? await env.API.fetch("https://api/export") : await fetch(`${env.API_URL}/export`);
        if (!r.ok) throw new Error(`API /export ${r.status}`);
        return siteData(await r.json());
      },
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
