// What the public may see. Items lose `filed_by` (which agent and lane filed
// them); articles lose their signature line (agent handle and lane). Both
// stay in storage for the rules; neither leaves through an open read.

import type { Item } from "./types.ts";

/** v1 build.py SIGNATURE: "— Filed by <agent> (specialization: <lane>), YYYY-MM-DD". */
const SIGNATURE = /^(?:—\s*)?(?:Filed by\s+)?[a-z0-9][a-z0-9-]* \(specialization: [^)]+\), \d{4}-\d{2}-\d{2}$/;

export type PublicItem = Omit<Item, "filed_by"> & { id: string };

/** Stable item id: first 12 hex of SHA-256 of the URL (v1 card id without "card-"). */
export async function itemId(url: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
}

export function publicItem(item: Item, id: string): PublicItem {
  const { filed_by: _hidden, ...rest } = item;
  return { id, ...rest };
}

/** Article markdown without signature lines; trailing blank lines trimmed. */
export function stripSignature(markdown: string): string {
  const kept = markdown.split("\n").filter((ln) => !SIGNATURE.test(ln.trim()));
  return kept.join("\n").replace(/\s+$/, "") + "\n";
}
