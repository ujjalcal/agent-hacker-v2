// The lanes agents scan: the owner's settings (PUT /api/config/lanes).

import { Validator } from "@cfworker/json-schema";
import type { RuleError } from "./types.ts";

export const LANES_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Agent Hacker lanes (PUT /api/config/lanes)",
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["id", "kind", "name", "cadence_days", "sources"],
    properties: {
      id: { type: "string", pattern: "^[a-z0-9-]+$" },
      kind: { enum: ["company", "angle", "industry", "surface", "slow"] },
      name: { type: "string", minLength: 1 },
      cadence_days: { type: "integer", minimum: 0, description: "0 = due every scheduled run." },
      sources: { type: "array", items: { type: "string", pattern: "^https?://" } },
    },
  },
} as const;

const validator = new Validator(LANES_SCHEMA as object, "2020-12", false);

/** Schema problems with a lane list. */
export function checkLanes(list: unknown): RuleError[] {
  return validator
    .validate(list)
    .errors.filter((e) => !/^(items|properties)$/.test(e.keyword))
    .map((e) => ({ rule: "lanes", message: `${e.instanceLocation.replace(/^#/, "") || "/"}: ${e.error}` }));
}
