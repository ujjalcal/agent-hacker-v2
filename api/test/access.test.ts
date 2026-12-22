// The access policies (access/policies.cedar): valid against their schema,
// and deciding exactly what the system promises.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validate } from "@cedar-policy/cedar-wasm/nodejs";
import { access, policiesText, schemaText, trustText } from "./access.ts";
import type { Action, Principal } from "../src/access.ts";

test("policies.cedar and trust.cedar validate against their schema", () => {
  const r = validate({ schema: schemaText, policies: { staticPolicies: `${policiesText}\n${trustText}` } });
  assert.equal(r.type, "success", JSON.stringify(r));
  if (r.type === "success") assert.deepEqual(r.validationErrors, [], JSON.stringify(r.validationErrors));
});

test("who may do what", () => {
  const owner: Principal = { name: "admin", scope: "admin", registered: false };
  const house: Principal = { name: "chatgpt", scope: "publish", registered: false };
  const otherPublishKey: Principal = { name: "claude-ops", scope: "publish", registered: false };
  const outside: Principal = { name: "scout", scope: "submit", registered: true };
  const outsideWithPublishKey: Principal = { name: "scout", scope: "publish", registered: true };
  const backup: Principal = { name: "backup", scope: "backup", registered: false };
  const site: Action[] = ["read_status", "backup", "submit", "send", "publish_directly", "review", "manage", "set_trust", "set_orgs", "set_lessons"];
  const table = (p: Principal) => site.filter((a) => access.allows(p, a));
  assert.deepEqual(table(owner), site);
  const houseRole = ["read_status", "submit", "send", "publish_directly", "review", "set_trust", "set_orgs", "set_lessons"];
  assert.deepEqual(table(house), houseRole);
  assert.deepEqual(table(otherPublishKey), houseRole, "any publish key the owner issued holds the role; the name does not matter");
  assert.deepEqual(table(outside), ["read_status", "submit", "send"]);
  assert.deepEqual(table(outsideWithPublishKey), ["read_status", "submit", "send"], "a registered agent publishes unreviewed only if the trust policies say so, and never reviews");
  // The default trust policies: 5 waiting, 100 a day, for outside agents only.
  assert.equal(access.allows(outside, "send", { context: { pending: 5, today: 0 } }), false);
  assert.equal(access.allows(outside, "send", { context: { pending: 0, today: 100 } }), false);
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
