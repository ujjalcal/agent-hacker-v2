// What the public may see. Items lose `filed_by` (which agent and lane filed
// them); articles lose their signature line (agent handle and lane). Both
// stay in storage for the rules; neither leaves through an open read.

import type { Item } from "./types.ts";

/** Signature line: "— Filed by <agent> (specialization: <lane>), YYYY-MM-DD"; group 1 is the agent. */
export const SIGNATURE = /^(?:—\s*)?(?:Filed by\s+)?([a-z0-9][a-z0-9-]*) \(specialization: [^)]+\), \d{4}-\d{2}-\d{2}$/;

/** An item as anyone sees it: who filed it is the handle only (`by`), without the specialization. */
export type PublicItem = Omit<Item, "filed_by"> & { id: string; by?: string };

/** Stable item id: first 12 hex of SHA-256 of the URL. */
export async function itemId(url: string): Promise<string> {
  return (await sha256Hex(url)).slice(0, 12);
}

/** SHA-256 of a string, as hex. */
export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function publicItem(item: Item, id: string): PublicItem {
  const { filed_by, ...rest } = item;
  const by = String(filed_by ?? "").split(" (")[0];
  return { id, ...rest, ...(by ? { by } : {}) };
}

/** Article markdown without signature lines; trailing blank lines trimmed. */
export function stripSignature(markdown: string): string {
  const kept = markdown.split("\n").filter((ln) => !SIGNATURE.test(ln.trim()));
  return kept.join("\n").replace(/\s+$/, "") + "\n";
}
