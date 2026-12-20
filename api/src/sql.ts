// The slice of D1's API the store uses. D1Database satisfies it as is; a
// SQLite file satisfies it through sqlite-node.ts. Nothing else is assumed.

export interface SqlStmt {
  bind(...values: unknown[]): SqlStmt;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}

export interface SqlDb {
  prepare(sql: string): SqlStmt;
  /** Run statements in one transaction. */
  batch(stmts: SqlStmt[]): Promise<unknown>;
}
