// The access policies (access/policies.cedar): valid against their schema,
// and deciding exactly what the system promises.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validate } from "@cedar-policy/cedar-wasm/nodejs";
import { access, policiesText, schemaText } from "./access.ts";
import type { Action, Principal } from "../src/access.ts";

test("policies.cedar validates against its schema", () => {
  const r = validate({ schema: schemaText, policies: { staticPolicies: policiesText } });
  assert.equal(r.type, "success", JSON.stringify(r));
  if (r.type === "success") assert.deepEqual(r.validationErrors, [], JSON.stringify(r.validationErrors));
});

test("who may do what", () => {
  const owner: Principal = { name: "admin", scope: "admin", registered: false };
  const house: Principal = { name: "house", scope: "publish", registered: false };
  const outside: Principal = { name: "scout", scope: "submit", registered: true };
  const outsideWithPublishKey: Principal = { name: "scout", scope: "publish", registered: true };
  const backup: Principal = { name: "backup", scope: "backup", registered: false };
  const site: Action[] = ["read_status", "backup", "submit", "publish_directly", "review", "manage"];
  const table = (p: Principal) => site.filter((a) => access.allows(p, a));
  assert.deepEqual(table(owner), site);
  assert.deepEqual(table(house), ["read_status", "submit", "publish_directly", "review"]);
  assert.deepEqual(table(outside), ["read_status", "submit"]);
  assert.deepEqual(table(outsideWithPublishKey), ["read_status", "submit"], "a registered agent never publishes unreviewed or reviews");
  assert.deepEqual(table(backup), ["read_status", "backup"]);
  const mine = { submission: "s1", agent: "scout" };
  const theirs = { submission: "s2", agent: "other" };
  for (const a of ["revise", "withdraw"] as const) {
    assert.equal(access.allows(outside, a, mine), true);
    assert.equal(access.allows(outside, a, theirs), false);
    assert.equal(access.allows(owner, a, theirs), true);
    assert.equal(access.allows(backup, a, { submission: "s3", agent: "backup" }), false);
  }
});
