// Proves what the access policies promise, and records the results in
// access/proofs.json with a hash of each file proved. A test fails when one of
// these files changes without being proved again, so the Workers Build checks
// it for free. Two provers:
// - Cedar's symbolic analyzer (SymCC, with the cvc5 solver): the claims in
//   src/claims.ts, for every possible request.
// - Lean: access/lean/AgentHacker/Limit.lean, the daily limit over every
//   history, given the premise that the analyzer checks in trust.dw.
// Needs: cargo install cedar-policy-cli; apt-get install cvc5; Lean 4 (lake).
//   CEDAR=path/to/cedar CVC5=/usr/bin/cvc5 npm run prove
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lower } from "@aws/dogwood-wasm";
import { fixedClaims, trustClaims, symccArgs, type ClaimSet } from "../src/claims.ts";

export const PROVED = [
  "access/policies.cedar", "access/policies.cedarschema", "access/trust.dw", "access/trust.cedarschema", "access/events.dwschema",
  "access/lean/AgentHacker/Limit.lean", "access/lean/AgentHacker/Topic.lean", "access/lean/AgentHacker/Write.lean", "access/lean/AgentHacker/Work.lean",
  "access/lean/Diff.lean", "access/lean/diff.json", "access/lean/WorkDiff.lean", "access/lean/work.json", "src/history.ts", "src/claims.ts",
];

/**
 * Send sequences for the model-versus-code check: times in seconds on a
 * 10-minute grid (so sends exactly 24 hours apart happen), bursts past the
 * cap, and one sequence that probes the 24-hour boundary exactly.
 */
/**
 * Event sequences for the Work model: two outside agents, three links, sends
 * (mostly filed by the sender), revisions, reviews, withdrawals and
 * corrections, some naming submissions or links that do not exist.
 */
export function workCases(): string[][] {
  let seed = 424242;
  const rand = (n: number) => Math.floor(((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) * n);
  // k: a submission by rank from the newest (0 = newest; now and then past the oldest).
  return Array.from({ length: 10 }, () =>
    Array.from({ length: 40 }, () => {
      const a = rand(2), by = rand(10) < 8 ? a : 1 - a, k = rand(8) ? rand(3) : 9, r = rand(20);
      if (r < 6) return `S ${a} ${rand(3)} ${by}`;
      if (r < 9) return `V ${a} ${k} ${by}`;
      if (r < 14) return `A ${k}`;
      if (r < 16) return `J ${k}`;
      if (r < 18) return `W ${a} ${k}`;
      return `C ${a} ${rand(3)}`;
    }),
  );
}

export function diffCases(): number[][] {
  let seed = 20261223;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const cases = Array.from({ length: 8 }, () => Array.from({ length: 220 }, () => Math.floor(rand() * 300) * 600).sort((a, b) => a - b));
  cases.push([...Array(100).fill(0), 86399, 86400, 86401]);
  return cases;
}
const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
export const hashes = () => Object.fromEntries(PROVED.map((f) => [f, createHash("sha256").update(read(f)).digest("hex")]));

if (import.meta.url === `file://${process.argv[1]}`) {
  const cedar = process.env.CEDAR ?? "cedar";
  const run = (set: ClaimSet) => {
    const dir = mkdtempSync(join(tmpdir(), "prove-"));
    for (const [name, text] of Object.entries(set.files)) writeFileSync(join(dir, name), text);
    return set.claims.map((c) => {
      const t = performance.now();
      const out = execFileSync(cedar, symccArgs(c, dir), { encoding: "utf8" });
      const verified = /: VERIFIED/.test(out);
      console.log(`${verified ? "verified" : "FAILED  "}  ${c.claim}${verified ? "" : `\n${out}`}`);
      return { claim: c.claim, verified, ms: Math.round(performance.now() - t) };
    });
  };
  const trust = trustClaims(read("access/trust.dw"), { trustSchema: read("access/trust.cedarschema"), events: read("access/events.dwschema") }, lower, true);
  const results = [...run(fixedClaims(read("access/policies.cedar"), read("access/policies.cedarschema"))), ...run(trust)];
  // Lean: the daily limit over every history.
  const leanDir = new URL("../access/lean/", import.meta.url).pathname;
  const t = performance.now();
  let lean: { theorem: string; verified: boolean; ms: number; version: string; also?: string[] };
  try {
    const out = execFileSync("lake", ["build"], { cwd: leanDir, encoding: "utf8" });
    const sorry = /declaration uses 'sorry'/.test(out);
    lean = { theorem: `AgentHacker.never_over: with the daily cap in policies.cedar (n = 100), no agent ever has more than n sends in any 24 hours, over every sequence of requests decided one at a time`, verified: !sorry, ms: Math.round(performance.now() - t), version: execFileSync("lean", ["--version"], { encoding: "utf8" }).trim().split(",")[0]!,
      also: [
        "AgentHacker.Topic.one_per_topic: no two live articles ever share a day and a topic tag, whatever the order of submits, revisions and reviews (core/rules/publish.catala_en)",
        "AgentHacker.Write.one_at_a_time: any rule a single checked write keeps holds after every interleaving of reads and commits by any number of writers; without the version check it fails (without_the_check)",
        "AgentHacker.Work.decided_once: a decided submission never changes again, nothing is deleted, and the only moves are from waiting, for every sequence of sends, revisions, reviews and withdrawals",
        "AgentHacker.Work.filed_by_kept: once a link is live, who filed it never changes, for every later sequence of events by outside agents, corrections included",
      ] };
  } catch (e) {
    lean = { theorem: "AgentHacker.never_over", verified: false, ms: Math.round(performance.now() - t), version: String(e).slice(0, 200) };
  }
  console.log(`${lean.verified ? "verified" : "FAILED  "}  ${lean.theorem} (Lean, ${lean.ms} ms)`);
  // The model, run on concrete sequences: a test replays them through the real API.
  execFileSync("lake", ["build", "diff"], { cwd: leanDir, encoding: "utf8" });
  const cases = diffCases();
  const out = execFileSync(join(leanDir, ".lake/build/bin/diff"), { input: cases.map((c) => c.join(" ")).join("\n") + "\n", encoding: "utf8" });
  const recorded = out.trim().split("\n").map((l) => (l.trim() ? l.trim().split(" ").map(Number) : []));
  writeFileSync(new URL("../access/lean/diff.json", import.meta.url), JSON.stringify({ cases, recorded }) + "\n");
  execFileSync("lake", ["build", "workdiff"], { cwd: leanDir, encoding: "utf8" });
  const work = workCases();
  const said = execFileSync(join(leanDir, ".lake/build/bin/workdiff"), { input: work.map((c) => c.join(";")).join("\n") + "\n", encoding: "utf8" }).trim().split("\n");
  writeFileSync(new URL("../access/lean/work.json", import.meta.url), JSON.stringify({ cases: work, model: said }, null, 1) + "\n");
  const tool = execFileSync(cedar, ["--version"], { encoding: "utf8" }).trim();
  writeFileSync(new URL("../access/proofs.json", import.meta.url), JSON.stringify({ tool: `${tool} symcc`, files: hashes(), results, lean }, null, 2) + "\n");
  if (results.some((r) => !r.verified) || !lean.verified) process.exit(1);
}
