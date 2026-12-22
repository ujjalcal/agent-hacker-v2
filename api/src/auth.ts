// API keys: "ah_" + 32 random bytes, base64url. Only the SHA-256 is stored.

export { sha256Hex } from "@agent-hacker/core";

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

