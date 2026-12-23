import type { RuleError } from "./types.ts";

/** Is version `a` later than `b`? Compared as numbers: 1.10.0 is after 1.9.0. */
export const newerGuides = (a: string, b: string): boolean => a.localeCompare(b, "en", { numeric: true }) > 0;

/** Work is sent under the current guides: a Guides-Version older than the current one is refused. No header is allowed. */
export function checkGuides(read: string | null, current: string): RuleError[] {
  return read && newerGuides(current, read)
    ? [{ rule: "guides.stale", message: `you read guides ${read}; they are now ${current}. Read the changes below and skill.md, then send again with Guides-Version: ${current}` }]
    : [];
}
