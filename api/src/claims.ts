// What the access policies promise, as claims for Cedar's symbolic analyzer
// (cedar symcc, with the cvc5 solver), run by npm run prove on the files in
// the repo. A trust file the house agent saves is checked by its text instead
// (access.ts forbidsNotScoped, dailyLimitOf here). Each claim names the files
// it needs; the caller runs the analyzer.
import { MAY_SEND, currentTrust, policyIds } from "./access.ts";

export interface Claim {
  claim: string;
  action: string;
  schema: string;
  /** The analyzer's subcommand and arguments; file names refer to `files`. */
  args: string[];
}

export interface ClaimSet {
  files: Record<string, string>;
  claims: Claim[];
  /** The daily limit found in the trust file (the Lean theorem's n), if any. */
  daily: number | null;
}

type Lower = (source: string, actionSchema: string, eventSchema?: string | null) => { cedar_policies: string; cedar_schema: string };

/**
 * The trust file's daily limit: a forbid on send for registered agents whose
 * only temporal condition counts "submitted" in the last 24 hours, at n or more.
 * Returns the policy's position and n, for the Lean premise.
 */
export function dailyLimitOf(source: string): { index: number; n: number } | null {
  const text = source.replace(/\/\/.*$/gm, "");
  const starts = [...text.matchAll(/(?:@\w+\("[^"]*"\)\s*)*\b(?:permit|forbid)\s*\(/g)].map((m) => m.index!);
  for (const [index, start] of starts.entries()) {
    const p = text.slice(start, starts[index + 1] ?? text.length);
    if (!/forbid\s*\(\s*principal\s*,\s*action\s*==\s*Action::"send"\s*,\s*resource\s*\)/.test(p)) continue;
    if ((p.match(/when\s+temporal/g) ?? []).length !== 1) continue;
    if (!/formerly within 24h \(Action::"submitted"::response\{\} && tp\(t\)\)/.test(p)) continue;
    const at = /==\s*n\s*&&\s*n\s*(>=|>)\s*(\d+)\s*\)/.exec(p);
    if (at) return { index, n: Number(at[2]) + (at[1] === ">" ? 1 : 0) };
  }
  return null;
}

const permitWhen = (cond: string) => `permit (principal, action, resource) when { ${cond} };`;

/** Claims about a trust file (Dogwood, lowered to Cedar: each history condition becomes a free boolean, so a claim holds for every history). */
export function trustClaims(trust: string, f: { trustSchema: string; events: string }, lower: Lower, isDefault: boolean): ClaimSet {
  const source = MAY_SEND + currentTrust(trust);
  const low = lower(source, f.trustSchema, f.events);
  const files: Record<string, string> = { "trust.cedar": low.cedar_policies, "trust.cedarschema": low.cedar_schema, "not-registered.cedar": permitWhen("!principal.registered") };
  const claims: Claim[] = [
    { claim: "the trust file never limits the owner or a house agent", action: "send", schema: "trust.cedarschema", args: ["implies", "--policies1", "not-registered.cedar", "--policies2", "trust.cedar"] },
  ];
  const daily = dailyLimitOf(source);
  if (daily && daily.n <= 100) {
    files["daily.cedar"] = permitWhen(`!(principal.registered && context.policy_${daily.index}__temporal_0)`);
    claims.push({ claim: `the trust file's "${policyIds(source)[daily.index]}" forbids every send at ${daily.n} in 24 hours (the Lean theorem's premise, so no agent ever exceeds ${daily.n})`, action: "send", schema: "trust.cedarschema", args: ["implies", "--policies1", "trust.cedar", "--policies2", "daily.cedar"] });
  }
  if (isDefault)
    claims.push({ claim: "the default trust file lets no outside agent publish without review, whatever its history", action: "publish_directly", schema: "trust.cedarschema", args: ["always-denies", "-p", "trust.cedar"] });
  return { files, claims, daily: daily && daily.n <= 100 ? daily.n : null };
}

/** Claims about the fixed policies (policies.cedar). */
export function fixedClaims(policies: string, schema: string): ClaimSet {
  const files: Record<string, string> = {
    "policies.cedar": policies,
    "policies.cedarschema": schema,
    "not-registered.cedar": permitWhen("!principal.registered"),
    "owner-or-house.cedar": permitWhen('principal.scope == "admin" || (principal.scope == "publish" && !principal.registered)'),
    "owner.cedar": permitWhen('principal.scope == "admin"'),
  };
  const claims: Claim[] = [];
  const implies = (claim: string, action: string, spec: string) => claims.push({ claim, action, schema: "policies.cedarschema", args: ["implies", "--policies1", "policies.cedar", "--policies2", spec] });
  for (const a of ["review", "set_trust", "set_orgs", "set_lessons", "manage", "backup"]) implies(`an outside agent never may ${a}, whatever its scope`, a, "not-registered.cedar");
  for (const a of ["review", "set_trust", "set_orgs", "set_lessons"]) implies(`only the owner or a house agent may ${a}`, a, "owner-or-house.cedar");
  implies("only the owner may manage keys", "manage", "owner.cedar");
  implies("only the owner may publish a correction unreviewed", "publish_correction", "owner.cedar");
  return { files, claims, daily: null };
}

/** The analyzer's command line for a claim (after `cedar`). */
export const symccArgs = (c: Claim, dir: string) => [
  "symcc", "--principal-type", "Key", "--action", `Action::"${c.action}"`, "--resource-type", "Site", "-s", `${dir}/${c.schema}`,
  ...c.args.map((a) => (/\.cedar(schema)?$/.test(a) ? `${dir}/${a}` : a)), "-f", "plain",
];
