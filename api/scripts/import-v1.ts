// Import a v1 checkout into the API's database.
//
//   npm run import-v1 -w api -- <v1-dir> --sql out.sql     # for wrangler d1 execute --file (replaces existing data)
//   npm run import-v1 -w api -- <v1-dir> --sqlite out.db   # a SQLite file (local, or off Cloudflare)
//
// The v1 data must pass the core rules first; nothing invalid is imported.

import { readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkDataset } from "@agent-hacker/core";
import { loadV1 } from "../../core/scripts/v1.ts";
import { articleRows, itemRows, receiptRows, toSqlText } from "../src/load.ts";
import { sqliteDb } from "../src/sqlite-node.ts";

const SCHEMA = fileURLToPath(new URL("../schema.sql", import.meta.url));

const [dir, mode, out] = process.argv.slice(2);
if (!dir || !out || (mode !== "--sql" && mode !== "--sqlite")) {
  console.error("usage: import-v1 <v1-dir> --sql <file.sql> | --sqlite <file.db>");
  process.exit(2);
}

const data = loadV1(dir);
const errors = checkDataset(data);
if (errors.length) {
  for (const e of errors) console.error(`${e.rule}: ${e.message}`);
  console.error(`${errors.length} rule errors; nothing imported`);
  process.exit(1);
}

const rows = [...(await itemRows(data.items)), ...articleRows(data.articles), ...receiptRows(data.receipts)];

// v1 is the source of truth until step 4, so an import replaces what is there.
const CLEAR = ["items", "articles", "receipts", "search"].map((t) => ({ sql: `DELETE FROM ${t}`, args: [] }));

if (mode === "--sql") {
  writeFileSync(out, toSqlText([...CLEAR, ...rows]));
} else {
  if (existsSync(out)) rmSync(out);
  const db = sqliteDb(out);
  db.exec(readFileSync(SCHEMA, "utf8"));
  await db.batch(rows.map((r) => db.prepare(r.sql).bind(...r.args)));
  db.close();
}
console.log(`${data.items.length} items, ${data.articles.length} articles, ${data.receipts.length} receipts -> ${out}`);
