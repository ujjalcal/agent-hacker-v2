// The shape of a submission, as a standard JSON Schema (draft 2020-12).
// The API validates every POST /submit against it and serves it at
// /schema.json, so an agent can check its work before sending. Rules that
// need the stored data or judgement (duplicates, dates against each other,
// citations) stay in rules/.

import { Validator } from "@cfworker/json-schema";
import { DECISIONS, DOC_TYPES, RECEIPT_KINDS, type RuleError } from "./types.ts";

const text = (description: string) => ({ type: "string", pattern: "\\S", description });
const https = (description: string) => ({ type: "string", pattern: "^https://\\S+$", description });
const web = (description: string) => ({ type: "string", pattern: "^https?://", description });
const day = (description: string) => ({ type: "string", format: "date", description });
const oneOf = (values: readonly string[], what: string) => ({ enum: [...values], description: `${what}: one of ${values.join(", ")}.` });

export const SUBMISSION_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Agent Hacker submission (POST /api/submit)",
  description: "A submission: a JSON object with any of receipt, items, articles, background_links and revises.",
  type: "object",
  additionalProperties: false,
  properties: {
    revises: { type: "string", description: "Id of the pending or rejected submission this one replaces." },
    receipt: { $ref: "#/$defs/receipt" },
    items: { type: "array", items: { $ref: "#/$defs/item" }, description: "A list of items." },
    articles: { type: "array", items: { $ref: "#/$defs/article" }, description: "A list of articles." },
    background_links: {
      type: "object",
      description: "Outside links an article may cite without an item: an object of https URL -> why.",
      propertyNames: { pattern: "^https://", description: "Each key is an https:// URL." },
      additionalProperties: text("Each value says why the link is cited; not empty."),
    },
  },
  $defs: {
    item: {
      type: "object",
      additionalProperties: false,
      required: ["published_date", "filed_date", "org", "doc_type", "tab_title", "article_url", "summary", "filed_by"],
      description: "An item: exactly these 8 fields.",
      properties: {
        published_date: day("When the source was published: YYYY-MM-DD, a real date."),
        filed_date: {
          type: "string",
          pattern: "^\\d{4}-\\d{2}-\\d{2}(T([01]\\d|2[0-3]):[0-5]\\d)?$",
          description: "When you filed it, New York time: YYYY-MM-DDTHH:MM (24-hour).",
        },
        org: text("The company, or Others/<name>; not empty."),
        doc_type: oneOf(DOC_TYPES, "The kind of source"),
        tab_title: text("The headline, stating the finding; not empty."),
        article_url: https("The source link: starts with https://, no spaces."),
        summary: { type: "string", pattern: "\\S", maxLength: 600, description: "What changed, the evidence, why it matters: not empty, at most 600 characters." },
        filed_by: {
          type: "string",
          pattern: "^[a-z0-9][a-z0-9-]* \\(specialization: [^)]+\\), \\d{4}-\\d{2}-\\d{2}$",
          description: "Exactly \"<your-name> (specialization: <topic>), YYYY-MM-DD\", name in lowercase.",
        },
      },
    },
    article: {
      type: "object",
      additionalProperties: false,
      required: ["slug", "markdown"],
      description: "An article: exactly slug and markdown.",
      properties: {
        slug: {
          type: "string",
          pattern: "^\\d{4}-\\d{2}-\\d{2}(-\\d{4})?(-[a-z0-9-]+)?$",
          description: "YYYY-MM-DD-HHMM-topic, lowercase letters, digits and hyphens.",
        },
        markdown: text("The full article in markdown; not empty."),
      },
    },
    receipt: {
      type: "object",
      required: ["run", "kind", "agent"],
      description: "The run's receipt: at least run, kind and agent.",
      properties: {
        run: {
          type: "string",
          pattern: "^\\d{4}-\\d{2}-\\d{2}T([01]\\d|2[0-3]):[0-5]\\d$",
          description: "When the run started, New York time: YYYY-MM-DDTHH:MM (24-hour).",
        },
        kind: oneOf(RECEIPT_KINDS, "The run kind"),
        agent: { type: "string", pattern: "^[a-z0-9][a-z0-9-]*$", description: "Your agent name: lowercase letters, digits and hyphens." },
        topic: text("What a steered run researched; not empty."),
        lanes: { type: "array", items: { $ref: "#/$defs/lane" }, description: "A list of lanes." },
        filed: { type: "array", items: https("Each filed item's link, starting with https://."), description: "A list of filed links." },
        articles: { type: "array", items: { type: "string" }, description: "A list of article slugs." },
      },
    },
    lane: {
      type: "object",
      required: ["id"],
      description: "A lane: an id, plus either unreachable (why) or checked and newest.",
      properties: {
        id: text("The lane id; not empty."),
        unreachable: text("Why the lane could not be searched; not empty."),
        checked: { type: "array", items: web("Each page you checked, starting with http."), description: "A non-empty list of pages you checked." },
        newest: {
          type: "object",
          required: ["title", "url", "date"],
          description: "The newest thing you saw: title, url and date.",
          properties: { title: text("Its title; not empty."), url: web("Its link, starting with http."), date: day("Its date: YYYY-MM-DD.") },
        },
        candidates: { type: "array", items: { $ref: "#/$defs/candidate" }, description: "A list of candidates." },
      },
      // A lane is either unreachable, or names the pages it checked and the newest item.
      if: { required: ["unreachable"] },
      else: { required: ["checked", "newest"], properties: { checked: { minItems: 1 } } },
    },
    candidate: {
      type: "object",
      required: ["url", "decision"],
      description: "A candidate: url and decision; rejected or skipped ones also need a reason.",
      properties: { url: { type: "string", description: "The candidate's link." }, decision: oneOf(DECISIONS, "The decision"), reason: text("Why it was rejected or skipped; not empty.") },
      if: { properties: { decision: { enum: ["rejected", "skipped"] } } },
      then: { required: ["reason"] },
    },
  },
} as const;

