// Make the owner's admin key. Keep the key in your password manager; give
// Cloudflare only the hash:  npx wrangler secret put ADMIN_KEY_SHA256
import { newKey, sha256Hex } from "../src/auth.ts";

const key = newKey();
console.log(`admin key (keep secret, shown once): ${key}`);
console.log(`ADMIN_KEY_SHA256 (for wrangler secret put): ${await sha256Hex(key)}`);
