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
  /** The article.kind_shape message when slugOk fails (`name` is "article <slug>"). */
  slugError(name: string): string;
  /** Order among articles filed at the same minute on the site: lower comes first. */
  rank: number;
}

export const KIND_RULES = {
  Update: {
    slugOk: (hhmm, topic) => !!hhmm && !topic,
    slugError: (name) => `${name}: Update must be -HHMM with no topic`,
    rank: 0,
  },
  "Deep dive": {
    slugOk: (_hhmm, topic) => !!topic,
    slugError: (name) => `${name}: Deep dive must carry a -TOPIC suffix`,
    rank: 1,
  },
  Weekly: {
    slugOk: (hhmm) => !hhmm,
    slugError: (name) => `${name}: Weekly must not be timestamped`,
    rank: 3,
  },
  Daily: {
    slugOk: (hhmm, topic) => !hhmm && !topic,
    slugError: (name) => `${name}: Daily is legacy date-only, never new`,
    rank: 2,
  },
  // The day's front page, written by the desk (api/src/desk.ts) and updated in place: YYYY-MM-DD-highlights.
  Highlights: {
    slugOk: (hhmm, topic) => !hhmm && topic === "highlights",
    slugError: (name) => `${name}: Highlights is YYYY-MM-DD-highlights`,
    rank: 4,
  },
  // What the site currently concludes on one question, written by the house agent and updated in place:
  // YYYY-MM-DD-conclusion-<topic>, the date it was first stated. Articles name it in their meta (`conclusion`).
  Conclusion: {
    slugOk: (hhmm, topic) => !hhmm && /^conclusion-[a-z0-9-]+$/.test(topic ?? ""),
    slugError: (name) => `${name}: Conclusion is YYYY-MM-DD-conclusion-<topic>`,
    rank: 5,
  },
} as const satisfies Record<ArticleKind, KindRule>;

/** The rule for a kind, or undefined when the kind is unknown. */
export function kindRule(kind: unknown): KindRule | undefined {
  return typeof kind === "string" && Object.hasOwn(KIND_RULES, kind) ? KIND_RULES[kind as ArticleKind] : undefined;
}
