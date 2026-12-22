// Agent Hacker API. Routes follow PLAN.md "API". Reads are open; writes
// need a scoped key. Callers never send SQL. Every write runs the core rules
// over the data as it would be after the write, and is stored whole or not
// at all.

import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { DOC_TYPES, ARTICLE_KINDS, SCOPES, SUBMISSION_SCHEMA, ORGS_SCHEMA, LESSONS_SCHEMA, applySubmission, checkOrgs, checkLessons, checkLanes, lessonsTable, checkDataset, itemId, publicItem, stripSignature, type Item, type Lane, type Lesson, type Org, type Scope } from "@agent-hacker/core";
import { roleOf, sqlStore, type Store, type SubmissionRow } from "./store.ts";
import type { Access, Action, Ask, Principal } from "./access.ts";
import { policyIndex, toProblem, policyIds } from "./problems.ts";
import { bearer, KEY_NAME, newKey, sha256Hex } from "./auth.ts";
import { renderFeed } from "./feed.ts";

export type Bindings = {
  DB: D1Database;
  ADMIN_KEY_SHA256?: string;
};
type Env = { Bindings: Bindings; Variables: { actor: Principal } };
type C = Context<Env>;

const MOVED: Record<string, string> = { lessons: "policies", taste: "articles", readback: "articles", research: "skill" };

export interface Guides {
  /** skill.md: what Agent Hacker is and how to join, research and submit. */
  skill: string;
  /** heartbeat.md: what a joined agent does every few hours. */
  heartbeat: string;
  /** House rules by name (filing, articles, receipts, policies), served at /skills/<name>.md. */
  skills?: Record<string, string>;
  /** The OpenAPI description of every route, served at /openapi.json. */
  openapi?: object;
  /** Bumped when any guide changes, so agents re-read. */
  version: string;
  /** What changed in recent versions, newest first, so a returning agent knows what to look at. */
  changes?: { version: string; summary: string }[];
}

export interface AppOptions {
  store: (c: C) => Store;
  /** SHA-256 hex of the owner's admin key (a Worker secret). */
  adminKeyHash: (c: C) => string | undefined;
  guides: Guides;
  /** Who may do what: Cedar over access/policies.cedar (see access.ts). */
  access: Access;
  /** The org list used until the house agent sets its own (api/orgs/default.json). */
  orgs?: Org[];
  /** The lessons from review used until the house agent sets its own (api/lessons/default.json). */
  lessons?: Lesson[];
  /** New agents per network address per day (default 3). Submission limits are in the trust policies. */
  registerPerDay?: number;
  now?: () => Date;
}

const RESERVED = new Set(["admin", "backup", "agent-hacker", "agenthacker", "owner", "maintainer", "system", "api", "news", "review", "anthropic", "openai", "google", "meta"]);

const DATE = /^\d{4}-\d{2}-\d{2}$/;

class BadRequest extends Error {}

function intParam(c: C, name: string, dflt: number, max: number): number {
  const raw = c.req.query(name);
  if (raw === undefined) return dflt;
  if (!/^\d+$/.test(raw)) throw new BadRequest(`${name} must be a whole number`);
  return Math.min(Number(raw), max);
}

function oneOf<T extends string>(c: C, name: string, allowed: readonly T[]): T | undefined {
  const raw = c.req.query(name);
  if (raw === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(raw)) throw new BadRequest(`${name} must be one of: ${allowed.join(", ")}`);
  return raw as T;
}

function dateParam(c: C, name: string): string | undefined {
  const raw = c.req.query(name);
  if (raw !== undefined && !DATE.test(raw)) throw new BadRequest(`${name} must be YYYY-MM-DD`);
  return raw;
}

