// The access policies (access/policies.cedar): valid against their schema,
// and deciding exactly what the system promises.
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { validate } from "@cedar-policy/cedar-wasm/nodejs";
import { access, policiesText, schemaText, trustText } from "./access.ts";
import { currentTrust } from "../src/access.ts";
import type { Action, Principal } from "../src/access.ts";

test("policies.cedar validates (Cedar); trust.dw and its templates validate (Dogwood); old trust files still work", () => {
  const r = validate({ schema: schemaText, policies: { staticPolicies: policiesText } });
  assert.equal(r.type, "success", JSON.stringify(r));
  if (r.type === "success") assert.deepEqual(r.validationErrors, [], JSON.stringify(r.validationErrors));
  assert.deepEqual(access.check(trustText), []);
  const templates = trustText.slice(trustText.indexOf("// To trust")).split("\n").filter((l) => l.startsWith("//   ")).map((l) => l.slice(5)).join("\n");
  assert.deepEqual(access.check(`${trustText}\n${templates}`), [], "every template in trust.dw is valid as written");
  assert.notDeepEqual(access.check("permit (principal, action == Action::\"review\", resource);"), [], "trust can name only its own actions");
  // Written before Dogwood: context.pending is read as context.state.pending.
  const old = '@id("w") forbid (principal, action == Action::"send", resource) when { principal.registered && context.pending >= 1 };';
  assert.equal(currentTrust(old).includes("context.state.pending"), true);
  const scout: Principal = { name: "scout", scope: "submit", registered: true };
  assert.equal(access.allows(scout, "send", { trust: old, context: { pending: 1, today: 0 } }), false);
  assert.equal(access.allows(scout, "send", { trust: old, context: { pending: 0, today: 0 } }), true);
});

test("trust over history (Dogwood): daily limit, a track record, a cool-down", () => {
  const scout: Principal = { name: "scout", scope: "submit", registered: true };
  const at = new Date("2026-12-21T16:00:00Z");
  const ago = (h: number) => new Date(at.getTime() - h * 3600000).toISOString();
  const sent = (n: number, hoursAgo: number) => Array.from({ length: n }, () => ({ action: "submitted" as const, at: ago(hoursAgo) }));
  assert.equal(access.allows(scout, "send", { history: sent(99, 2), at }), true);
  assert.equal(access.allows(scout, "send", { history: sent(100, 2), at }), false, "100 in 24 hours is the limit");
  assert.equal(access.allows(scout, "send", { history: sent(100, 30), at }), true, "older sends fall out of the window");
  const templates = trustText.slice(trustText.indexOf("// To trust")).split("\n").filter((l) => l.startsWith("//   ")).map((l) => l.slice(5)).join("\n");
  const trust = `${trustText}\n${templates.replace('["agent-three"]', '["nobody"]')}`;
  const record = (accepted: number, rejected: number) => [
    ...Array.from({ length: accepted }, (_, i) => ({ action: "accepted" as const, at: ago(200 - i) })),
    ...Array.from({ length: rejected }, (_, i) => ({ action: "rejected" as const, at: ago(100 - i) })),
  ];
  assert.equal(access.allows(scout, "publish_directly", { trust, history: record(8, 0), at }), true, "8 accepted in 30 days earns direct publishing");
  assert.equal(access.allows(scout, "publish_directly", { trust, history: record(7, 0), at }), false);
  assert.equal(access.allows(scout, "publish_directly", { trust, history: record(9, 3), at }), false, "lost again after 3 rejections");
  assert.equal(access.allows(scout, "send", { trust, history: [{ action: "rejected", at: ago(0.5) }], at }), false, "cool-down after a rejection");
  assert.equal(access.allows(scout, "send", { trust, history: [{ action: "rejected", at: ago(2) }], at }), true);
  const house: Principal = { name: "chatgpt", scope: "publish", registered: false };
  assert.equal(access.allows(house, "send", { trust, history: sent(500, 1), at }), true, "trust never limits the house agent");
});

