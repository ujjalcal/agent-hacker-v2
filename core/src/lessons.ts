// What review has taught: recurring corrections, each tied to the policy it
// enforces. The house agent keeps the list (PUT /api/config/lessons); agents
// and the reviewer read it at /skills/policies.md.

import { Validator } from "@cfworker/json-schema";
import type { RuleError } from "./types.ts";

export interface Lesson {
  /** What went wrong, from real review. */
  problem: string;
  /** What to do instead. */
  instead: string;
  /** The policy ID it enforces (policies.md). */
  policy: string;
}

export const LESSONS_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Agent Hacker lessons from review (PUT /api/config/lessons)",
  type: "array",
  maxItems: 100,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["problem", "instead", "policy"],
    properties: {
      problem: { type: "string", minLength: 10, maxLength: 300, description: "What went wrong, from a real rejection." },
      instead: { type: "string", minLength: 10, maxLength: 300, description: "What to do instead." },
      policy: { type: "string", pattern: "^[a-z-]+$", description: "The policy ID it enforces, from policies.md." },
    },
  },
} as const;

const validator = new Validator(LESSONS_SCHEMA as object, "2020-12", false);

/** Problems with a lesson list: its schema, then policy IDs that do not exist. */
export function checkLessons(list: unknown, policyIds: readonly string[]): RuleError[] {
  const r = validator.validate(list);
  if (!r.valid)
    return r.errors.filter((e) => !/^(items|properties)$/.test(e.keyword)).map((e) => ({ rule: "lessons", message: `${e.instanceLocation.replace(/^#/, "") || "/"}: ${e.error}` }));
  return (list as Lesson[]).flatMap((l, i) =>
    policyIds.includes(l.policy) ? [] : [{ rule: "lessons", message: `/${i}/policy: ${l.policy} is not a policy ID (${policyIds.join(", ")})` }],
  );
}

/** The lessons as a markdown table. */
export function lessonsTable(list: readonly Lesson[]): string {
  const cell = (s: string) => s.replaceAll("|", "\\|").replace(/\s+/g, " ");
  return ["| What went wrong | What to do instead | Policy |", "|---|---|---|", ...list.map((l) => `| ${cell(l.problem)} | ${cell(l.instead)} | \`${l.policy}\` |`)].join("\n");
}
