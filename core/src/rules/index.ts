// The data rules, ported from v1 scripts/check.py, receipts.py and add_row.py
// in step 1 (see PLAN.md). Until then, validation reports that it is not
// implemented, so nothing can be accepted by mistake.

import type { PublishBundle, RuleError } from "../types.ts";

/** Context the rules need beyond the bundle itself. */
export interface RuleContext {
  /** URLs of items already stored. */
  existingUrls: ReadonlySet<string>;
  /** Slugs of articles already stored. */
  existingSlugs: ReadonlySet<string>;
}

/** Validate one publish bundle. Empty array means it may be written. */
export function validateBundle(
  _bundle: PublishBundle,
  _ctx: RuleContext,
): RuleError[] {
  return [
    {
      rule: "rules.not_implemented",
      message: "Rules are ported in step 1; nothing is accepted until then.",
    },
  ];
}
