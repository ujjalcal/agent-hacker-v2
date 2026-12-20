// SqlDb over a SQLite file with node:sqlite. Used by tests and scripts, and
// the way off Cloudflare: the same store and routes run on Node over a file
// made from a D1 export. Never imported by the Worker.

import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SqlDb, SqlStmt } from "./sql.ts";

export function sqliteDb(path = ":memory:"): SqlDb & { exec(sql: string): void; close(): void } {
  const db = new DatabaseSync(path);
  const stmt = (sql: string, params: unknown[] = []): SqlStmt & { runSync(): void } => {
    const p = () => db.prepare(sql);
    const args = params as SQLInputValue[];
    return {
      bind: (...values) => stmt(sql, values),
      all: async <T>() => ({ results: p().all(...args).map((r) => ({ ...r }) as T) }),
      first: async <T>() => {
        const r = p().get(...args);
        return r ? ({ ...r } as T) : null;
      },
      run: async () => p().run(...args),
      runSync: () => void p().run(...args),
    };
  };
  return {
    prepare: (sql) => stmt(sql),
    batch: async (stmts) => {
      db.exec("BEGIN");
      try {
        for (const s of stmts) (s as ReturnType<typeof stmt>).runSync();
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
  };
}
