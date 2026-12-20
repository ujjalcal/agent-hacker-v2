// Database changes, applied by the API itself on its first request after a
// deploy. A git push is the whole release: no token, no manual step.
//
// Rules for adding one:
// - Append to MIGRATIONS; never edit or reorder one that has shipped.
// - Each runs once, in one transaction, together with its row in
//   schema_migrations. If two Worker instances race, the second one's
//   transaction fails on that row and changes nothing.
// - Old code may run for a few seconds against the new schema while a deploy
//   rolls out, so keep each change readable and writable by the code before it.
// - schema.sql stays the base a new database starts from; these run on top.

import type { SqlDb } from "./sql.ts";

export interface Migration {
  name: string;
  statements: string[];
}

export const MIGRATIONS: Migration[] = [
  {
    // Every version of every submission is kept: revisions link to the one
    // they replace, decisions record who made them, and the database itself
    // refuses deletes and edits. A pending row may change status once.
    name: "0002-submission-history",
    statements: [
      `CREATE TABLE submissions_v2 (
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
      )`,
      `INSERT INTO submissions_v2 (id, agent, status, created_at, doc, reason)
         SELECT id, agent, status, created_at, doc, reason FROM submissions`,
      // Accepted work already names its reviewer in the write log.
      `UPDATE submissions_v2 SET
         decided_by = (SELECT json_extract(summary, '$.reviewed_by') FROM writes WHERE json_extract(summary, '$.submission') = submissions_v2.id),
         decided_at = (SELECT at FROM writes WHERE json_extract(summary, '$.submission') = submissions_v2.id)
       WHERE status = 'accepted'`,
      `UPDATE submissions_v2 SET decided_role = CASE
         WHEN decided_by = 'admin' THEN 'editor'
         WHEN decided_by IS NOT NULL THEN 'house agent' END`,
      `DROP TABLE submissions`,
      `ALTER TABLE submissions_v2 RENAME TO submissions`,
      `CREATE INDEX submissions_status ON submissions (status, created_at)`,
      `CREATE INDEX submissions_agent ON submissions (agent, created_at)`,
      `CREATE INDEX submissions_revises ON submissions (revises)`,
      `CREATE TRIGGER submissions_never_deleted BEFORE DELETE ON submissions
       BEGIN SELECT RAISE(ABORT, 'submissions are kept forever'); END`,
      `CREATE TRIGGER submissions_decided_once BEFORE UPDATE ON submissions
       WHEN OLD.status <> 'pending'
         OR NEW.id IS NOT OLD.id OR NEW.agent IS NOT OLD.agent OR NEW.created_at IS NOT OLD.created_at
         OR NEW.doc IS NOT OLD.doc OR NEW.revises IS NOT OLD.revises
       BEGIN SELECT RAISE(ABORT, 'a submission is decided once and never edited'); END`,
      `CREATE TRIGGER writes_never_deleted BEFORE DELETE ON writes
       BEGIN SELECT RAISE(ABORT, 'the write log is kept forever'); END`,
      `CREATE TRIGGER writes_never_edited BEFORE UPDATE ON writes
       BEGIN SELECT RAISE(ABORT, 'the write log is never edited'); END`,
    ],
  },
];

const done = new WeakMap<object, Promise<void>>();

/** Apply every migration this database has not had yet. Once per database object. */
export function migrate(db: SqlDb): Promise<void> {
  let p = done.get(db);
  if (!p) {
    p = run(db).catch((err) => {
      done.delete(db); // try again on the next request
      throw err;
    });
    done.set(db, p);
  }
  return p;
}

async function run(db: SqlDb): Promise<void> {
  await db.prepare("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)").run();
  const applied = async () =>
    new Set((await db.prepare("SELECT name FROM schema_migrations").all<{ name: string }>()).results.map((r) => r.name));
  let have = await applied();
  for (const m of MIGRATIONS) {
    if (have.has(m.name)) continue;
    try {
      await db.batch([
        db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").bind(m.name, new Date().toISOString()),
        ...m.statements.map((s) => db.prepare(s)),
      ]);
    } catch (err) {
      have = await applied();
      if (!have.has(m.name)) throw err; // a real failure, not another instance winning the race
    }
  }
}
