// Small helpers that reproduce Python behaviour the v1 rules depend on, so
// messages and edge cases match v1 exactly (parity, PLAN.md step 1).

/** Python str length / slicing count code points, not UTF-16 units. */
export const pyLen = (s: string): number => Array.from(s).length;
export const pySlice = (s: string, n: number): string => Array.from(s).slice(0, n).join("");

/** Python str.split() with no argument. */
export const pySplit = (s: string): string[] => s.split(/\s+/u).filter((w) => w !== "");

/** Python repr() of a str. */
export function pyRepr(s: string): string {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === q) out += "\\" + q;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (c < 0x20 || c === 0x7f) out += "\\x" + c.toString(16).padStart(2, "0");
    else out += ch;
  }
  return q + out + q;
}

/** Python repr() of a list of str. */
export const pyListRepr = (xs: readonly string[]): string => "[" + xs.map(pyRepr).join(", ") + "]";

/** Python \w (Unicode word character). */
export const W = "[\\p{L}\\p{N}_]";

export interface ParsedUrl {
  scheme: string;
  hostname: string | null;
  query: string;
}

/** urllib.parse.urlparse, the parts v1 uses. */
export function urlparse(u: string): ParsedUrl {
  let rest = u;
  let scheme = "";
  const sm = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(rest);
  if (sm) {
    scheme = sm[1]!.toLowerCase();
    rest = rest.slice(sm[0].length);
  }
  let netloc = "";
  if (rest.startsWith("//")) {
    rest = rest.slice(2);
    const end = rest.search(/[/?#]/);
    netloc = end === -1 ? rest : rest.slice(0, end);
    rest = end === -1 ? "" : rest.slice(end);
  }
  const hashAt = rest.indexOf("#");
  if (hashAt !== -1) rest = rest.slice(0, hashAt);
  const qAt = rest.indexOf("?");
  const query = qAt === -1 ? "" : rest.slice(qAt + 1);
  let host = netloc.includes("@") ? netloc.slice(netloc.lastIndexOf("@") + 1) : netloc;
  if (host.startsWith("[")) host = host.slice(1, host.indexOf("]") === -1 ? undefined : host.indexOf("]"));
  else if (host.includes(":")) host = host.slice(0, host.indexOf(":"));
  return { scheme, hostname: host === "" ? null : host.toLowerCase(), query };
}

function unquotePlus(s: string): string {
  const t = s.replace(/\+/g, " ");
  try {
    return decodeURIComponent(t);
  } catch {
    return t.replace(/%([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  }
}

/** urllib.parse.parse_qsl with default arguments (blank values dropped). */
export function parseQsl(query: string): [string, string][] {
  const out: [string, string][] = [];
  for (const part of query.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const value = part.slice(eq + 1);
    if (!value) continue;
    out.push([unquotePlus(part.slice(0, eq)), unquotePlus(value)]);
  }
  return out;
}

/** datetime.date.fromisoformat for YYYY-MM-DD; null if invalid. */
export function isoDate(s: unknown): { y: number; m: number; d: number } | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = +m[1]!, mo = +m[2]!, d = +m[3]!;
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return null;
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (d > dim) return null;
  return { y, m: mo, d };
}

export const dateKey = (x: { y: number; m: number; d: number }): number => x.y * 10000 + x.m * 100 + x.d;

/** Python json.dumps(obj, ensure_ascii=False, indent=2). */
export function pyJsonDumps(value: unknown): string {
  // JSON.stringify matches for strings/objects/arrays/ints with indent 2,
  // except Python escapes U+2028/U+2029 never and JS escapes neither; and
  // Python writes "\u007f" as-is. Lone surrogates differ; v1 data has none.
  return JSON.stringify(value, null, 2);
}
