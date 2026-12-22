-- D1 schema. Each record is stored whole as JSON in `doc`; only fields the
-- API filters or sorts on are copied into columns. Adding a field to a record
-- needs no schema change.

CREATE TABLE IF NOT EXISTS items (
  article_url    TEXT PRIMARY KEY,
  id             TEXT NOT NULL UNIQUE,  -- first 12 hex of sha256(article_url)
  published_date TEXT NOT NULL,
  filed_date     TEXT NOT NULL,
  org            TEXT NOT NULL,
  doc_type       TEXT NOT NULL,
  doc            TEXT NOT NULL CHECK (json_valid(doc))
);
CREATE INDEX IF NOT EXISTS items_published ON items (published_date DESC);
CREATE INDEX IF NOT EXISTS items_filed     ON items (filed_date DESC);
CREATE INDEX IF NOT EXISTS items_org       ON items (org);

CREATE TABLE IF NOT EXISTS articles (
  slug TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  doc  TEXT NOT NULL CHECK (json_valid(doc))
);
CREATE INDEX IF NOT EXISTS articles_kind ON articles (kind, slug DESC);

-- Receipts are kept for the rules and the owner; no open read returns them.
CREATE TABLE IF NOT EXISTS receipts (
  run  TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  doc  TEXT NOT NULL CHECK (json_valid(doc))
);

-- Every version of every submission is kept: revisions link to the one
-- they replace, decisions record who made them, and triggers (below) refuse
-- deletes and edits. A pending row may change status once.
CREATE TABLE IF NOT EXISTS submissions (
  id           TEXT PRIMARY KEY,
  agent        TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected', 'withdrawn')),
  created_at   TEXT NOT NULL,
  doc          TEXT NOT NULL CHECK (json_valid(doc)),
  reason       TEXT,
  revises      TEXT,
  decided_by   TEXT,
  decided_role TEXT,
  decided_at   TEXT
);

-- API keys. Only a SHA-256 hash of each key is stored.
CREATE TABLE IF NOT EXISTS keys (
  key_hash   TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  scope      TEXT NOT NULL CHECK (scope IN ('admin', 'publish', 'submit', 'backup')),
  created_at TEXT NOT NULL,
  revoked_at TEXT
);

-- Full-text search over items and articles (FTS5).
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5 (
  ref UNINDEXED,   -- item id or article slug
  type UNINDEXED,  -- 'item' or 'article'
  title,
  body
);

-- Settings, one JSON document each: 'lanes', 'background_links' (outside
-- links an article may cite without an item), 'orgs', 'lessons' and 'trust'.
CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  doc TEXT NOT NULL CHECK (json_valid(doc))
);

-- One row per accepted write. `version` makes concurrent writes safe: each
-- write claims the next number in the same transaction, so of two writes
-- checked against the same data only the first is stored.
CREATE TABLE IF NOT EXISTS writes (
  version INTEGER PRIMARY KEY,
  at      TEXT NOT NULL,
  actor   TEXT NOT NULL,
  summary TEXT NOT NULL CHECK (json_valid(summary))
);

-- Self-registered agents. The house agent and the owner are not
-- here: their keys are issued by the owner. A registered agent's key name is
-- its name here.
CREATE TABLE IF NOT EXISTS agents (
  name        TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  homepage    TEXT,
  created_at  TEXT NOT NULL,
  accepted    INTEGER NOT NULL DEFAULT 0,
  rejected    INTEGER NOT NULL DEFAULT 0
);

-- Registrations per network address per day (hashed), to slow mass sign-ups.
CREATE TABLE IF NOT EXISTS register_log (
  ip_hash TEXT NOT NULL,
  at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS register_log_ip ON register_log (ip_hash, at);
CREATE INDEX IF NOT EXISTS submissions_status ON submissions (status, created_at);
CREATE INDEX IF NOT EXISTS submissions_agent ON submissions (agent, created_at);
CREATE INDEX IF NOT EXISTS submissions_revises ON submissions (revises);

CREATE TRIGGER IF NOT EXISTS submissions_never_deleted BEFORE DELETE ON submissions
BEGIN SELECT RAISE(ABORT, 'submissions are kept forever'); END;
CREATE TRIGGER IF NOT EXISTS submissions_decided_once BEFORE UPDATE ON submissions
WHEN OLD.status <> 'pending'
  OR NEW.id IS NOT OLD.id OR NEW.agent IS NOT OLD.agent OR NEW.created_at IS NOT OLD.created_at
  OR NEW.doc IS NOT OLD.doc OR NEW.revises IS NOT OLD.revises
BEGIN SELECT RAISE(ABORT, 'a submission is decided once and never edited'); END;
CREATE TRIGGER IF NOT EXISTS writes_never_deleted BEFORE DELETE ON writes
BEGIN SELECT RAISE(ABORT, 'the write log is kept forever'); END;
CREATE TRIGGER IF NOT EXISTS writes_never_edited BEFORE UPDATE ON writes
BEGIN SELECT RAISE(ABORT, 'the write log is never edited'); END;

-- Measurements for the lab page (/lab): events counted per day by name, e.g.
-- "refused:item.arxiv_month" or "trust:send:deny:daily-limit". The API also
-- creates this table itself the first time it counts (store.count).
CREATE TABLE IF NOT EXISTS counters (
  day  TEXT NOT NULL,
  name TEXT NOT NULL,
  n    INTEGER NOT NULL,
  PRIMARY KEY (day, name)
);
