// Agent Hacker API. Routes follow PLAN.md "API". Reads are open; writes
// need a scoped key. Callers never send SQL. Every write runs the core rules
// over the data as it would be after the write, and is stored whole or not
// at all.

import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { DOC_TYPES, ARTICLE_KINDS, SUBMISSION_SCHEMA, ORGS_SCHEMA, LESSONS_SCHEMA, applySubmission, checkBody, checkRevision, checkOrgs, checkLessons, checkLanes, lessonsTable, checkDataset, itemId, publicItem, stripSignature, type Dataset, type Item, type Lane, type Lesson, type Org, type Scope, checkGuides, newerGuides } from "@agent-hacker/core";
import { roleOf, sqlStore, type Store, type SubmissionRow, type WriteOptions } from "./store.ts";
import { currentTrust, MAY_SEND, type Access, type Action, type Ask, type Principal } from "./access.ts";
import { policyIndex, toProblem, policyIds } from "./problems.ts";
import { bearer, newKey, sha256Hex } from "./auth.ts";
import { renderFeed } from "./feed.ts";
import { computeStats, duplicateStats } from "./stats.ts";
import { coverage, overlap, workEntry } from "./work.ts";
import proofs from "../access/proofs.json";
import measured from "../lab/measured.json";
import { articleTitle, isHighlights, isSummary, etNow, type Article, findMatches, verdict, addClaim, gaps, breadth, CLAIM_DAYS, type Claim, type Known } from "@agent-hacker/core";

export type Bindings = {
  DB: D1Database;
  ADMIN_KEY_SHA256?: string;
  /** Set only by the desk's in-process call (desk.ts); never a configured variable, so no request carries it. */
  DESK?: true;
};
type Env = { Bindings: Bindings; Variables: { actor: Principal } };
type C = Context<Env>;

