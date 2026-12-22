// Speed and size of each rules technology, measured here because a Worker's
// clock does not move while it computes. Writes lab/measured.json, which the
// lab page (/lab) shows. Run after changing a policy engine or rule:
//   npm run measure
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { access } from "../test/access.ts";
import { fresh } from "../../core/src/rules/fresh.js";

const require = createRequire(import.meta.url);
const gz = (path: string) => gzipSync(readFileSync(path)).length;
const lines = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8").split("\n").filter((l) => l.trim()).length;
const time = (n: number, f: () => unknown) => {
  f();
  const t = performance.now();
  for (let i = 0; i < n; i++) f();
  return Number(((performance.now() - t) / n).toFixed(3));
};

const scout = { name: "scout", scope: "submit" as const, registered: true };
const house = { name: "chatgpt", scope: "publish" as const, registered: false };
const at = new Date("2026-12-22T12:00:00Z");
const history = (n: number) => Array.from({ length: n }, (_, i) => ({ action: (["submitted", "accepted", "rejected"] as const)[i % 3]!, at: new Date(at.getTime() - (n - i) * 3600_000).toISOString() }));
const ctx = { pending: 1, today: 3 };

const out = join(mkdtempSync(join(tmpdir(), "measure-")), "b");
const dry = execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", out], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const bundle = /Total Upload: ([\d.]+) KiB \/ gzip: ([\d.]+) KiB/.exec(dry);

const measured = {
  measured_at: new Date().toISOString().slice(0, 10),
  where: `Node ${process.version} on the build machine; a Worker is usually slower`,
  ms: {
    cedar_decision: time(500, () => access.allows(house, "review")),
    dogwood_decision_0_events: time(50, () => access.allows(scout, "send", { context: ctx, history: [], at })),
    dogwood_decision_30_events: time(50, () => access.allows(scout, "send", { context: ctx, history: history(30), at })),
    dogwood_decision_300_events: time(20, () => access.allows(scout, "send", { context: ctx, history: history(300), at })),
    catala_fresh_per_item: time(5000, () => fresh("2026-12-02", "2026-12-23", "2026-12-23", false, 2026, 12)),
  },
  lines: {
    lean_model: lines("../access/lean/AgentHacker/Limit.lean"),
    history_code_modelled: lines("../src/history.ts"),
    trust_dw: lines("../access/trust.dw"),
    policies_cedar: lines("../access/policies.cedar"),
    catala_fresh: lines("../../core/rules/fresh.catala_en"),
  },
  gzip_kb: {
    api_bundle: bundle ? Number(bundle[2]) : null,
    cedar_wasm: Math.round(gz(require.resolve("@cedar-policy/cedar-wasm/web/cedar_wasm_bg.wasm")) / 1024),
    dogwood_wasm: Math.round(gz(require.resolve("@aws/dogwood-wasm/dogwood_wasm_bg.wasm")) / 1024),
    catala_fresh_js: Math.round(gz(new URL("../../core/src/rules/fresh.js", import.meta.url).pathname) / 1024),
  },
};
writeFileSync(new URL("../lab/measured.json", import.meta.url), JSON.stringify(measured, null, 2) + "\n");
console.log(JSON.stringify(measured, null, 2));
