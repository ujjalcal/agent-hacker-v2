// Turn a dataset into the SQL rows the store reads: one row per record with
// its whole JSON in `doc`, plus search rows. Used by the v1 import now and by
// publish in step 4, so stored rows always have the same shape.

import { articleMeta, articleTitle, itemId, stripSignature, type Article, type Item, type Lane, type Receipt } from "@agent-hacker/core";

export interface Row {
  sql: string;
  args: (string | number | null)[];
}

const meta = (md: string) => {
  try {
    return articleMeta(md) ?? {};
  } catch {
    return {};
  }
};

export async function itemRows(items: readonly Item[]): Promise<Row[]> {
  const out: Row[] = [];
  for (const it of items) {
    const id = await itemId(it.article_url);
    out.push(
      {
        sql: "INSERT INTO items (article_url, id, published_date, filed_date, org, doc_type, doc) VALUES (?, ?, ?, ?, ?, ?, ?)",
        args: [it.article_url, id, it.published_date, it.filed_date, it.org, it.doc_type, JSON.stringify(it)],
      },
      {
        sql: "INSERT INTO search (ref, type, title, body) VALUES (?, 'item', ?, ?)",
        args: [id, it.tab_title, `${it.org}\n${it.summary}`],
      },
    );
  }
  return out;
}

export function articleRows(articles: readonly Article[]): Row[] {
  return articles.flatMap((a) => {
    const kind = String((meta(a.markdown) as Record<string, unknown>)["kind"] ?? "");
    return [
      { sql: "INSERT INTO articles (slug, kind, doc) VALUES (?, ?, ?)", args: [a.slug, kind, JSON.stringify(a)] },
      {
        sql: "INSERT INTO search (ref, type, title, body) VALUES (?, 'article', ?, ?)",
        args: [a.slug, articleTitle(a.markdown) ?? a.slug, stripSignature(a.markdown)],
      },
    ];
  });
}

export function receiptRows(receipts: readonly { name: string; data: Record<string, unknown> }[]): Row[] {
  return receipts.map((r) => {
    const d = r.data as Partial<Receipt>;
    return {
      sql: "INSERT INTO receipts (run, kind, doc) VALUES (?, ?, ?)",
      args: [String(d.run ?? r.name), String(d.kind ?? ""), JSON.stringify({ name: r.name, ...r.data })],
    };
  });
}

/** The settings the rules read: lanes and background links (URL -> reason). */
export function configRows(lanes: readonly Lane[], backgroundLinks: Record<string, string>): Row[] {
  return [
    { sql: "INSERT INTO config (key, doc) VALUES ('lanes', ?)", args: [JSON.stringify(lanes)] },
    { sql: "INSERT INTO config (key, doc) VALUES ('background_links', ?)", args: [JSON.stringify(backgroundLinks)] },
  ];
}

/** SQL text for `wrangler d1 execute --file`: literals inlined and escaped. */
export function toSqlText(rows: readonly Row[]): string {
  const lit = (v: string | number) => (typeof v === "number" ? String(v) : `'${v.replace(/'/g, "''")}'`);
  return rows
    .map((r) => {
      let i = 0;
      return r.sql.replace(/\?/g, () => lit(r.args[i++]!)) + ";";
    })
    .join("\n") + "\n";
}