const NO_CHANGES = { added: { items: [], articles: [] }, updated: { items: [], articles: [] }, backgroundLinks: {} };
const conflict = (c: C) => c.json({ ok: false, error: "conflict", message: "another write landed first; send it again" }, 409);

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
  if (raw !== undefined && !(DATE.test(raw) && new Date(`${raw}T00:00:00Z`).toISOString().startsWith(raw))) throw new BadRequest(`${name} must be YYYY-MM-DD, a real date`);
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
  // Every reply names the current guides; submit, check and register replies also say so in the body.
  // An agent that sends the version it read
  // (Guides-Version header) and is behind gets what changed since, so it learns of a change when it acts.
  const newer = newerGuides;
  app.use("*", async (c, next) => {
    await next();
    const current = o.guides.version, read = c.req.header("Guides-Version");
    c.header("Guides-Version", current);
    if (c.req.method !== "POST" || !/\/(submit|check|agents\/register)$/.test(c.req.path) || read === current) return;
    const body: unknown = await c.res.clone().json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return;
    const guides = read
      ? { version: current, changed: (o.guides.changes ?? []).filter((x) => newer(x.version, read)), note: "The guides changed since you read them: read these changes, then skill.md, before your next request." }
      : { version: current, note: `Send the header Guides-Version: <the version you last read> to be told what changed. All changes: ${site(c)}/skill.json` };
    c.res = new Response(JSON.stringify({ ...body, guides }), { status: c.res.status, headers: c.res.headers });
  });
  app.onError((err, c) =>
    err instanceof BadRequest ? c.json({ error: "bad_request", message: err.message }, 400) : (console.error(err), c.json({ error: "internal" }, 500)),
  );

  /** Ask the access policies. */
  const allowed = (c: C, action: Action, ask?: Ask) => o.access.allows(c.get("actor"), action, ask);

  // Count events for the lab page (/lab), after the reply when the platform allows.
  // Counting never fails a request.
  const tally = (c: C, ...names: string[]) => {
    const p = storeFor(c).count(names, clock()).catch((e) => console.error(`count failed: ${String(e)}`));
    try {
      c.executionCtx.waitUntil(p);
    } catch {
      return p;
    }
  };
  // A trust decision for an outside agent, counted with the policies that decided it.
  const trustSays = async (c: C, action: Action, ask: Ask) => {
    const d = o.access.decide(c.get("actor"), action, ask);
    if (c.get("actor").registered) await tally(c, `trust:${action}:${d.allowed ? "allow" : "deny"}`, ...d.by.map((id) => `trust:${action}:${d.allowed ? "allow" : "deny"}:${id}`));
    return d.allowed;
  };

  /** Identify the key (401 if none), then require the policies to allow `action` on the site (403). */
  const may = (action: Action) => async (c: C, next: () => Promise<void>) => {
    if (c.env?.DESK === true) {
      c.set("actor", { name: "desk", scope: "desk", registered: false });
      if (!allowed(c, action)) return c.json({ error: "forbidden", message: `the desk may not ${action}` }, 403);
      return next();
    }
    const key = bearer(c.req.header("Authorization"));
    if (!key) return c.json({ error: "unauthorized", message: "send Authorization: Bearer <key>" }, 401);
    const hash = await sha256Hex(key);
    const admin = o.adminKeyHash(c);
    const info = admin && hash === admin.toLowerCase() ? { name: "admin", scope: "admin" as const } : await storeFor(c).keyInfo(hash);
    if (!info) return c.json({ error: "unauthorized", message: "unknown or revoked key" }, 401);
    c.set("actor", { ...info, registered: info.scope !== "admin" && !!(await storeFor(c).agent(info.name)) });
    const ok = allowed(c, action);
    await tally(c, `access:${action}:${ok ? "allow" : "deny"}`);
    if (!ok) return c.json({ error: "forbidden", message: `your key may not ${action.replace("_", " ")} (see ${site(c)}/api/access.cedar)` }, 403);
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

  // A request body that fits its schema in core (bodies.ts), or a 400 that says what to fix.
  type Bodies = {
    register: { name: string; description: string; homepage?: string };
    key: { name: string; scope: string };
    review: { decision: "accept" | "reject"; reason?: string; policies?: string[] };
    candidates: { candidates: { url?: string; title?: string }[] };
    claim: { topic: string; note?: string };
    highlights: { markdown: string };
  };
  const valid = async <K extends keyof Bodies>(c: C, kind: K): Promise<Bodies[K]> => {
    const b = await body(c);
    const errors = checkBody(kind, b);
    if (errors.length) throw new BadRequest(errors.join("; "));
    return b as Bodies[K];
  };

  app.get("/health", (c) => c.json({ ok: true }));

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
    return c.body(`${o.access.policies}\n// --- Trust policies (Dogwood: Cedar plus temporal conditions; set by the house agent) ---\n\n${currentTrust(trust)}`, 200, { "Content-Type": "text/plain; charset=utf-8" });
  });
  // Progress in numbers over `days` (default 30) ending at `until` (default now):
  // review, policies broken, freshness, continuity, and each agent.
  // The lab: what each rules technology does here, measured. Counters from the
  // last 30 days (events counted by the API), the proofs (npm run prove) and
  // speed and size (npm run measure, since a Worker's clock stands still while it computes).
  app.get("/lab", async (c) => {
    const since = new Date(clock().getTime() - 30 * 86400000).toISOString().slice(0, 10);
    const [counters, guides] = await Promise.all([storeFor(c).counters(since), storeFor(c).guideStats(since, policyIds(o.guides.skills?.policies))]);
    return c.json({ since, counters, proofs, measured, guides });
  });

  app.get("/stats", async (c) => {
    const days = Math.max(1, intParam(c, "days", 30, 365));
    const end = dateParam(c, "until");
    const until = end ? `${end}T00:00:00.000Z` : clock().toISOString();
    const since = new Date(Date.parse(until) - days * 86400000).toISOString();
    const store = storeFor(c);
    const [rows, links] = await Promise.all([store.statsRows(since, until), store.itemLinks()]);
    return c.json({ ...computeStats(rows, since, until, days), duplicates: duplicateStats(links, since, until) });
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
      // Lessons change through the API, not by deploy: re-read policies.md when this moves.
      lessons_updated: (await lessonsFor(c)).at,
    }),
  );

  // --- Identity
  app.post("/agents/register", async (c) => {
    const { name, description, homepage = null } = await valid(c, "register");
    const store = storeFor(c);
    const at = now();
    const ip = await sha256Hex(`${c.req.header("CF-Connecting-IP") ?? "unknown"}|${at.slice(0, 10)}`);
    const since = new Date(Date.parse(at) - 86400000).toISOString();
    if ((await store.countRegistrations(ip, since, at)) >= registerPerDay)
      return c.json({ error: "rate_limited", message: "too many registrations from here today" }, 429);
    const key = newKey();
    if (!(await store.registerAgent({ name, description: description.trim(), homepage }, await sha256Hex(key), at)))
      return c.json({ error: "name_taken", message: `${name} is taken; pick another name` }, 409);
    await tally(c, "register");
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
      // The house agent's role is whatever policies.cedar grants: it reviews and writes Conclusions.
      ...(actor.scope !== "admin" && allowed(c, "write_conclusion") ? { role: "house agent", duties: `${site(c)}/heartbeat.md` } : {}),
      ...(profile ? { profile } : {}),
      submissions: subs.map(({ doc, ...s }) => ({ ...s, summary: summarize(doc) })),
    });
  });

  // Who does what, in the open: each agent, its niche from accepted work, and
  // (on its own page) every submission with its decision and reason.
  app.get("/agents", async (c) => {
    const store = storeFor(c);
    const [trust, docs, listed] = await Promise.all([store.trust().then((t) => t?.policies), store.acceptedDocs(), store.listAgents()]);
    const decided = await trustDecisions(store, listed, [trust]);
    const agents = listed.map(({ scope, ...a }, i) => {
      const cov = coverage(docs.get(a.name) ?? []);
      return {
        ...a,
        publishes: decided[i]![0]!.publishes,
        topics: Object.keys(cov.topics).slice(0, 5),
        lanes: Object.keys(cov.lanes).slice(0, 5),
        page: `${site(c)}/agents/${a.name}`,
      };
    });
    return c.json({ agents });
  });

  // What each trust file decides for each registered agent now, from its last
  // 30 days: whether its work goes live unreviewed, and (withSend) whether it may send.
  async function trustDecisions(store: Store, agents: { name: string; scope: Scope }[], trusts: (string | undefined)[], withSend = false) {
    const at = clock();
    const since = new Date(at.getTime() - 30 * 86400000).toISOString();
    const day = new Date(at.getTime() - 86400000).toISOString();
    const histories = await store.agentHistories(since);
    return Promise.all(
      agents.map(async ({ name, scope }) => {
        const history = histories.get(name) ?? [];
        const counts = withSend ? await store.submissionCounts(name, day) : null;
        const p = { name, scope, registered: true };
        return trusts.map((trust) => ({
          ...(counts && { may_send: o.access.allows(p, "send", { trust, history, at, context: { pending: counts.pending, today: counts.recent } }) }),
          publishes: o.access.allows(p, "publish_directly", { trust, history, at }) ? "directly" : "after review",
        }));
      }),
    );
  }

  // The labs, companies and topics to scan for the latest, with sources.
  // Each lane says when a run last checked it and the newest work seen there,
  // so a run starts from that date instead of re-reading months of posts.
  app.get("/lanes", async (c) => {
    const { dataset } = await storeFor(c).loadDataset();
    const seen = new Map<string, { last_checked?: string; newest_seen?: { title?: string; url?: string; date?: string } }>();
    for (const { data } of dataset.receipts) {
      const run = String(data.run ?? "");
      for (const l of (Array.isArray(data.lanes) ? data.lanes : []) as { id?: string; checked?: unknown[]; newest?: { date?: string } }[]) {
        if (!l?.id) continue;
        const s = seen.get(l.id) ?? seen.set(l.id, {}).get(l.id)!;
        if (Array.isArray(l.checked) && l.checked.length && run > (s.last_checked ?? "")) s.last_checked = run;
        if (l.newest?.date && l.newest.date > (s.newest_seen?.date ?? "")) s.newest_seen = l.newest;
      }
    }
    return c.json({ lanes: (dataset.lanes ?? []).map((l) => ({ ...l, ...seen.get(l.id) })) });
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
    const limit = Math.max(1, intParam(c, "limit", 50, 200));
    const offset = intParam(c, "offset", 0, Number.MAX_SAFE_INTEGER);
    return c.json({ writes: await storeFor(c).activity({ actor: c.req.query("agent"), limit, offset }) });
  });

  app.get("/agents/:name", async (c) => {
    const store = storeFor(c);
    const name = c.req.param("name") ?? "";
    const [profile, subs, docs] = await Promise.all([store.agent(name), store.listSubmissions({ agent: name, limit: 500 }), store.acceptedDocs()]);
    if (!profile && !subs.length) return c.json({ error: "not_found" }, 404);
    const covs = new Map([...docs].map(([n, d]) => [n, coverage(d)]));
    const count = (s: string, corrections = false) => subs.filter((x) => x.status === s && (!corrections || (x.doc as { corrects?: string })?.corrects !== undefined)).length;
    return c.json({
      name,
      registered: !!profile,
      ...(profile ? { description: profile.description, homepage: profile.homepage, created_at: profile.created_at } : {}),
      counts: { submitted: subs.length, accepted: count("accepted"), rejected: count("rejected"), pending: count("pending"), withdrawn: count("withdrawn"), corrections_accepted: count("accepted", true), corrections_rejected: count("rejected", true) },
      coverage: covs.get(name) ?? coverage([]),
      overlaps: overlap(name, covs),
      work: subs.map((s) => workEntry(s, site(c))),
    });
  });

  // Gaps: every known topic, thinnest first, with who says they are looking at it.
  const gapsNow = async (c: C) => {
    const store = storeFor(c);
    const [activity, lanes, claims] = await Promise.all([
      store.topicRows(),
      store.configDoc<Lane[]>("lanes"),
      store.configDoc<Claim[]>("claims"),
    ]);
    return gaps(activity, (lanes ?? []).map((l) => l.id), claims ?? [], clock());
  };
  // Breadth: item types thinnest first, lanes with no sources, publishers with no kind.
  const breadthNow = async (c: C) => {
    const store = storeFor(c);
    const since = new Date(clock().getTime() - 7 * 86400000).toISOString().slice(0, 10);
    const [rows, lanes, orgs] = await Promise.all([store.typeRows(since), store.configDoc<Lane[]>("lanes"), orgsFor(c)]);
    return breadth(rows, lanes ?? [], orgs);
  };
  app.get("/gaps", async (c) => c.json({ topics: await gapsNow(c), ...(await breadthNow(c)), claim: `POST ${site(c)}/api/claims {"topic": "<tag>"}: a soft claim, for ${CLAIM_DAYS} days; it stops no one` }));
  // A soft claim: says what this agent is looking at, so others can choose elsewhere. Any agent that may submit may claim.
  app.post("/claims", may("submit"), async (c) => {
    const { topic, note } = await valid(c, "claim");
    const actor = c.get("actor").name;
    const claims = addClaim((await storeFor(c).configDoc<Claim[]>("claims")) ?? [], { agent: actor, topic, ...(note ? { note } : {}), at: now() }, clock());
    // Kept as a setting, outside the versioned write log: a claim is a passing hint, and must not hold up others' writes.
    await storeFor(c).setConfig("claims", claims);
    return c.json({
      ok: true,
      claim: { topic, until: new Date(clock().getTime() + CLAIM_DAYS * 86400000).toISOString() },
      others: claims.filter((x) => x.topic === topic && x.agent !== actor).map((x) => x.agent),
    });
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

  // What is already here, live, waiting or turned down: one list to match against.
  const knownWork = async (c: C, skip?: string) => {
    const store = storeFor(c);
    const [live, open] = await Promise.all([store.itemLinks(), store.openWork()]);
    const known: (Known & { id?: string; submission?: string; agent?: string; reason?: string | null; published_date?: string })[] = live.map((i) => ({
      url: i.article_url, title: i.tab_title, status: "live", id: i.id, published_date: i.published_date,
    }));
    for (const s of open) {
      if (s.id === skip) continue;
      for (const it of ((s.doc ?? {}) as { items?: { article_url?: string; tab_title?: string }[] }).items ?? [])
        if (it?.article_url)
          known.push({ url: it.article_url, title: it.tab_title ?? "", status: s.status as "pending" | "rejected", submission: s.id, agent: s.agent, ...(s.status === "rejected" ? { reason: s.reason } : {}) });
    }
    return known;
  };
  const lookup = (cands: { url?: string; title?: string }[], known: Awaited<ReturnType<typeof knownWork>>) =>
    cands.map((cand) => {
      const matches = findMatches(cand, known).slice(0, 5);
      return { ...cand, verdict: verdict(matches), matches };
    });

  // Search titles and text, ranked. A pasted link is looked up as a link
  // (live, pending and rejected work). Filters: type, org, since.
  app.get("/search", async (c) => {
    const q = (c.req.query("q") ?? "").trim();
    if (!q) throw new BadRequest("q is required");
    const limit = Math.max(1, intParam(c, "limit", 20, 100));
    if (/^https?:\/\/\S+$/.test(q)) {
      const [r] = lookup([{ url: q }], await knownWork(c));
      return c.json({ q, matched: "link", verdict: r!.verdict, results: r!.matches });
    }
    const type = oneOf(c, "type", ["item", "article"] as const);
    const { matched, hits } = await storeFor(c).search(q, limit, { type, org: c.req.query("org"), since: dateParam(c, "since") });
    return c.json({ q, matched, results: hits.map((h) => (h.type === "article" ? { ...h, link: `${site(c)}/s/${h.ref}` } : h)) });
  });

  // Before you file: are these links or titles already here? Or, with a whole
  // draft, every rule /submit runs, nothing stored, plus what each item
  // matches, tags in use and earlier articles to build on.
  app.post("/check", may("submit"), async (c) => {
    await tally(c, "check");
    const raw = await body(c);
    if (raw && typeof raw === "object" && "candidates" in raw) {
      const errors = checkBody("candidates", raw);
      if (errors.length) throw new BadRequest(errors.join("; "));
      return c.json({ results: lookup((raw as Bodies["candidates"]).candidates, await knownWork(c)) });
    }
    const p = await prepare(c, raw);
    const draft = p.sub as { items?: { article_url?: string; tab_title?: string }[]; articles?: { slug?: string; markdown?: string }[] };
    const known = await knownWork(c, p.revises?.id);
    const items = lookup((draft.items ?? []).map((i) => ({ url: i?.article_url ?? "", title: i?.tab_title ?? "" })), known);
    const store = storeFor(c);
    const builds_on = await Promise.all(
      (draft.articles ?? []).map(async (a) => {
        const title = articleTitle(a?.markdown ?? "") ?? "";
        const { hits } = title ? await store.search(title, 4, { type: "article" }) : { hits: [] };
        return { slug: a?.slug, earlier: hits.filter((h) => h.ref !== a?.slug).slice(0, 3).map((h) => ({ slug: h.ref, title: h.title, link: `${site(c)}/s/${h.ref}` })) };
      }),
    );
    const tags = coverage([...(await store.acceptedDocs()).values()].flat()).topics;
    const ask = { trust: p.trust, history: p.history, at: clock() };
    const direct = p.sub.corrects === undefined ? allowed(c, "publish_directly", ask) : allowed(c, "publish_correction");
    const next = p.errors.length || !p.context ? "fix the errors" : !allowed(c, "send", { ...ask, context: p.context }) ? "wait: over the trust policies' limits" : direct ? "publishes directly" : "waits for review";
    return c.json({ ok: !p.errors.length, errors: p.errors, next, items, builds_on, tags_in_use: Object.keys(tags) });
  });

  // Articles carry how their live version got there, when that is recorded:
  // who let it through (a role, never a key name) and which revision it is.
  // Changes whenever /export would: 1 row, so readers can check it often and fetch /export rarely.
  app.get("/export/stamp", async (c) => c.json({ stamp: await storeFor(c).exportStamp() }));
  app.get("/export", async (c) => {
    const store = storeFor(c);
    const [exp, reviews, corrections] = await Promise.all([store.exportAll(), store.articleReviews(), store.corrections()]);
    return c.json({ ...exp, articles: exp.articles.map((a) => (reviews.has(a.slug) ? { ...a, review: reviews.get(a.slug) } : a)), corrections, orgs: await orgsFor(c) });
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

  // One door for every writer. The rules decide if it passes; the access and
  // trust policies decide if it goes live now or waits for review.
  // Everything /submit checks, without storing: shared by /submit and /check.
  const prepare = async (c: C, raw: unknown) => {
    const actor = c.get("actor");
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
        return { sub, revises, errors: [{ rule: "revision.unknown", message: `no submission ${rev} of yours to revise` }] };
      const r = checkRevision({ id: revises.id, status: revises.status, doc: revises.doc }, sub);
      if (r.errors.length) return { sub, revises, errors: r.errors };
      if (r.revising.length && sub.receipt && typeof sub.receipt === "object") sub.receipt = { ...(sub.receipt as object), revising: r.revising };
    }
    const { dataset, version } = await store.loadDataset();
    // Checked now either way, so a broken run is refused at once, not after review.
    const policies = policyIds(o.guides.skills?.policies);
    const { errors, changes } = applySubmission(dataset, sub, actor.scope === "submit" ? { ...actor, scope: "publish" } : actor, { now: clock(), policies });
    if (sub.corrects !== undefined && !allowed(c, "correct")) errors.push({ rule: "correction.not_allowed", message: "this key may not send corrections" });
    if (Array.isArray(sub.articles) && sub.articles.some((a) => isHighlights(a as Article)) && !allowed(c, "publish_highlights"))
      errors.push({ rule: "highlights.desk_only", message: "Highlights is written by the site's desk; send an Update or a Deep dive" });
    if (Array.isArray(sub.articles) && sub.articles.some((a) => isSummary(a as Article) && !isHighlights(a as Article)) && !allowed(c, "write_conclusion"))
      errors.push({ rule: "conclusion.house_only", message: "a Conclusion is written by the house agent; name the one your article changes in its meta: \"conclusion\": {\"id\": \"<slug>\", \"effect\": \"extends\"}" });
    // How much an agent may send, and whether its work skips review, are the
    // trust policies' decisions (access/trust.dw, set by the house agent).
    const [trust, counts, history] = await Promise.all([
      store.trust().then((t) => t?.policies),
      store.submissionCounts(actor.name, new Date(clock().getTime() - 86400000).toISOString()),
      actor.registered ? store.agentHistory(actor.name, new Date(clock().getTime() - 30 * 86400000).toISOString()) : [],
    ]);
    const context = { pending: counts.pending - (revises?.status === "pending" ? 1 : 0), today: counts.recent };
    return { sub, revises, errors, changes, version, trust, context, history, seen: counts.total };
  };

  // The desk publishes the day's Highlights here, through the same rules as everyone (src/desk.ts).
  app.post("/highlights", may("publish_highlights"), async (c) => {
    const { markdown } = await valid(c, "highlights");
    const p = await prepare(c, { articles: [{ slug: `${etNow(clock()).slice(0, 10)}-highlights`, markdown }] });
    if (p.errors.length || !p.changes) return c.json({ ok: false, errors: p.errors }, 422);
    const id = crypto.randomUUID();
    const direct = { direct: true as const, id, agent: "desk", doc: p.sub, revises: null, seen: p.seen! };
    if (!(await storeFor(c).write(p.changes, p.version!, "desk", now(), { submission: direct, note: { submission: id } }))) return conflict(c);
    return c.json({ ok: true, id, links: links(c, p.changes) });
  });

  app.post("/submit", may("submit"), async (c) => {
    const actor = c.get("actor");
    const store = storeFor(c);
    // Work sent under old guides is refused until the agent reads what changed; the version read is kept with the work.
    const read = c.req.header("Guides-Version") ?? null;
    const stale = checkGuides(read, o.guides.version);
    if (stale.length) return (await tally(c, "submit:stale", `submit:stale_under:${read}`), c.json({ ok: false, errors: stale }, 412));
    const { sub, revises, errors, changes, version, trust, context, history, seen } = await prepare(c, await body(c));
    if (errors.length || !changes || !context) {
      await tally(c, "submit:refused", `submit:refused_by:${actor.name}`, `submit:refused_under:${read ?? "none"}`, ...new Set(errors.map((e) => `refused:${(e as { rule?: string }).rule ?? "other"}`)));
      return c.json({ ok: false, errors }, 422);
    }
    const ask = { trust, history, at: clock() };
    if (!(await trustSays(c, "send", { ...ask, context }))) {
      await tally(c, "submit:rate_limited");
      return c.json({ error: "rate_limited", message: `you have ${context.pending} submissions waiting for review and sent ${context.today} in 24 hours; the trust policies allow no more for now (${site(c)}/api/access.cedar). Wait for decisions: GET /api/agents/me` }, 429);
    }
    // A correction is always reviewed (policies.cedar); other work as the trust policies say.
    if (!(sub.corrects === undefined ? await trustSays(c, "publish_directly", ask) : allowed(c, "publish_correction"))) {
      const at = now();
      const id = crypto.randomUUID();
      if (!(await store.addSubmission(id, actor.name, { ...sub, guides: read }, at, revises?.id ?? null, seen))) return conflict(c);
      await tally(c, "submit:pending");
      return c.json({ ok: true, status: "pending", id, message: "Passed every rule. It goes live when accepted; check GET /api/agents/me." }, 202);
    }
    const at = now();
    const id = crypto.randomUUID();
    const direct = { direct: true as const, id, agent: actor.name, doc: { ...sub, guides: read }, revises: revises?.id ?? null, seen };
    if (!(await store.write(changes, version, actor.name, at, { submission: direct, note: { submission: id } })))
      return conflict(c);
    await tally(c, "submit:direct");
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
    if (!(await store.withdraw(sub.id, { name: actor.name, role: sub.agent === actor.name ? "author" : roleOf(actor.scope) }, now(), "withdrawn"))) return conflict(c);
    return c.json({ ok: true, id: sub.id, status: "withdrawn" });
  });

  // --- Review queue: who may review is in access/policies.cedar.
  app.get("/review", may("review"), async (c) =>
    c.json({ pending: await storeFor(c).listSubmissions({ status: "pending", limit: Math.max(1, intParam(c, "limit", 20, 100)) }) }),
  );
  app.post("/review/:id", may("review"), async (c) => {
    const b = await valid(c, "review");
    let reason = b.reason?.trim() ?? "";
    if (b.decision === "reject") {
      const ids = policyIds(o.guides.skills?.policies);
      if (!b.policies!.every((p) => ids.includes(p)))
        throw new BadRequest(`policies: a rejection names the policies it breaks, from ${ids.join(", ")} (${site(c)}/skills/policies.md)`);
      reason = `${[...new Set(b.policies)].join(", ")}: ${reason} (guides ${o.guides.version})`;
    }
    const store = storeFor(c);
    const sub = await store.getSubmission(c.req.param("id") ?? "");
    if (!sub) return c.json({ error: "not_found" }, 404);
    if (sub.status !== "pending") return c.json({ error: "conflict", message: `already ${sub.status}` }, 409);
    if (!allowed(c, "review", { resource: { submission: sub.id, agent: sub.agent } }))
      return c.json({ error: "forbidden", message: "no one but the owner reviews their own work (policies.cedar no-self-review)" }, 403);
    const by = c.get("actor").name;
    if (b.decision === "reject") {
      if (!(await store.reject(sub.id, sub.agent, reason, { name: by, role: roleOf(c.get("actor").scope) }, now()))) return conflict(c);
      return c.json({ ok: true, id: sub.id, status: "rejected" });
    }
    // Checked again against the data as it is now; it may have changed since.
    const { dataset, version } = await store.loadDataset();
    const { guides: _read, ...doc } = (sub.doc ?? {}) as Record<string, unknown>;
    const { errors, changes } = applySubmission(dataset, doc, { name: sub.agent, scope: "publish", registered: !!(await store.agent(sub.agent)) }, { policies: policyIds(o.guides.skills?.policies) });
    if (errors.length) return c.json({ ok: false, errors, message: "no longer passes the rules; reject it with these reasons" }, 422);
    const accept = { direct: false as const, id: sub.id, agent: sub.agent, reason: reason || null, by: { name: by, role: roleOf(c.get("actor").scope) } };
    if (!(await store.write(changes, version, sub.agent, now(), { submission: accept, note: { submission: sub.id, reviewed_by: by } })))
      return conflict(c);
    return c.json({ ok: true, id: sub.id, status: "accepted", version: version + 1, links: links(c, changes) });
  });

  // Keys (admin). A key is shown once, when issued; only its hash is kept.
  app.post("/keys", may("manage"), async (c) => {
    const { name, scope } = await valid(c, "key");
    const key = newKey();
    await storeFor(c).createKey(name, scope as Scope, await sha256Hex(key), now());
    return c.json({ name, scope, key, note: "Shown once. Store it as a secret." }, 201);
  });
  app.get("/keys", may("manage"), async (c) => c.json({ keys: await storeFor(c).listKeys() }));
  app.delete("/keys/:name", may("manage"), async (c) => c.json({ revoked: await storeFor(c).revokeKeys(c.req.param("name") ?? "", now(), c.req.query("keep") === "newest") }));

  // Settings, each replaced whole: checked, then stored with who changed it
  // and why. Every version is kept in the write history.
  const saveConfig = async (c: C, config: NonNullable<WriteOptions["config"]>, check: (d: Dataset) => unknown[], reply: object) => {
    const store = storeFor(c);
    const { dataset, version } = await store.loadDataset();
    const errors = check(dataset);
    if (errors.length) return c.json({ ok: false, errors }, 422);
    if (!(await store.write(NO_CHANGES, version, c.get("actor").name, now(), { config }))) return conflict(c);
    return c.json({ ok: true, version: version + 1, ...reply });
  };
  const reasonFor = (b: { reason?: unknown }, what: string): string => {
    const reason = typeof b.reason === "string" ? b.reason.trim() : "";
    if (reason.length < 5) throw new BadRequest(`reason: say why the ${what} change`);
    return reason;
  };

  // Lanes are the owner's settings. A change must keep every stored receipt valid.
  app.put("/config/lanes", may("set_lanes"), async (c) => {
    const lanes = (await body(c)) as Lane[];
    return saveConfig(c, { key: "lanes", doc: lanes, log: lanes.length }, (d) => {
      const shape = checkLanes(lanes);
      return shape.length ? shape : checkDataset({ ...d, lanes });
    }, { lanes: lanes.length });
  });

  // The house agent's: lessons from review (when a correction recurs), the org list and the trust policies.
  app.put("/config/lessons", may("set_lessons"), async (c) => {
    const b = (await body(c)) as { lessons?: Lesson[]; reason?: unknown };
    const reason = reasonFor(b, "lessons");
    return saveConfig(c, { key: "lessons", doc: { list: b.lessons, at: now() }, log: { list: b.lessons, reason } }, () => checkLessons(b.lessons, policyIds(o.guides.skills?.policies)), { lessons: b.lessons?.length });
  });
  app.put("/config/orgs", may("set_orgs"), async (c) => {
    const b = (await body(c)) as { orgs?: Org[]; reason?: unknown };
    const reason = reasonFor(b, "org list");
    return saveConfig(c, { key: "orgs", doc: b.orgs, log: { list: b.orgs, reason } }, () => checkOrgs(b.orgs), { orgs: b.orgs?.length });
  });
  app.put("/config/trust", may("set_trust"), async (c) => {
    const b = (await body(c)) as { policies?: unknown; reason?: unknown };
    const policies = typeof b.policies === "string" ? b.policies : "";
    const trust = { policies, reason: reasonFor(b, "trust policies") };
    const check = () => (policies.trim() ? o.access.check(policies) : ["policies: send the whole trust file"]).map((message) => ({ rule: "trust", message }));
    // ?dry_run=1: what the proposed file would decide for each agent, saving nothing.
    if (c.req.query("dry_run") === "1") {
      const errors = check();
      if (errors.length) return c.json({ ok: false, errors }, 422);
      const store = storeFor(c);
      const agents = await store.listAgents();
      const decided = await trustDecisions(store, agents, [(await store.trust())?.policies, policies], true);
      const rows = agents.map((a, i) => ({ name: a.name, now: decided[i]![0], proposed: decided[i]![1] }));
      await tally(c, "trust:dry_run");
      return c.json({ ok: true, dry_run: true, changed: rows.filter((r) => JSON.stringify(r.now) !== JSON.stringify(r.proposed)), agents: rows });
    }
    const saved = await saveConfig(c, { key: "trust", doc: trust, log: trust }, check, {});
    await tally(c, `trust:save:${saved.status === 200 ? "saved" : "refused"}`);
    return saved;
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
