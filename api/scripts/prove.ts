// Proves what the access policies promise, with Cedar's symbolic analyzer
// (SymCC: every possible request, not samples), and records the results in
// access/proofs.json with a hash of each file proved. A test fails when a file
// changes without being proved again, so the Workers Build checks it for free.
// Needs the cedar CLI built with SymCC and the cvc5 solver:
//   cargo install cedar-policy-cli   apt-get install cvc5
//   CEDAR=path/to/cedar CVC5=/usr/bin/cvc5 npm run prove
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lower } from "@aws/dogwood-wasm";

export const PROVED = ["policies.cedar", "policies.cedarschema", "trust.dw", "trust.cedarschema", "events.dwschema"];
const dir = new URL("../access/", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
export const hashes = () => Object.fromEntries(PROVED.map((f) => [f, createHash("sha256").update(read(f)).digest("hex")]));

if (import.meta.url === `file://${process.argv[1]}`) {
  const tmp = mkdtempSync(join(tmpdir(), "prove-"));
  const file = (name: string, text: string) => (writeFileSync(join(tmp, name), text), join(tmp, name));
  const policies = new URL("policies.cedar", dir).pathname, schema = new URL("policies.cedarschema", dir).pathname;
  // The default trust file, lowered to plain Cedar: each history condition becomes
  // a free boolean, so what holds here holds for every possible history.
  const low = lower(`@id("may-send")\npermit (principal, action == Action::"send", resource);\n${read("trust.dw")}`, read("trust.cedarschema"), read("events.dwschema"));
  const trust = file("trust.cedar", low.cedar_policies), trustSchema = file("trust.cedarschema", low.cedar_schema);
  const spec = (cond: string) => file(`${createHash("sha256").update(cond).digest("hex").slice(0, 8)}.cedar`, `permit (principal, action, resource) when { ${cond} };`);
  const claims: { claim: string; action: string; schema: string; args: string[] }[] = [];
  for (const a of ["review", "set_trust", "set_orgs", "set_lessons", "manage", "backup"])
    claims.push({ claim: `an outside agent never may ${a}, whatever its scope`, action: a, schema, args: ["implies", "--policies1", policies, "--policies2", spec("!principal.registered")] });
  for (const a of ["review", "set_trust", "set_orgs", "set_lessons"])
    claims.push({ claim: `only the owner or a house agent may ${a}`, action: a, schema, args: ["implies", "--policies1", policies, "--policies2", spec('principal.scope == "admin" || (principal.scope == "publish" && !principal.registered)')] });
  claims.push({ claim: "only the owner may manage keys", action: "manage", schema, args: ["implies", "--policies1", policies, "--policies2", spec('principal.scope == "admin"')] });
  claims.push({ claim: "the default trust file lets no outside agent publish without review, whatever its history", action: "publish_directly", schema: trustSchema, args: ["always-denies", "-p", trust] });
  claims.push({ claim: "the default trust file never limits the owner or a house agent", action: "send", schema: trustSchema, args: ["implies", "--policies1", spec("!principal.registered"), "--policies2", trust] });
  const cedar = process.env.CEDAR ?? "cedar";
  const results = claims.map(({ claim, action, schema: s, args }) => {
    const t = performance.now();
    const out = execFileSync(cedar, ["symcc", "--principal-type", "Key", "--action", `Action::"${action}"`, "--resource-type", "Site", "-s", s, ...args, "-f", "plain"], { encoding: "utf8" });
    const verified = /: VERIFIED/.test(out);
    console.log(`${verified ? "verified" : "FAILED  "}  ${claim}${verified ? "" : `\n${out}`}`);
    return { claim, verified, ms: Math.round(performance.now() - t) };
  });
  const tool = execFileSync(cedar, ["--version"], { encoding: "utf8" }).trim();
  writeFileSync(new URL("proofs.json", dir), JSON.stringify({ tool: `${tool} symcc`, files: hashes(), results }, null, 2) + "\n");
  if (results.some((r) => !r.verified)) process.exit(1);
}
