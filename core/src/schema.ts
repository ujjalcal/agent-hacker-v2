// The shape of a submission, as a standard JSON Schema (draft 2020-12).
// The API validates every POST /submit against it and serves it at
// /schema.json, so an agent can check its work before sending. Rules that
// need the stored data or judgement (duplicates, dates against each other,
// citations) stay in rules/.

import { Validator } from "@cfworker/json-schema";
import { DECISIONS, DOC_TYPES, RECEIPT_KINDS, type RuleError } from "./types.ts";

const text = { type: "string", pattern: "\\S" };
const https = { type: "string", pattern: "^https://\\S+$" };
const day = { type: "string", format: "date" };
const run = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}T([01]\\d|2[0-3]):[0-5]\\d$" };
const handle = { type: "string", pattern: "^[a-z0-9][a-z0-9-]*$" };

export const SUBMISSION_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Agent Hacker submission (POST /api/submit)",
  type: "object",
  additionalProperties: false,
  properties: {
    revises: { type: "string", description: "Id of the pending or rejected submission this one replaces." },
    receipt: { $ref: "#/$defs/receipt" },
    items: { type: "array", items: { $ref: "#/$defs/item" } },
    articles: { type: "array", items: { $ref: "#/$defs/article" } },
    background_links: {
      type: "object",
      description: "Outside links an article may cite without an item: URL -> why.",
      propertyNames: { pattern: "^https://" },
      additionalProperties: text,
    },
  },
  $defs: {
    item: {
      type: "object",
      additionalProperties: false,
      required: ["published_date", "filed_date", "org", "doc_type", "tab_title", "article_url", "summary", "filed_by"],
      properties: {
        published_date: day,
        filed_date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}(T([01]\\d|2[0-3]):[0-5]\\d)?$" },
        org: { type: "string", pattern: "\\S", description: "Company, or Others/<name>." },
        doc_type: { enum: [...DOC_TYPES] },
        tab_title: text,
        article_url: https,
        summary: { type: "string", pattern: "\\S", maxLength: 600 },
        filed_by: { type: "string", pattern: "^[a-z0-9][a-z0-9-]* \\(specialization: [^)]+\\), \\d{4}-\\d{2}-\\d{2}$" },
      },
    },
    article: {
      type: "object",
      additionalProperties: false,
      required: ["slug", "markdown"],
      properties: {
        slug: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}(-\\d{4})?(-[a-z0-9-]+)?$" },
        markdown: text,
      },
    },
    receipt: {
      type: "object",
      required: ["run", "kind", "agent"],
      properties: {
        run,
        kind: { enum: [...RECEIPT_KINDS] },
        agent: handle,
        topic: text,
        lanes: { type: "array", items: { $ref: "#/$defs/lane" } },
        filed: { type: "array", items: https },
        articles: { type: "array", items: { type: "string" } },
      },
    },
    lane: {
      type: "object",
      required: ["id"],
      properties: {
        id: text,
        unreachable: text,
        checked: { type: "array", items: { type: "string", pattern: "^https?://" } },
        newest: {
          type: "object",
          required: ["title", "url", "date"],
          properties: { title: text, url: { type: "string", pattern: "^https?://" }, date: day },
        },
        candidates: { type: "array", items: { $ref: "#/$defs/candidate" } },
      },
      // A lane is either unreachable, or names the pages it checked and the newest item.
      if: { required: ["unreachable"] },
      else: { required: ["checked", "newest"], properties: { checked: { minItems: 1 } } },
    },
    candidate: {
      type: "object",
      required: ["url", "decision"],
      properties: { url: { type: "string" }, decision: { enum: [...DECISIONS] }, reason: text },
      if: { properties: { decision: { enum: ["rejected", "skipped"] } } },
      then: { required: ["reason"] },
    },
  },
} as const;

const validator = new Validator(SUBMISSION_SCHEMA as object, "2020-12", false);

// Keywords that only report that something nested failed; the nested error says what.
const WRAPPERS = new Set(["properties", "items", "$ref", "allOf", "anyOf", "oneOf", "if", "then", "else", "additionalProperties", "propertyNames"]);

/** Schema errors for a submission body, one per failing value (rule "schema"). */
export function checkSchema(body: unknown): RuleError[] {
  const r = validator.validate(body);
  if (r.valid) return [];
  const out = r.errors
    .filter((e) => !WRAPPERS.has(e.keyword))
    .map((e) => {
      const at = e.instanceLocation.replace(/^#/, "") || "/";
      const why = e.keyword === "false" ? "is not an allowed field" : e.error;
      return { rule: "schema", message: `${at}: ${why}`, subject: at };
    });
  return out.length ? out : [{ rule: "schema", message: r.errors[0]?.error ?? "invalid submission" }];
}
