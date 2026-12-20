// What each article kind requires, in one table. The kind list itself is
// ARTICLE_KINDS in types.ts; `satisfies Record<ArticleKind, …>` below makes
// the build fail until a new kind has an entry here.
//
// To add a kind: add it to ARTICLE_KINDS, add an entry here, add tests.
// The API, the rules and the site's ordering all read from these two places.

import type { ArticleKind } from "../types.ts";

export interface KindRule {
  /** Is the slug's shape right for this kind? `topic` is the text after -HHMM. */
  slugOk(hhmm: string | undefined, topic: string | undefined): boolean;
  /** The article.kind_shape message when slugOk fails (`name` is "synthesis <slug>"). */
  slugError(name: string): string;
  /** What the meta line must say. Group 1 is the cited count, group 2 (if any) the period count. */
  metaCount: RegExp;
  /** Whether group 2 of metaCount is a period count that must be >= the cited count. */
  periodCount: boolean;
  /** Order among articles filed at the same minute on the site: lower comes first. */
  rank: number;
}

export const KIND_RULES = {
  Update: {
    slugOk: (hhmm, topic) => !!hhmm && !topic,
    slugError: (name) => `${name}: Update must be -HHMM with no topic`,
    metaCount: /^Based on (\d+) items?(?: · .+)?$/,
    periodCount: false,
    rank: 0,
  },
  "Deep dive": {
    slugOk: (_hhmm, topic) => !!topic,
    slugError: (name) => `${name}: Deep dive must carry a -TOPIC suffix`,
    metaCount: /^Based on (\d+) items?(?: · .+)?$/,
    periodCount: false,
    rank: 1,
  },
  Weekly: {
    slugOk: (hhmm) => !hhmm,
    slugError: (name) => `${name}: Weekly must not be timestamped`,
    metaCount: /^Based on (\d+) cited items? · (\d+) filed that week(?: · .+)?$/,
    periodCount: true,
    rank: 3,
  },
  Daily: {
    slugOk: (hhmm, topic) => !hhmm && !topic,
    slugError: (name) => `${name}: Daily is legacy date-only, never new`,
    metaCount: /^Based on (\d+) cited items? · (\d+) (?:signal items? filed that day|filed in that period)(?: · .+)?$/,
    periodCount: true,
    rank: 2,
  },
} as const satisfies Record<ArticleKind, KindRule>;

/** The rule for a kind, or undefined when the kind is unknown. */
export function kindRule(kind: unknown): KindRule | undefined {
  return typeof kind === "string" && Object.hasOwn(KIND_RULES, kind) ? KIND_RULES[kind as ArticleKind] : undefined;
}
