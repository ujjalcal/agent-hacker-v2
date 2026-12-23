// Who published an item: the org list. Items keep the org text they were
// filed with ("Others/Cloudflare"); the list says what each one is. Kinds
// follow schema.org types, so their meaning is a standard, not ours.

import { Validator } from "@cfworker/json-schema";
import type { RuleError } from "./types.ts";

/** Kinds of publisher, each a schema.org type. */
export const ORG_KINDS = {
  lab: "ResearchOrganization",
  company: "Corporation",
  university: "CollegeOrUniversity",
  government: "GovernmentOrganization",
  nonprofit: "NGO",
  project: "SoftwareSourceCode",
  person: "Person",
  event: "Event",
  /** A cluster of work with no single publisher (filing.md: Others/<topic>). */
  topic: "DefinedTerm",
} as const;
export type OrgKind = keyof typeof ORG_KINDS;

/** What a company does. */
export const INDUSTRIES = [
  "AI tools", "Developer tools", "Cloud & infrastructure", "Hardware", "Enterprise software", "Security",
  "Finance", "Legal", "Commerce", "Transport", "Media", "Health", "Consulting",
] as const;

export interface Org {
  name: string;
  kind: OrgKind;
  /** Companies only. */
  industry?: (typeof INDUSTRIES)[number];
  /** Other org texts on stored items that mean this org ("Others/<name>" needs none). */
  aliases?: string[];
}

export const ORGS_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Agent Hacker org list (PUT /api/config/orgs)",
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["name", "kind"],
    properties: {
      name: { type: "string", pattern: "^(?!Others/)\\S(.*\\S)?$", maxLength: 80, description: "The org's plain name, without Others/." },
      kind: { enum: Object.keys(ORG_KINDS), description: `One of ${Object.keys(ORG_KINDS).join(", ")}.` },
      industry: { enum: [...INDUSTRIES], description: `For companies: one of ${INDUSTRIES.join(", ")}.` },
      aliases: { type: "array", items: { type: "string", minLength: 1 }, description: "Other org texts that mean this org." },
    },
    if: { properties: { kind: { not: { const: "company" } } } },
    then: { not: { required: ["industry"] } },
  },
} as const;

const validator = new Validator(ORGS_SCHEMA as object, "2020-12", false);

const key = (s: string) => s.replace(/^Others\//, "").trim().toLowerCase();

/** Problems with an org list: its schema, then names and aliases that clash. */
export function checkOrgs(list: unknown): RuleError[] {
  const r = validator.validate(list);
  if (!r.valid)
    return r.errors.filter((e) => !/^(items|properties|\$ref|if|then|allOf)$/.test(e.keyword)).map((e) => ({ rule: "orgs", message: `${e.instanceLocation.replace(/^#/, "") || "/"}: ${e.error}` }));
  const seen = new Map<string, number>();
  const out: RuleError[] = [];
  (list as Org[]).forEach((o, i) => {
    for (const s of [o.name, ...(o.aliases ?? [])]) {
      const k = key(s), at = seen.get(k);
      if (at !== undefined && at !== i) out.push({ rule: "orgs", message: `${s} names both ${(list as Org[])[at]!.name} and ${o.name}` });
      seen.set(k, i);
    }
  });
  return out;
}

export interface OrgInfo {
  name: string;
  /** "unsorted" until the list has an entry for it. */
  kind: OrgKind | "unsorted";
  industry?: string;
}

/** Look up an item's org text: by name or alias, ignoring "Others/" and case. */
export function orgIndex(list: readonly Org[]): (org: string) => OrgInfo {
  const byKey = new Map<string, OrgInfo>();
  for (const o of list) {
    const info: OrgInfo = o.industry ? { name: o.name, kind: o.kind, industry: o.industry } : { name: o.name, kind: o.kind };
    for (const s of [o.name, ...(o.aliases ?? [])]) byKey.set(key(s), info);
  }
  return (org) => byKey.get(key(org)) ?? { name: org.replace(/^Others\//, ""), kind: "unsorted" };
}
