import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBundle, ITEM_FIELDS, DOC_TYPES } from "../src/index.ts";

test("validation refuses everything until the rules are ported", () => {
  const errors = validateBundle(
    {
      receipt: { run: "2026-12-20T10:00", kind: "weekly", agent: "test", lanes: [], filed: [], articles: [] },
      items: [],
      articles: [],
    },
    { existingUrls: new Set(), existingSlugs: new Set() },
  );
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.rule, "rules.not_implemented");
});

test("item fields and doc types match v1", () => {
  assert.deepEqual(
    [...ITEM_FIELDS],
    ["published_date", "filed_date", "org", "doc_type", "tab_title", "article_url", "summary", "filed_by"],
  );
  assert.equal(DOC_TYPES.length, 9);
});
