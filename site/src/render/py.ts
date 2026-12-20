// Python behaviours the v1 build relies on, so output matches byte for byte.

/** html.escape(s, quote) */
export function esc(s: string, quote = true): string {
  const t = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return quote ? t.replace(/"/g, "&quot;").replace(/'/g, "&#x27;") : t;
}

/** len(s) in code points */
export const pyLen = (s: string): number => Array.from(s).length;

/** str.splitlines() */
export const splitlines = (s: string): string[] => {
  const parts = s.split(/\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/);
  if (parts.length && parts[parts.length - 1] === "") parts.pop();
  return parts;
};

/** json.dumps(v, ensure_ascii=False): ", " and ": " separators. */
export function dumps(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(dumps).join(", ") + "]";
  if (v !== null && typeof v === "object")
    return "{" + Object.entries(v).map(([k, x]) => JSON.stringify(k) + ": " + dumps(x)).join(", ") + "}";
  return JSON.stringify(v);
}

/** Compare strings by code point, as Python does. */
export function cmp(a: string, b: string): number {
  if (a === b) return 0;
  const x = Array.from(a), y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

/** Compare tuples element by element. */
export function cmpTuple(a: readonly (string | number)[], b: readonly (string | number)[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]!, y = b[i]!;
    const d = typeof x === "number" && typeof y === "number" ? x - y : cmp(String(x), String(y));
    if (d) return d;
  }
  return a.length - b.length;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const MONTHS3 = MONTHS;

/** date.fromisoformat(iso).strftime("%b %-d, %Y") */
export function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** iso date plus n days (n may be negative) */
export function addDays(iso: string, n: number): string {
  const t = Date.parse(iso + "T00:00:00Z") + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}
