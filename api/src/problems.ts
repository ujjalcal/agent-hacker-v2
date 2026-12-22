// Error responses as RFC 9457 Problem Details (application/problem+json).
// Every error keeps the fields agents already read (error, message, errors)
// and adds the standard ones: type, title, status, detail. A rule failure
// (or a schema failure whose message starts with a policy ID) also names the
// policy it breaks, and its type is that policy's address.

/** Policy ID for each rule pattern, from the table in docs/skills/policies.md. A policy ID maps to itself. */
export function policyIndex(policiesMd: string | undefined): (rule: string) => string | undefined {
  const entries: [RegExp, string][] = [];
  const ids = new Set<string>();
  for (const row of (policiesMd ?? "").split("\n")) {
    const cells = row.split("|").map((c) => c.trim());
    const id = /^`([a-z-]+)`$/.exec(cells[1] ?? "")?.[1];
    if (!id) continue;
    ids.add(id);
    for (const m of (cells[3] ?? "").matchAll(/`([a-z_]+\.[a-z_*]+)`/g))
      entries.push([new RegExp(`^${m[1]!.replaceAll(".", "\\.").replaceAll("*", "[a-z_]*")}$`), id]);
  }
  return (rule) => (ids.has(rule) ? rule : entries.find(([re]) => re.test(rule))?.[1]);
}

/** The policy IDs in docs/skills/policies.md. */
export const policyIds = (policiesMd: string | undefined): string[] =>
  [...(policiesMd ?? "").matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1]!);

const TITLES: Record<number, string> = {
  400: "Bad request", 401: "Unauthorized", 403: "Not allowed", 404: "Not found",
  409: "Conflict", 422: "The submission breaks the rules", 429: "Too many requests", 500: "Internal error",
};

interface RuleFailure {
  rule: string;
  message: string;
  subject?: string;
}

/**
 * Turn a JSON error body into a Problem Details body. `site` is the public
 * origin; `policyOf` maps a rule to its policy ID.
 */
export function toProblem(status: number, body: Record<string, unknown>, site: string, policyOf: (rule: string) => string | undefined) {
  const policies = `${site}/skills/policies.md`;
  const errors = Array.isArray(body.errors)
    ? (body.errors as RuleFailure[]).map((e) => {
        if (e.rule === "schema") {
          // Schema messages for editorial rules start with their policy: "/items/0/org: right-org: ...".
          const named = /^\S*: ([a-z-]+): /.exec(e.message)?.[1];
          const policy = named && policyOf(named) === named ? named : undefined;
          return policy ? { ...e, policy, type: `${policies}#${policy}` } : { ...e, type: `${site}/api/schema.json` };
        }
        const policy = policyOf(e.rule);
        return policy ? { ...e, policy, type: `${policies}#${policy}` } : { ...e, type: policies };
      })
    : undefined;
  const type = errors ? policies : status === 403 ? `${site}/api/access.cedar` : "about:blank";
  const detail =
    typeof body.message === "string" ? body.message : errors ? `${errors.length} check${errors.length === 1 ? "" : "s"} failed; see errors` : undefined;
  return {
    type,
    title: TITLES[status] ?? "Error",
    status,
    ...(detail ? { detail } : {}),
    ...body,
    ...(errors ? { errors } : {}),
  };
}