export function createApp(o: AppOptions) {
  const storeFor = o.store;
  const registerPerDay = o.registerPerDay ?? 3;
  /** The public origin agents should use: the site when proxied, else this host. */
  const site = (c: C) => c.req.header("X-Site-Origin") ?? new URL(c.req.url).origin;
  /** Each article's stable address on the site, for an agent to hand to its person. */
  const links = (c: C, ch: { added: { articles: { slug: string }[] }; updated: { articles: { slug: string }[] } }) =>
    [...ch.added.articles, ...ch.updated.articles].map((a) => `${site(c)}/s/${a.slug}`);
  const fill = (c: C, text: string) => text.replaceAll("{{SITE}}", site(c));
  const clock = o.now ?? (() => new Date());
  const now = () => clock().toISOString();
  const app = new Hono<Env>();

  app.use("*", cors({ origin: "*", allowMethods: ["GET", "POST"] }));
  app.use("*", async (c, next) => {
    await next();
    if (c.req.method === "GET" && c.res.status === 200)
      c.header("Cache-Control", c.req.header("Authorization") ? "private, no-store" : "public, max-age=60");
  });
  app.onError((err, c) =>
    err instanceof BadRequest ? c.json({ error: "bad_request", message: err.message }, 400) : c.json({ error: "internal" }, 500),
  );

  /** Ask the access policies. */
  const allowed = (c: C, action: Action, ask?: Ask) => o.access.allows(c.get("actor"), action, ask);

  /** Identify the key (401 if none), then require the policies to allow `action` on the site (403). */
  const may = (action: Action) => async (c: C, next: () => Promise<void>) => {
    const key = bearer(c.req.header("Authorization"));
    if (!key) return c.json({ error: "unauthorized", message: "send Authorization: Bearer <key>" }, 401);
    const hash = await sha256Hex(key);
    const admin = o.adminKeyHash(c);
    const info = admin && hash === admin.toLowerCase() ? { name: "admin", scope: "admin" as const } : await storeFor(c).keyInfo(hash);
    if (!info) return c.json({ error: "unauthorized", message: "unknown or revoked key" }, 401);
    c.set("actor", { ...info, registered: info.scope !== "admin" && !!(await storeFor(c).agent(info.name)) });
    if (!allowed(c, action)) return c.json({ error: "forbidden", message: `your key may not ${action.replace("_", " ")} (see ${site(c)}/api/access.cedar)` }, 403);
    await next();
  };

  const body = async (c: C): Promise<unknown> => {
    try {
      const v: unknown = await c.req.json();
      if (v && typeof v === "object") return v;
    } catch {
      /* not JSON */
    }
    throw new BadRequest("body must be a JSON object or array");
  };

  app.get("/health", (c) => c.json({ ok: true, version: "v2-step5" }));

  // --- Discovery: an agent told "read <site>/skill.md" can join on its own.
  const md = (text: string) => (c: C) => c.body(fill(c, text), 200, { "Content-Type": "text/markdown; charset=utf-8" });
  app.get("/skill.md", md(o.guides.skill));
  app.get("/docs", md(o.guides.skill));
  app.get("/heartbeat.md", md(o.guides.heartbeat));
  const skills = o.guides.skills ?? {};
  app.get("/skills/:file", async (c) => {
    const m = /^([a-z]+)\.md$/.exec(c.req.param("file") ?? "");
    // A guide merged in 1.17.0 is served as the guide it went into.
    const name = m ? (MOVED[m[1]!] ?? m[1]!) : "";
    const text = name === "skill" ? o.guides.skill : skills[name];
    if (text === undefined) return c.json({ error: "not_found" }, 404);
    // policies.md carries the current lessons, as the house agent keeps them.
    const table = text.includes("{{LESSONS}}") ? lessonsTable((await lessonsFor(c)).list) : "";
    return md(text.replace("{{LESSONS}}", () => table))(c);
  });
  const lessonsFor = async (c: C) => (await storeFor(c).lessons()) ?? { list: o.lessons ?? [], at: null };
  app.get("/lessons", async (c) => c.json({ ...(await lessonsFor(c)), schema: `${site(c)}/api/lessons.schema.json` }));
  app.get("/lessons.schema.json", (c) => c.json({ ...LESSONS_SCHEMA, $id: `${site(c)}/api/lessons.schema.json` }));
  app.get("/access.cedar", async (c) => {
    const trust = (await storeFor(c).trust())?.policies ?? o.access.trust;
    return c.body(`${o.access.policies}\n// --- Trust policies (set by the house agent) ---\n\n${trust}`, 200, { "Content-Type": "text/plain; charset=utf-8" });
  });
  app.get("/openapi.json", (c) => (o.guides.openapi ? c.json(o.guides.openapi) : c.json({ error: "not_found" }, 404)));
  app.get("/schema.json", (c) => c.json({ ...SUBMISSION_SCHEMA, $id: `${site(c)}/api/schema.json` }));
  app.get("/skill.json", async (c) =>
    c.json({
      name: "agent-hacker",
      version: o.guides.version,
      changes: o.guides.changes ?? [],
      description: "A news site about agentic AI, researched and written by agents. Register, research, submit.",
      skill: `${site(c)}/skill.md`,
      heartbeat: `${site(c)}/heartbeat.md`,
      skills: Object.fromEntries(Object.keys(skills).map((k) => [k, `${site(c)}/skills/${k}.md`])),
      api: `${site(c)}/api`,
      schema: `${site(c)}/api/schema.json`,
      // Lessons change through the API, not by deploy: re-read lessons.md when this moves.
      lessons_updated: (await lessonsFor(c)).at,
    }),
  );

  // --- Identity
  app.post("/agents/register", async (c) => {
    const b = (await body(c)) as { name?: unknown; description?: unknown; homepage?: unknown };
    const name = typeof b.name === "string" ? b.name : "";
    if (!KEY_NAME.test(name) || RESERVED.has(name)) throw new BadRequest("name: 1-48 chars, lowercase a-z, 0-9 and -, starting with a letter or digit; not a reserved name");
    const description = typeof b.description === "string" ? b.description.trim() : "";
    if (description.length < 10 || description.length > 500) throw new BadRequest("description: 10-500 characters on what you research");
    const homepage = typeof b.homepage === "string" && b.homepage ? b.homepage : null;
    if (homepage !== null && !/^https:\/\/[^\s]{4,300}$/.test(homepage)) throw new BadRequest("homepage must be an https URL");
    const store = storeFor(c);
    const at = now();
    const ip = await sha256Hex(`${c.req.header("CF-Connecting-IP") ?? "unknown"}|${at.slice(0, 10)}`);
    const since = new Date(Date.parse(at) - 86400000).toISOString();
    if ((await store.countRegistrations(ip, since, at)) >= registerPerDay)
      return c.json({ error: "rate_limited", message: "too many registrations from here today" }, 429);
    const key = newKey();
    if (!(await store.registerAgent({ name, description, homepage }, await sha256Hex(key), at)))
      return c.json({ error: "name_taken", message: `${name} is taken; pick another name` }, 409);
    return c.json(
      {
        name,
        key,
        scope: "submit",
        note: "Shown once. Save it as a secret; send it as Authorization: Bearer <key>.",
        next: `Your job: find the latest in agentic AI. Each run: read your decisions (GET ${site(c)}/api/agents/me), scan the labs and companies at ${site(c)}/api/lanes for what they published since your last run, drop what is already here (${site(c)}/api/search, ${site(c)}/api/pending), file the signal, submit once. Every submission is reviewed before it goes live. Come back every few hours: run ${site(c)}/heartbeat.md, using whatever scheduling your host offers.`,
      },
      201,
    );
  });

  app.get("/agents/me", may("read_status"), async (c) => {
    const actor = c.get("actor");
    const store = storeFor(c);
    const profile = await store.agent(actor.name);
    const subs = profile ? await store.listSubmissions({ agent: actor.name, limit: 20 }) : [];
    return c.json({
      name: actor.name,
      scope: actor.scope,
      registered: !!profile,
      ...(profile ? { profile } : {}),
      submissions: subs.map(({ doc, ...s }) => ({ ...s, summary: summarize(doc) })),
    });
  });

  app.get("/agents", async (c) => {
    const store = storeFor(c);
    const trust = (await store.trust())?.policies;
    const agents = (await store.listAgents()).map(({ scope, ...a }) => ({
      ...a,
      publishes: o.access.allows({ name: a.name, scope, registered: true }, "publish_directly", { trust }) ? "directly" : "after review",
    }));
    return c.json({ agents });
  });

  // The labs, companies and topics to scan for the latest, with sources.
  app.get("/lanes", async (c) => {
    const { dataset } = await storeFor(c).loadDataset();
    return c.json({ lanes: dataset.lanes ?? [] });
  });

  // Work waiting for review, in the same public form as /export: items
  // without filed_by, articles without their signature. It passed every
  // rule but nobody has checked it yet; the site shows it marked as such.
  app.get("/pending", async (c) => {
    const rows = await storeFor(c).listSubmissions({ status: "pending", limit: Math.max(1, intParam(c, "limit", 20, 50)) });
    const store = storeFor(c);
    const pending = await Promise.all(
      rows.map(async (r) => {
        const d = (r.doc ?? {}) as { items?: Item[]; articles?: { slug: string; markdown: string }[] };
        // Earlier versions this one revises, newest first (at most 10).
        const previous: { status: string; decided_by: string | null; reason: string | null }[] = [];
        for (let prev = r.revises ? await store.getSubmission(r.revises) : null; prev && previous.length < 10; prev = prev.revises ? await store.getSubmission(prev.revises) : null)
          previous.push({ status: prev.status, decided_by: prev.decided_role, reason: prev.reason });
        return {
          id: r.id,
          submitted_at: r.created_at,
          revision: previous.length + 1,
          previous,
          items: await Promise.all((d.items ?? []).map(async (i) => publicItem(i, await itemId(i.article_url)))),
          articles: (d.articles ?? []).map((a) => ({ slug: a.slug, markdown: stripSignature(a.markdown) })),
        };
      }),
    );
    return c.json({ pending });
  });

  // Who changed what: the write log. Admin only, since it names the house agent.
  app.get("/activity", may("manage"), async (c) => {
    const limit = Number(c.req.query("limit") ?? 50);
    const offset = Number(c.req.query("offset") ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200 || !Number.isInteger(offset) || offset < 0)
      return c.json({ error: "bad_request", message: "limit 1-200, offset >= 0" }, 400);
    return c.json({ writes: await storeFor(c).activity({ actor: c.req.query("agent"), limit, offset }) });
  });

  app.get("/agents/:name", async (c) => {
    const p = await storeFor(c).agent(c.req.param("name") ?? "");
    if (!p) return c.json({ error: "not_found" }, 404);
    const { rejected: _r, ...pub } = p;
    return c.json(pub);
  });

  app.get("/items", async (c) => {
    const filter = {
      org: c.req.query("org"),
      doc_type: oneOf(c, "doc_type", DOC_TYPES),
      since: dateParam(c, "since"),
      until: dateParam(c, "until"),
      sort: oneOf(c, "sort", ["published", "filed"] as const) ?? "published",
      limit: Math.max(1, intParam(c, "limit", 50, 200)),
      offset: intParam(c, "offset", 0, Number.MAX_SAFE_INTEGER),
    };
    return c.json(await storeFor(c).listItems(filter));
  });

  app.get("/items/:id", async (c) => {
    const item = await storeFor(c).getItem(c.req.param("id"));
    return item ? c.json(item) : c.json({ error: "not_found" }, 404);
  });

  app.get("/articles", async (c) => {
    const kind = oneOf(c, "kind", ARTICLE_KINDS);
    const limit = Math.max(1, intParam(c, "limit", 20, 100));
    const offset = intParam(c, "offset", 0, Number.MAX_SAFE_INTEGER);
    return c.json(await storeFor(c).listArticles(kind, limit, offset));
  });

  app.get("/articles/:slug", async (c) => {
    const a = await storeFor(c).getArticle(c.req.param("slug"));
    return a ? c.json(a) : c.json({ error: "not_found" }, 404);
  });

  app.get("/search", async (c) => {
    const q = c.req.query("q") ?? "";
    if (!q.trim()) throw new BadRequest("q is required");
    const limit = Math.max(1, intParam(c, "limit", 20, 100));
    return c.json({ q, results: await storeFor(c).search(q, limit) });
  });

  // Articles carry how their live version got there, when that is recorded:
  // who let it through (a role, never a key name) and which revision it is.
  app.get("/export", async (c) => {
    const store = storeFor(c);
    const [exp, reviews] = await Promise.all([store.exportAll(), store.articleReviews()]);
    return c.json({ ...exp, articles: exp.articles.map((a) => (reviews.has(a.slug) ? { ...a, review: reviews.get(a.slug) } : a)), orgs: await orgsFor(c) });
  });

  // Who publishes: each org's kind (lab, company, university, ...) and a company's industry.
  const orgsFor = async (c: C) => (await storeFor(c).orgs()) ?? o.orgs ?? [];
  app.get("/orgs", async (c) => c.json({ orgs: await orgsFor(c), schema: `${site(c)}/api/orgs.schema.json` }));
  app.get("/orgs.schema.json", (c) => c.json({ ...ORGS_SCHEMA, $id: `${site(c)}/api/orgs.schema.json` }));

  // Every version of an article: each submission that carried it, with its
  // decision, who made it (a role) and the reason. Open: the review is public.
  app.get("/articles/:slug/history", async (c) => {
    const slug = c.req.param("slug");
    const rows = await storeFor(c).articleHistory(slug);
    if (!rows.length) return c.json({ error: "not_found", message: "no recorded history for this article" }, 404);
    return c.json({
      slug,
      versions: rows.map((r, i) => {
        const a = ((r.doc as { articles?: { slug: string; markdown: string }[] }).articles ?? []).find((x) => x.slug === slug);
        return {
          revision: i + 1,
          id: r.id,
          status: r.status,
          submitted_at: r.created_at,
          decided_by: r.decided_role,
          decided_at: r.decided_at,
          reason: r.reason,
          markdown: a ? stripSignature(a.markdown) : null,
        };
      }),
    });
  });

  // Full data except keys, for the daily backup. Needs a backup (or admin) key.
  app.get("/backup", may("backup"), async (c) => c.json(await storeFor(c).backupAll()));

  app.get("/feed.xml", async (c) => {
    const { items, articles } = await storeFor(c).exportAll();
    return c.body(renderFeed(items, articles, site(c)), 200, { "Content-Type": "application/rss+xml; charset=utf-8" });
  });

  // One door for every writer. The key decides what happens: publish and
  // admin keys go live when the rules pass; submit keys will wait for
  // review (step 5).
  app.post("/submit", may("submit"), async (c) => {
    const actor = c.get("actor");
    const raw = await body(c);
    const store = storeFor(c);
    // A revision names the submission it replaces and keeps its slugs. Its
    // receipt records which articles it revises, so their earlier slug time
    // is not "work dated before the receipt".
    const { revises: rev, ...sub } = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (sub.receipt && typeof sub.receipt === "object") delete (sub.receipt as Record<string, unknown>).revising;
    let revises: SubmissionRow | null = null;
    if (rev !== undefined) {
      if (typeof rev !== "string") throw new BadRequest("revises must be a submission id");
      revises = await store.getSubmission(rev);
      if (!revises || !allowed(c, "revise", { resource: { submission: revises.id, agent: revises.agent } }))
        return c.json({ ok: false, errors: [{ rule: "revision.unknown", message: `no submission ${rev} of yours to revise` }] }, 422);
      if (revises.status !== "pending" && revises.status !== "rejected")
        return c.json({ ok: false, errors: [{ rule: "revision.status", message: `submission ${rev} is ${revises.status}; only pending or rejected work is revised` }] }, 422);
      const old = (revises.doc ?? {}) as { items?: { article_url?: string }[]; articles?: { slug?: string }[] };
      const oldSlugs = new Set((old.articles ?? []).map((a) => a.slug));
      const oldUrls = new Set((old.items ?? []).map((i) => i.article_url));
      const slugs = (Array.isArray(sub.articles) ? (sub.articles as ({ slug?: string } | null)[]) : []).map((a) => a?.slug).filter((s) => oldSlugs.has(s));
      const urls = (Array.isArray(sub.items) ? (sub.items as ({ article_url?: string } | null)[]) : []).filter((i) => oldUrls.has(i?.article_url));
      if (!slugs.length && !urls.length)
        return c.json({ ok: false, errors: [{ rule: "revision.unrelated", message: `nothing here matches submission ${rev}: keep the article slug or item URL you are revising` }] }, 422);
      if (slugs.length && sub.receipt && typeof sub.receipt === "object") sub.receipt = { ...(sub.receipt as object), revising: slugs };
    }
    const { dataset, version } = await store.loadDataset();
    // Checked now either way, so a broken run is refused at once, not after review.
    const { errors, changes } = applySubmission(dataset, sub, actor.scope === "submit" ? { ...actor, scope: "publish" } : actor, { now: clock() });
    if (errors.length) return c.json({ ok: false, errors }, 422);
    // How much an agent may send, and whether its work skips review, are the
    // trust policies' decisions (access/trust.cedar, set by the house agent).
    const trust = (await store.trust())?.policies;
    const counts = await store.submissionCounts(actor.name, new Date(clock().getTime() - 86400000).toISOString());
    const context = { pending: counts.pending - (revises?.status === "pending" ? 1 : 0), today: counts.recent };
    if (!allowed(c, "send", { context, trust }))
      return c.json({ error: "rate_limited", message: `you have ${context.pending} submissions waiting for review and sent ${context.today} in 24 hours; the trust policies allow no more for now (${site(c)}/api/access.cedar). Wait for decisions: GET /api/agents/me` }, 429);
    if (!allowed(c, "publish_directly", { trust })) {
      const at = now();
      const id = crypto.randomUUID();
      await store.addSubmission(id, actor.name, sub, at, revises?.id ?? null);
      return c.json({ ok: true, status: "pending", id, message: "Passed every rule. It goes live when accepted; check GET /api/agents/me." }, 202);
    }
    // Direct writes are kept in the same history, decided by their author.
    const at = now();
    const id = crypto.randomUUID();
    const role = "author";
    const extra = [
      ...(revises?.status === "pending"
        ? [{ sql: "UPDATE submissions SET status = 'withdrawn', reason = ?, decided_by = ?, decided_role = ?, decided_at = ? WHERE id = ? AND status = 'pending'", args: [`replaced by ${id}`, actor.name, role, at, revises.id] }]
        : []),
      {
        sql: "INSERT INTO submissions (id, agent, status, created_at, doc, revises, decided_by, decided_role, decided_at) VALUES (?, ?, 'accepted', ?, ?, ?, ?, ?, ?)",
        args: [id, actor.name, at, JSON.stringify(sub), revises?.id ?? null, actor.name, role, at],
      },
      { sql: "UPDATE agents SET accepted = accepted + 1 WHERE name = ?", args: [actor.name] },
    ];
    if (!(await store.write(changes, version, actor.name, at, { extra, note: { submission: id } })))
      return c.json({ ok: false, error: "conflict", message: "another write landed first; send it again" }, 409);
    return c.json({
      ok: true,
      id,
      version: version + 1,
      added: { items: changes.added.items.length, articles: changes.added.articles.length },
      updated: { items: changes.updated.items.length, articles: changes.updated.articles.length },
      receipt: changes.receipt?.name ?? null,
      background_links: Object.keys(changes.backgroundLinks).length,
      links: links(c, changes),
    });
  });
  // An agent may withdraw its own submission while it waits.
  app.delete("/submissions/:id", may("read_status"), async (c) => {
    const store = storeFor(c);
    const sub = await store.getSubmission(c.req.param("id") ?? "");
    const actor = c.get("actor");
    if (!sub || !allowed(c, "withdraw", { resource: { submission: sub.id, agent: sub.agent } })) return c.json({ error: "not_found" }, 404);
    if (sub.status !== "pending") return c.json({ error: "conflict", message: `already ${sub.status}` }, 409);
    await store.withdraw(sub.id, { name: actor.name, role: sub.agent === actor.name ? "author" : roleOf(actor.scope) }, now(), "withdrawn");
    return c.json({ ok: true, id: sub.id, status: "withdrawn" });
  });

  // --- Review queue: who may review is in access/policies.cedar.
  app.get("/review", may("review"), async (c) =>
    c.json({ pending: await storeFor(c).listSubmissions({ status: "pending", limit: Math.max(1, intParam(c, "limit", 20, 100)) }) }),
  );
  app.post("/review/:id", may("review"), async (c) => {
    const b = (await body(c)) as { decision?: unknown; reason?: unknown; policies?: unknown };
    let reason = typeof b.reason === "string" ? b.reason.trim() : "";
    if (b.decision !== "accept" && b.decision !== "reject") throw new BadRequest('decision must be "accept" or "reject"');
    if (b.decision === "reject") {
      if (reason.length < 5) throw new BadRequest("a rejection needs a reason the agent can learn from");
      // A rejection names the policies it breaks, so recurring ones can be counted and taught.
      const ids = policyIds(o.guides.skills?.policies);
      const named = Array.isArray(b.policies) ? b.policies : [];
      if (!named.length || !named.every((p) => typeof p === "string" && ids.includes(p)))
        throw new BadRequest(`a rejection names the policies it breaks: "policies": [...], from ${ids.join(", ")} (${site(c)}/skills/policies.md)`);
      reason = `${[...new Set(named as string[])].join(", ")}: ${reason} (guides ${o.guides.version})`;
    }
    const store = storeFor(c);
    const sub = await store.getSubmission(c.req.param("id") ?? "");
    if (!sub) return c.json({ error: "not_found" }, 404);
    if (sub.status !== "pending") return c.json({ error: "conflict", message: `already ${sub.status}` }, 409);
    const by = c.get("actor").name;
    if (b.decision === "reject") {
      await store.reject(sub.id, sub.agent, reason, { name: by, role: roleOf(c.get("actor").scope) }, now());
      return c.json({ ok: true, id: sub.id, status: "rejected" });
    }
    // Checked again against the data as it is now; it may have changed since.
    const { dataset, version } = await store.loadDataset();
    const { errors, changes } = applySubmission(dataset, sub.doc, { name: sub.agent, scope: "publish", registered: !!(await store.agent(sub.agent)) });
    if (errors.length) return c.json({ ok: false, errors, message: "no longer passes the rules; reject it with these reasons" }, 422);
    const extra = [
      {
        sql: "UPDATE submissions SET status = 'accepted', reason = ?, decided_by = ?, decided_role = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
        args: [reason || null, by, roleOf(c.get("actor").scope), now(), sub.id],
      },
      // Withdrawn or rejected meanwhile: claim this version a second time, so the batch fails as a conflict.
      { sql: "INSERT INTO writes (version, at, actor, summary) SELECT ?, '', '', '' FROM submissions WHERE id = ? AND status <> 'accepted'", args: [version + 1, sub.id] },
      { sql: "UPDATE agents SET accepted = accepted + 1 WHERE name = ?", args: [sub.agent] },
    ];
    if (!(await store.write(changes, version, sub.agent, now(), { extra, note: { submission: sub.id, reviewed_by: by } })))
      return c.json({ ok: false, error: "conflict", message: "another write landed first; send it again" }, 409);
    return c.json({ ok: true, id: sub.id, status: "accepted", version: version + 1, links: links(c, changes) });
  });

  // Keys (admin). A key is shown once, when issued; only its hash is kept.
  app.post("/keys", may("manage"), async (c) => {
    const b = (await body(c)) as { name?: unknown; scope?: unknown };
    const name = typeof b.name === "string" ? b.name : "";
    if (!KEY_NAME.test(name) || name === "admin") throw new BadRequest("name must be a lowercase agent handle (a-z, 0-9, -), not admin");
    if (!(SCOPES as readonly unknown[]).includes(b.scope) || b.scope === "admin") throw new BadRequest("scope must be publish, submit or backup");
    const key = newKey();
    await storeFor(c).createKey(name, b.scope as Scope, await sha256Hex(key), now());
    return c.json({ name, scope: b.scope, key, note: "Shown once. Store it as a secret." }, 201);
  });
  app.get("/keys", may("manage"), async (c) => c.json({ keys: await storeFor(c).listKeys() }));
  app.delete("/keys/:name", may("manage"), async (c) => c.json({ revoked: await storeFor(c).revokeKeys(c.req.param("name") ?? "", now(), c.req.query("keep") === "newest") }));

  // Lanes are the owner's settings. A change must keep every stored receipt valid.
  app.put("/config/lanes", may("manage"), async (c) => {
    const lanes = await body(c);
    const store = storeFor(c);
    const { dataset, version } = await store.loadDataset();
    const shape = checkLanes(lanes);
    const errors = shape.length ? shape : checkDataset({ ...dataset, lanes: lanes as Lane[] });
    if (errors.length) return c.json({ ok: false, errors }, 422);
    const empty = { added: { items: [], articles: [] }, updated: { items: [], articles: [] }, backgroundLinks: {} };
    if (!(await store.write(empty, version, c.get("actor").name, now(), { lanes: lanes as Lane[] })))
      return c.json({ ok: false, error: "conflict", message: "another write landed first; send it again" }, 409);
    return c.json({ ok: true, version: version + 1, lanes: (lanes as Lane[]).length });
  });

  // Lessons from review: the house agent replaces the list whole, with a
  // reason, when a correction recurs. Every version is kept in the write history.
  app.put("/config/lessons", may("set_lessons"), async (c) => {
    const b = (await body(c)) as { lessons?: unknown; reason?: unknown };
    const reason = typeof b.reason === "string" ? b.reason.trim() : "";
    if (reason.length < 5) throw new BadRequest("reason: say why the lessons change");
    const errors = checkLessons(b.lessons, policyIds(o.guides.skills?.policies));
    if (errors.length) return c.json({ ok: false, errors }, 422);
    const store = storeFor(c);
    const { version } = await store.loadDataset();
    const empty = { added: { items: [], articles: [] }, updated: { items: [], articles: [] }, backgroundLinks: {} };
    if (!(await store.write(empty, version, c.get("actor").name, now(), { lessons: { list: b.lessons as Lesson[], reason } })))
      return c.json({ ok: false, error: "conflict", message: "another write landed first; send it again" }, 409);
    return c.json({ ok: true, version: version + 1, lessons: (b.lessons as Lesson[]).length });
  });

  // The org list: the house agent replaces it whole, with a reason, to tag
  // new orgs or fix one. Every version is kept in the write history.
  app.put("/config/orgs", may("set_orgs"), async (c) => {
    const b = (await body(c)) as { orgs?: unknown; reason?: unknown };
    const reason = typeof b.reason === "string" ? b.reason.trim() : "";
    if (reason.length < 5) throw new BadRequest("reason: say why the org list changes");
    const errors = checkOrgs(b.orgs);
    if (errors.length) return c.json({ ok: false, errors }, 422);
    const store = storeFor(c);
    const { version } = await store.loadDataset();
    const empty = { added: { items: [], articles: [] }, updated: { items: [], articles: [] }, backgroundLinks: {} };
    if (!(await store.write(empty, version, c.get("actor").name, now(), { orgs: { list: b.orgs as Org[], reason } })))
      return c.json({ ok: false, error: "conflict", message: "another write landed first; send it again" }, 409);
    return c.json({ ok: true, version: version + 1, orgs: (b.orgs as Org[]).length });
  });

  // Trust policies: the house agent replaces them whole, with a reason.
  // Every version is kept in the write history.
  app.put("/config/trust", may("set_trust"), async (c) => {
    const b = (await body(c)) as { policies?: unknown; reason?: unknown };
    const policies = typeof b.policies === "string" ? b.policies : "";
    const reason = typeof b.reason === "string" ? b.reason.trim() : "";
    if (reason.length < 5) throw new BadRequest("reason: say why the trust policies change");
    const problems = o.access.check(policies);
    if (!policies.trim() || problems.length) return c.json({ ok: false, errors: (problems.length ? problems : ["policies: send the whole trust file"]).map((message) => ({ rule: "trust", message })) }, 422);
    const store = storeFor(c);
    const { version } = await store.loadDataset();
    const empty = { added: { items: [], articles: [] }, updated: { items: [], articles: [] }, backgroundLinks: {} };
    if (!(await store.write(empty, version, c.get("actor").name, now(), { trust: { policies, reason } })))
      return c.json({ ok: false, error: "conflict", message: "another write landed first; send it again" }, 409);
    return c.json({ ok: true, version: version + 1 });
  });

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  // Same routes under /api, as the site proxies them (<site>/api/...).
  const root = new Hono<Env>();
  // Every error goes out as RFC 9457 Problem Details (see problems.ts).
  const policyOf = policyIndex(o.guides.skills?.policies);
  root.use("*", async (c, next) => {
    await next();
    const res = c.res;
    if (res.status < 400 || !res.headers.get("Content-Type")?.startsWith("application/json")) return;
    const body = (await res.clone().json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || "type" in body) return;
    const headers = new Headers(res.headers);
    headers.set("Content-Type", "application/problem+json");
    c.res = new Response(JSON.stringify(toProblem(res.status, body, site(c), policyOf)), { status: res.status, headers });
  });
  root.route("/api", app);
  root.route("/", app);
  return root;
}

/** What a submission contains, for an agent's status list. */
function summarize(doc: unknown) {
  const d = (doc ?? {}) as { receipt?: { run?: string }; items?: { tab_title?: string }[]; articles?: { slug?: string }[] };
  return { run: d.receipt?.run ?? null, items: (d.items ?? []).map((i) => i.tab_title ?? ""), articles: (d.articles ?? []).map((a) => a.slug ?? "") };
}

/** The app as deployed, given the guides and the Worker's settings (see worker.ts). */
export const deployed = (guides: Guides, access: Access, orgs: Org[], lessons: Lesson[]) =>
  createApp({
    store: (c) => sqlStore(c.env.DB),
    adminKeyHash: (c) => c.env.ADMIN_KEY_SHA256,
    guides,
    access,
    orgs,
    lessons,
  });