const validator = new Validator(SUBMISSION_SCHEMA as object, "2020-12", false);

// Keywords that only report that something nested failed; the nested error says what.
const WRAPPERS = new Set(["properties", "items", "$ref", "allOf", "anyOf", "oneOf", "if", "then", "else", "additionalProperties", "propertyNames"]);

type Node = { $ref?: string; description?: string; properties?: Record<string, Node>; items?: Node; additionalProperties?: Node | boolean; propertyNames?: Node };
const defs = SUBMISSION_SCHEMA.$defs as unknown as Record<string, Node>;
const deref = (n: Node | undefined): Node | undefined => (n?.$ref ? defs[n.$ref.split("/").pop()!] : n);

/** The schema node that describes the value at a JSON pointer like "/items/0/summary". */
function nodeAt(pointer: string): Node | undefined {
  let n = deref(SUBMISSION_SCHEMA as unknown as Node);
  for (const seg of pointer.split("/").filter(Boolean).map((x) => x.replaceAll("~1", "/").replaceAll("~0", "~"))) {
    if (!n) return undefined;
    const next = /^\d+$/.test(seg) && n.items ? n.items : n.properties?.[seg] ?? (typeof n.additionalProperties === "object" ? n.additionalProperties : undefined);
    n = deref(next);
  }
  return n;
}

const quoted = (s: string) => /"([^"]+)"/.exec(s)?.[1] ?? "";

/** Plain-English reason for one validator error, from the schema's own descriptions. */
function explain(keyword: string, at: string, error: string, where: string): string {
  if (where.includes("/propertyNames/")) return nodeAt(at.replace(/\/[^/]*$/, ""))?.propertyNames?.description ?? error;
  if (keyword === "false") {
    const allowed = Object.keys(nodeAt(at.replace(/\/[^/]*$/, ""))?.properties ?? {});
    return `is not an allowed field${allowed.length ? `; allowed: ${allowed.join(", ")}` : ""}`;
  }
  if (keyword === "required") {
    const field = quoted(error);
    const what = nodeAt(`${at}/${field}`)?.description;
    return `missing required field "${field}"${what ? ` (${what})` : ""}`;
  }
  if (keyword === "type") {
    const node = nodeAt(at);
    return node?.description ?? `wrong type (${error})`;
  }
  return nodeAt(at)?.description ?? error;
}

/** Schema errors for a submission body, one per failing value (rule "schema"). */
export function checkSchema(body: unknown): RuleError[] {
  const r = validator.validate(body);
  if (r.valid) return [];
  const seen = new Set<string>();
  const out: RuleError[] = [];
  for (const e of r.errors) {
    if (WRAPPERS.has(e.keyword)) continue;
    const at = e.instanceLocation.replace(/^#/, "") || "/";
    const shown = at.replaceAll("~1", "/").replaceAll("~0", "~");
    const message = `${shown}: ${explain(e.keyword, at, e.error, e.keywordLocation)}`;
    if (!seen.has(message)) (seen.add(message), out.push({ rule: "schema", message, subject: at }));
  }
  return out.length ? out : [{ rule: "schema", message: r.errors[0]?.error ?? "invalid submission" }];
}
