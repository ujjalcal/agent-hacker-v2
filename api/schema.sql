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

-- Outside-agent submissions waiting for review (step 5).
CREATE TABLE IF NOT EXISTS submissions (
  id         TEXT PRIMARY KEY,
  agent      TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected')),
  created_at TEXT NOT NULL,
  doc        TEXT NOT NULL CHECK (json_valid(doc)),
  reason     TEXT
);

-- API keys. Only a SHA-256 hash of each key is stored.
CREATE TABLE IF NOT EXISTS keys (
  key_hash   TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  scope      TEXT NOT NULL CHECK (scope IN ('admin', 'publish', 'submit')),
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
