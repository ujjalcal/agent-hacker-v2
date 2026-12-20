import { test } from "node:test";
import assert from "node:assert/strict";
import app from "../src/index.ts";

test("health answers", async () => {
  const res = await app.request("/health");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, version: "v2-step0" });
});

test("data routes are stubs until their step", async () => {
  for (const [method, path] of [["GET", "/items"], ["GET", "/search?q=x"], ["POST", "/publish"]] as const) {
    const res = await app.request(path, { method });
    assert.equal(res.status, 501, `${method} ${path}`);
  }
});

test("unknown routes are 404", async () => {
  assert.equal((await app.request("/nope")).status, 404);
});
