// API keys: "ah_" + 32 random bytes, base64url. Only the SHA-256 is stored.

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const b64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return "ah_" + b64;
}

/** Key from "Authorization: Bearer <key>", or null. */
export function bearer(header: string | undefined): string | null {
  const m = /^Bearer\s+(ah_[A-Za-z0-9_-]{20,})$/.exec(header ?? "");
  return m ? m[1]! : null;
}

/** Key names are agent handles, as receipts and filed_by write them. */
export const KEY_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
