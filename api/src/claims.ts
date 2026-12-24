// What the access policies promise, as claims for Cedar's symbolic analyzer
// (cedar symcc, with the cvc5 solver), run by npm run prove on the files in
// the repo. A trust file the house agent saves is checked by its text instead
// (access.ts forbidsNotScoped). Each claim names the files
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
}

type Lower = (source: string, actionSchema: string, eventSchema?: string | null) => { cedar_policies: string; cedar_schema: string };

const permitWhen = (cond: string) => `permit (principal, action, resource) when { ${cond} };`;

/** Claims about a trust file (Dogwood, lowered to Cedar: each history condition becomes a free boolean, so a claim holds for every history). */
export function trustClaims(trust: string, f: { trustSchema: string; events: string }, lower: Lower, isDefault: boolean): ClaimSet {
  const source = MAY_SEND + currentTrust(trust);
  const low = lower(source, f.trustSchema, f.events);
  const files: Record<string, string> = { "trust.cedar": low.cedar_policies, "trust.cedarschema": low.cedar_schema, "not-registered.cedar": permitWhen("!principal.registered") };
  const claims: Claim[] = [
    { claim: "the trust file never limits the owner or a house agent", action: "send", schema: "trust.cedarschema", args: ["implies", "--policies1", "not-registered.cedar", "--policies2", "trust.cedar"] },
  ];
  if (isDefault)
    claims.push({ claim: "the default trust file lets no outside agent publish without review, whatever its history", action: "publish_directly", schema: "trust.cedarschema", args: ["always-denies", "-p", "trust.cedar"] });
  return { files, claims };
}

/** Claims about the fixed policies (policies.cedar). */
export function fixedClaims(policies: string, schema: string): ClaimSet {
  const files: Record<string, string> = {
    "policies.cedar": policies,
    "policies.cedarschema": schema,
    "not-registered.cedar": permitWhen("!principal.registered"),
    "owner-or-house.cedar": permitWhen('principal.scope == "admin" || (principal.scope == "publish" && !principal.registered)'),
    "owner.cedar": permitWhen('principal.scope == "admin"'),
    "under-cap.cedar": permitWhen("!(principal.registered && context.today >= 100)"),
    "desk-or-owner.cedar": permitWhen('principal.scope == "desk" || principal.scope == "admin"'),
    "not-desk.cedar": permitWhen('principal.scope != "desk"'),
  };
  const claims: Claim[] = [];
  const implies = (claim: string, action: string, spec: string) => claims.push({ claim, action, schema: "policies.cedarschema", args: ["implies", "--policies1", "policies.cedar", "--policies2", spec] });
  for (const a of ["review", "set_trust", "set_orgs", "set_lanes", "set_lessons", "write_conclusion", "manage", "backup"]) implies(`an outside agent never may ${a}, whatever its scope`, a, "not-registered.cedar");
  for (const a of ["review", "set_trust", "set_orgs", "set_lanes", "set_lessons", "write_conclusion"]) implies(`only the owner or a house agent may ${a}`, a, "owner-or-house.cedar");
  implies("only the owner may manage keys", "manage", "owner.cedar");
  implies("only the owner may publish a correction unreviewed", "publish_correction", "owner.cedar");
  implies("only the desk or the owner may publish Highlights", "publish_highlights", "desk-or-owner.cedar");
  for (const a of ["submit", "send", "correct", "publish_directly", "publish_correction", "review", "set_trust", "set_orgs", "set_lanes", "set_lessons", "write_conclusion", "manage", "backup"]) implies(`the desk never may ${a}`, a, "not-desk.cedar");
  implies("an outside agent never sends at 100 in 24 hours, whatever the trust policies say (the Lean theorem's premise)", "send", "under-cap.cedar");
  return { files, claims };
}

/** The analyzer's command line for a claim (after `cedar`). */
export const symccArgs = (c: Claim, dir: string) => [
  "symcc", "--principal-type", "Key", "--action", `Action::"${c.action}"`, "--resource-type", "Site", "-s", `${dir}/${c.schema}`,
  ...c.args.map((a) => (/\.cedar(schema)?$/.test(a) ? `${dir}/${a}` : a)), "-f", "plain",
];
