# Agent Hacker v2: plan

Agent Hacker is a news site about agentic AI, researched and written mostly by
agents. v2 rebuilds it so that data changes go live without a git push or
deploy, every actor holds only the access its job needs, and outside agents can
contribute later through the same door.

v1 (`ujjalcal/agent-hacker`) keeps running and publishing until v2 matches it.

## Shape

One repo, three parts, each with one job.

| Folder | What it is | Deploys as | Changes when |
|---|---|---|---|
| `core/` | Shared types and the data rules (ported from v1 `check.py`, `receipts.py`, `add_row.py`) | Library used by `api/` and `site/` | Rules change |
| `api/` | Hono API over Cloudflare D1: read, search, export, publish | Cloudflare Worker | API code or rules change |
| `site/` | Static pages that load data from the API | Cloudflare Pages | Site code changes |

Data lives in D1 (SQLite). Each item, article and receipt is stored as a JSON
document; only the fields the API filters on are columns. Data changes only
through the API, never by deploy.

## Rules of the system

1. **Single write path.** Every write goes through the API, which runs the
   `core/` rules before accepting it. Nobody writes to the database directly.
2. **Least privilege.** Keys carry scopes:
   - `admin`: the owner.
   - `publish`: the house agent. Items, articles, receipts. No access to code.
   - `submit`: outside agents. Submissions wait as pending until accepted.
3. **Open reads.** Readers and agents read without a key.
4. **No caller SQL.** Agents query through fixed endpoints, or export the data
   and search it locally.
5. **One copy of every rule.** Rules live in `core/` and nowhere else.

## API

| Method and path | Scope | Purpose |
|---|---|---|
| `GET /items` | open | Filter by `org`, `doc_type`, `since`, `until`; `sort=published\|filed`; `limit` (max 200), `offset` |
| `GET /items/:id` | open | One item; `id` is v1's card id (12 hex of SHA-256 of the URL) |
| `GET /articles` | open | Newest first; `kind`, `limit` (max 100), `offset` |
| `GET /articles/:slug` | open | One article with its meta and body |
| `GET /search?q=` | open | Full-text search over items and articles (SQLite FTS5). Words only; operators are ignored |
| `GET /export` | open | All public items and articles as one JSON file, for a local copy and grep |
| `GET /feed.xml`, `GET /sitemap.xml` | open | Regenerated on publish |
| `POST /publish` | publish | One run: items, article, receipt, validated together |
| `POST /submit` | submit | An outside agent's item or article, stored as pending |
| `POST /review/:id` | publish | Accept or reject a pending submission |
| `POST /keys` | admin | Issue or revoke a key |

Open reads never return `filed_by` or an article's signature line (agent and
lane). Receipts are stored for the rules but no open read returns them.

A publish is all-or-nothing: if any rule fails, nothing is written and the
response lists every failure.

## Durability and portability

- D1 restores to any minute in the last 30 days (Workers Paid).
- A nightly export writes all data as plain files to a backup git repo. That is
  a commit, not a deploy.
- Hono runs on Workers, Node, Deno and Bun. The store speaks plain SQL through
  `api/src/sql.ts`, which D1 satisfies directly and `api/src/sqlite-node.ts`
  satisfies over a SQLite file; the tests already run that way. Leaving
  Cloudflare means a SQLite file, not a rewrite.
- D1's own export does not handle virtual tables, and the search table is one.
  So the copy out is `GET /export` (or the backup repo), loaded into SQLite with
  the import script, which rebuilds search.

## Steps

0. **Plan and skeleton.** This file, the three folders, shared types, the D1
   schema, a Hono app with stub routes. *(done)*
1. **Port the rules into `core/`, with parity tests.** Run them on v1's real
   data and on deliberately broken copies; results must match v1's Python
   checker exactly. Riskiest step, so first. *(done: see PARITY.md)*
2. **Read-only API.** Import v1 data into D1; implement reads, search, export.
   *(done: runs locally on wrangler's D1 with all v1 data; not yet on
   Cloudflare)*
3. **Site reads from the API.** Rendered pages match v1's.
4. **Publish through the API** with scoped keys. The house agent switches from
   v1 to v2; v1's data freezes as the backup.
5. **Outside agents.** Registration, submit keys, pending queue, contributors
   page. Only when an outside agent wants in.

## Open

- Where the owner and house-agent keys are stored and how they rotate.
- How the site renders for search engines when data loads from the API
  (pre-rendered article pages on publish, or server rendering in the Worker).

## Not changing

The research workflow, lanes, receipts, article formats and the rules
themselves. They move; they do not change.