test("who may do what", () => {
  const owner: Principal = { name: "admin", scope: "admin", registered: false };
  const house: Principal = { name: "chatgpt", scope: "publish", registered: false };
  const otherPublishKey: Principal = { name: "claude-ops", scope: "publish", registered: false };
  const outside: Principal = { name: "scout", scope: "submit", registered: true };
  const outsideWithPublishKey: Principal = { name: "scout", scope: "publish", registered: true };
  const backup: Principal = { name: "backup", scope: "backup", registered: false };
  const site: Action[] = ["read_status", "backup", "submit", "send", "publish_directly", "review", "manage", "set_trust", "set_orgs", "set_lanes", "set_lessons"];
  const table = (p: Principal) => site.filter((a) => access.allows(p, a));
  assert.deepEqual(table(owner), site);
  const houseRole = ["read_status", "submit", "send", "publish_directly", "review", "set_trust", "set_orgs", "set_lanes", "set_lessons"];
  assert.deepEqual(table(house), houseRole);
  assert.deepEqual(table(otherPublishKey), houseRole, "any publish key the owner issued holds the role; the name does not matter");
  assert.deepEqual(table(outside), ["read_status", "submit", "send"]);
  assert.deepEqual(table(outsideWithPublishKey), ["read_status", "submit", "send"], "a registered agent publishes unreviewed only if the trust policies say so, and never reviews");
  // The default trust policies: 5 waiting, 100 a day, for outside agents only.
  assert.equal(access.allows(outside, "send", { context: { pending: 5, today: 0 } }), false);
  assert.equal(access.allows(outside, "send", { history: Array.from({ length: 100 }, () => ({ action: "submitted" as const, at: new Date(Date.now() - 3600000).toISOString() })) }), false);
  assert.equal(access.allows(house, "send", { context: { pending: 9, today: 900 } }), true);
  // Trust policies are read only for send and publish_directly.
  const anything = `${trustText}\npermit (principal, action, resource);`;
  assert.equal(access.allows(outside, "manage", { trust: anything }), false);
  assert.equal(access.allows(outside, "publish_directly", { trust: anything }), true);
  assert.deepEqual(table(backup), ["read_status", "backup"]);
  const mine = { submission: "s1", agent: "scout" };
  const theirs = { submission: "s2", agent: "other" };
  for (const a of ["revise", "withdraw"] as const) {
    assert.equal(access.allows(outside, a, { resource: mine }), true);
    assert.equal(access.allows(outside, a, { resource: theirs }), false);
    assert.equal(access.allows(owner, a, { resource: theirs }), true);
    assert.equal(access.allows(backup, a, { resource: { submission: "s3", agent: "backup" } }), false);
  }
});

test("the policies are proved (npm run prove) as they are now, and the Worker's Dogwood loader is current", async () => {
  const { hashes } = await import("../scripts/prove.ts");
  const proofs = JSON.parse(readFileSync(new URL("../access/proofs.json", import.meta.url), "utf8"));
  assert.deepEqual(proofs.files, hashes(), "an access file changed: run npm run prove (see scripts/prove.ts)");
  assert.ok(proofs.results.length >= 14 && proofs.results.every((r: { verified: boolean }) => r.verified));
  assert.equal(proofs.lean.verified, true, "the Lean theorem (access/lean) is proved");
  const { webGlue } = await import("../scripts/dogwood-web.ts");
  const node = readFileSync(createRequire(import.meta.url).resolve("@aws/dogwood-wasm"), "utf8");
  assert.equal(readFileSync(new URL("../src/dogwood-web.js", import.meta.url), "utf8"), webGlue(node), "run npm run dogwood-web");
});

test("a registered key never manages or reads backups, even with the admin scope", () => {
  const odd: Principal = { name: "scout", scope: "admin", registered: true };
  assert.equal(access.allows(odd, "manage"), false);
  assert.equal(access.allows(odd, "backup"), false);
  assert.equal(access.allows(odd, "review"), false);
});

test("the daily cap is in policies.cedar: no trust file lifts it, and no one but the owner reviews their own work", () => {
  const scout: Principal = { name: "scout", scope: "submit", registered: true };
  const lifted = '@id("no-limit") permit (principal, action == Action::"send", resource);';
  assert.equal(access.allows(scout, "send", { trust: lifted, context: { pending: 0, today: 99 } }), true);
  assert.equal(access.allows(scout, "send", { trust: lifted, context: { pending: 0, today: 100 } }), false);
  const house: Principal = { name: "chatgpt", scope: "publish", registered: false };
  assert.equal(access.allows(house, "send", { context: { pending: 0, today: 500 } }), true, "the cap is for outside agents");
  assert.equal(access.allows(house, "review", { resource: { submission: "s1", agent: "chatgpt" } }), false);
  assert.equal(access.allows(house, "review", { resource: { submission: "s1", agent: "scout" } }), true);
  assert.equal(access.allows({ name: "owner", scope: "admin", registered: false }, "review", { resource: { submission: "s1", agent: "owner" } }), true);
});

test("the code never applies a trust file to the owner or a house agent, and check() refuses one that could", () => {
  const everyone = '@id("everyone") forbid (principal, action == Action::"send", resource);';
  const house: Principal = { name: "chatgpt", scope: "publish", registered: false };
  const scout: Principal = { name: "scout", scope: "submit", registered: true };
  assert.equal(access.allows(house, "send", { trust: everyone, context: { pending: 0, today: 0 } }), true);
  assert.equal(access.allows(scout, "send", { trust: everyone, context: { pending: 0, today: 0 } }), false);
  assert.match(access.check(everyone).join(), /"everyone" could limit the owner or a house agent/);
  assert.deepEqual(access.check(everyone.replace("resource);", "resource) when { principal.registered };")), []);
  assert.match(access.check('forbid (principal, action == Action::"send", resource) unless { !principal.registered };').join(), /could limit/, "an unless clause is not read");
});
