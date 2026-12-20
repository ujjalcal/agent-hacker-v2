// Privacy scan over stored text, ported from v1 check.py: no Drive links or
// fields, no UUID stamps (UUIDs inside public URLs are links, allowed).

import type { Errors } from "./errors.ts";

const PATTERNS: [RegExp, string][] = [
  [/docs\.google\.com/, "Drive link"],
  [/drive\.google\.com/, "Drive link"],
  [/"doc_id"|"tab_id"|"drive_tab_link"/, "Drive field"],
];
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/;

/** Scan one stored text; `label` names it in messages (v1: its path). */
export function scanPrivacy(label: string, text: string, e: Errors): void {
  for (const [pat, what] of PATTERNS) if (pat.test(text)) e.add("privacy.drive", `${label}: ${what}`, label);
  if (UUID.test(text.replace(/https?:\/\/\S+/g, ""))) e.add("privacy.uuid", `${label}: UUID stamp/id present`, label);
}
