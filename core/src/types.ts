// Shared data model. One definition, used by api/ and site/.
// Field names match v1 (data/catalog.json, synthesis meta lines, runs/*.json)
// so v1 data imports without renaming.

/** Document types a news item can have (v1 data/config.json doc_types). */
export const DOC_TYPES = [
  "Research",
  "Research Paper",
  "Engineering",
  "Marketing",
  "GitHub",
  "Opinion",
  "Books",
  "Competitions",
  "Conferences",
] as const;
export type DocType = (typeof DOC_TYPES)[number];

/** A filed news item: one link with a summary (a v1 catalog row). */
export interface Item {
  /** YYYY-MM-DD; when the source was published. */
  published_date: string;
  /** YYYY-MM-DDTHH:MM in America/New_York; when it was filed. */
  filed_date: string;
  /** "Company" or "Others/Name". */
  org: string;
  doc_type: DocType;
  /** Headline shown on the site. */
  tab_title: string;
  /** The source URL; unique across all items. */
  article_url: string;
  summary: string;
  /** Agent and lane that filed it. Never shown on the site. */
  filed_by: string;
}

/** Field order of an item, as v1 writes it. */
export const ITEM_FIELDS = [
  "published_date",
  "filed_date",
  "org",
  "doc_type",
  "tab_title",
  "article_url",
  "summary",
  "filed_by",
] as const satisfies readonly (keyof Item)[];

/** Article kinds. "Daily" is legacy; "What if" is planned (v1 spec #70). */
export const ARTICLE_KINDS = ["Update", "Deep dive", "Weekly", "Daily"] as const;
export type ArticleKind = (typeof ARTICLE_KINDS)[number];

/** The meta line of an article (v1 `<!-- agent-hacker {...} -->`). */
export interface ArticleMeta {
  kind: ArticleKind;
  /** Display date, e.g. "Dec 19, 2026 · 9:05 PM ET". */
  date: string;
  /** One-sentence point of the article. */
  point: string;
  /** e.g. "Based on 9 items". */
  meta: string;
  /** Slugs of earlier articles this one continues. */
  builds_on: string[];
}

/**
 * An article written by an agent (a v1 synthesis). Stored as its full
 * markdown source: "# Title", the meta line, then the body. Rules and
 * rendering parse it; keeping the source whole keeps v1 parity.
 */
export interface Article {
  /** e.g. "2026-12-19-2105-cloudflare-durability". */
  slug: string;
  markdown: string;
}

/** A search lane (v1 data/lanes.json). */
export interface Lane {
  id: string;
  kind: "company" | "angle" | "industry" | "surface" | "slow";
  name: string;
  /** 0 = due every scheduled run. */
  cadence_days: number;
  sources: string[];
}

export const RECEIPT_KINDS = ["scheduled", "steered", "weekly"] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

export const DECISIONS = ["filed", "duplicate", "rejected", "skipped"] as const;
export type Decision = (typeof DECISIONS)[number];

export interface Candidate {
  url: string;
  decision: Decision;
  /** Required for rejected and skipped. */
  reason?: string;
}

export interface NewestSeen {
  title: string;
  url: string;
  /** YYYY-MM-DD */
  date: string;
}

/** One lane in a run receipt: searched, or unreachable with a reason. */
export type ReceiptLane =
  | { id: string; checked: string[]; newest: NewestSeen; candidates: Candidate[] }
  | { id: string; unreachable: string };

/** Proof of what one run searched and produced (v1 runs/*.json). */
export interface Receipt {
  /** YYYY-MM-DDTHH:MM in America/New_York; when the run started. */
  run: string;
  kind: ReceiptKind;
  /** Agent handle, lowercase. */
  agent: string;
  /** Required for steered runs. */
  topic?: string;
  lanes: ReceiptLane[];
  /** Item URLs this run filed. */
  filed: string[];
  /** Article slugs this run wrote. */
  articles: string[];
}

/**
 * What one POST /submit carries. Every part is optional, but not all empty.
 * Items and articles replace stored ones with the same URL or slug.
 */
export interface Submission {
  /** The run that produced this work; required for work dated after the receipt cutoff. */
  receipt?: Receipt;
  items?: Item[];
  articles?: Article[];
  /** Outside links an article may cite without an item: URL -> reason. */
  background_links?: Record<string, string>;
}

/** Key scopes; see PLAN.md "Rules of the system". */
/** `backup` can only read the full data (GET /backup), for the daily copy. */
export const SCOPES = ["admin", "publish", "submit", "backup"] as const;
export type Scope = (typeof SCOPES)[number];

/** A rule failure. Every failure is returned, not just the first. */
export interface RuleError {
  /** Which rule, e.g. "item.duplicate_url" or "receipt.filed_not_candidate". */
  rule: string;
  message: string;
  /** What it is about: an item URL, article slug or receipt run. */
  subject?: string;
}
