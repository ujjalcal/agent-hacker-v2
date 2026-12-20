// Render parity: v1's build.py and v2's renderer, same data, same templates.
// Every generated file must match byte for byte.
//
//   npm run parity -w site -- /path/to/agent-hacker
//
// v2 renders from public data only (no filed_by, no signatures), exactly as
// the API serves it, so a match also shows nothing private was needed.

import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { itemId, publicItem, stripSignature } from "@agent-hacker/core";
import { loadV1 } from "../../core/scripts/v1.ts";
import { renderSite, type SiteFiles } from "../src/render/pages.ts";

const v1 = process.argv[2];
if (!v1) {
  console.error("usage: parity <v1-dir>");
  process.exit(2);
}

const tmp = mkdtempSync(join(tmpdir(), "render-parity-"));
try {
  cpSync(v1, tmp, { recursive: true, filter: (p) => !p.includes("/.git") && !p.includes("/dist") });
  execFileSync("python3", ["scripts/build.py"], { cwd: tmp, stdio: "pipe" });

  const data = loadV1(tmp);
  const items = await Promise.all(data.items.map(async (r) => publicItem(r, await itemId(r.article_url))));
  const articles = data.articles.map((a) => ({ slug: a.slug, markdown: stripSignature(a.markdown) }));
  const t0 = performance.now();
  const files = renderSite({ items, articles }, {
    index: readFileSync(join(tmp, "templates/index.html"), "utf8"),
    news: readFileSync(join(tmp, "templates/news.html"), "utf8"),
  });
  const ms = performance.now() - t0;

  let bad = 0;
  for (const name of Object.keys(files) as (keyof SiteFiles)[]) {
    const want = readFileSync(join(tmp, name), "utf8");
    const got = files[name];
    if (want === got) {
      console.log(`match  ${name} (${want.length} chars)`);
      continue;
    }
    bad++;
    let i = 0;
    while (i < want.length && want[i] === got[i]) i++;
    console.log(`DIFF   ${name} at char ${i}\n  v1: ${JSON.stringify(want.slice(Math.max(0, i - 80), i + 120))}\n  v2: ${JSON.stringify(got.slice(Math.max(0, i - 80), i + 120))}`);
  }
  for (const name of ["index.html", "news.html"]) {
    const ours = readFileSync(fileURLToPath(new URL(`../templates/${name}`, import.meta.url)), "utf8");
    if (ours !== readFileSync(join(tmp, "templates", name), "utf8")) {
      bad++;
      console.log(`DIFF   site/templates/${name} differs from v1 templates/${name}`);
    }
  }
  console.log(`${data.items.length} items, ${data.articles.length} articles; render ${ms.toFixed(0)} ms; ${bad ? `${bad} differ` : "all match"}`);
  process.exit(bad ? 1 : 0);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
