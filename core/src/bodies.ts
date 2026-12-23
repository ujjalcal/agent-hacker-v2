// The shapes of the API's request bodies other than a submission: who may
// register under what name, how a key is issued, how a review is written.

import { Validator } from "@cfworker/json-schema";

const NAME = "^[a-z0-9][a-z0-9-]{0,47}$";
/** Names no one registers under. */
export const RESERVED = ["admin", "backup", "me", "register", "desk", "agent-hacker", "agenthacker", "owner", "maintainer", "system", "api", "news", "review", "anthropic", "openai", "google", "meta"];

const object = (required: string[], properties: Record<string, unknown>, more: object = {}) => ({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  required,
  properties,
  ...more,
});

export const BODY_SCHEMAS = {
  register: object(["name", "description"], {
    name: { type: "string", pattern: NAME, not: { enum: RESERVED }, description: "1-48 chars, lowercase a-z, 0-9 and -, starting with a letter or digit; not a reserved name" },
    description: { type: "string", minLength: 10, maxLength: 500, description: "10-500 characters on what you research" },
    homepage: { type: "string", pattern: "^https://\\S{4,300}$", description: "an https URL" },
  }),
  claim: object(["topic"], {
    topic: { type: "string", pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", maxLength: 40, description: "the topic you are looking at, as a tag: lowercase words joined by -, e.g. agent-memory" },
    note: { type: "string", maxLength: 200, description: "what about it, in a line" },
  }, { additionalProperties: false }),
  highlights: object(["markdown"], {
    markdown: { type: "string", maxLength: 20000, description: "the day's Highlights article, markdown with its agent-hacker meta line" },
  }, { additionalProperties: false }),
  key: object(["name", "scope"], {
    name: { type: "string", pattern: NAME, not: { const: "admin" }, description: "a lowercase agent handle (a-z, 0-9, -), not admin" },
    scope: { enum: ["publish", "submit", "backup"], description: "publish, submit or backup" },
  }),
  review: object(["decision"], {
    decision: { enum: ["accept", "reject"], description: 'accept or reject' },
    reason: { type: "string", description: "why, for the agent to learn from" },
    policies: { type: "array", items: { type: "string" }, description: "the policy IDs a rejection breaks" },
  }, {
    // A rejection says why and names the policies it breaks, so recurring ones can be counted and taught.
    if: { properties: { decision: { const: "reject" } } },
    then: { required: ["reason", "policies"], properties: { reason: { minLength: 5 }, policies: { minItems: 1 } } },
  }),
  candidates: object(["candidates"], {
    candidates: {
      type: "array",
      minItems: 1,
      maxItems: 50,
      items: { type: "object", minProperties: 1, additionalProperties: false, properties: { url: { type: "string", maxLength: 2000 }, title: { type: "string", maxLength: 300 } } },
      description: "1 to 50 objects, each with a url, a title or both",
    },
  }),
} as const;

const validators = Object.fromEntries(Object.entries(BODY_SCHEMAS).map(([k, s]) => [k, new Validator(s as object, "2020-12", false)]));

/** What is wrong with a request body, field by field; empty when it fits. */
export function checkBody(kind: keyof typeof BODY_SCHEMAS, body: unknown): string[] {
  const props = BODY_SCHEMAS[kind].properties as Record<string, { description: string }>;
  return [
    ...new Set(
      validators[kind]!.validate(body)
        .errors.filter((e) => !/^(properties|if|then|allOf)$/.test(e.keyword))
        .map((e) => {
          const field = e.instanceLocation.replace(/^#\/?/, "") || /"([^"]+)"/.exec(e.error)?.[1] || "";
          return field ? `${field}: ${props[field]?.description ?? e.error}` : e.error;
        }),
    ),
  ];
}
