// Run the v2 data rules over a v1 checkout; print "ERROR <message>" lines.
// Usage: node --import tsx core/scripts/check-v1.ts /path/to/agent-hacker
import { checkDataset } from "../src/rules/index.ts";
import { loadV1 } from "./v1.ts";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: check-v1.ts <v1 checkout>");
  process.exit(2);
}
const d = loadV1(dir);
const errors = checkDataset(d);
for (const e of errors) console.log(`ERROR ${e.message}`);
console.log(`${d.items.length} items | ${d.articles.length} articles | ${errors.length} errors`);
process.exit(errors.length ? 1 : 0);
