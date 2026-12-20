// Mermaid sequenceDiagram subset -> inline SVG, ported from v1 build.py.
// No client JS: the site's CSP allows none from elsewhere. Anything outside
// the subset is an error, so a typo never draws a phantom lifeline.

import { md5 } from "./md5.ts";
import { esc, pyLen } from "./py.ts";

const ACTOR = "[A-Za-z][A-Za-z0-9_]*";
type Ev =
  | ["frame", string, string]
  | ["else", string]
  | ["end"]
  | ["note", string, string | undefined, string]
  | ["msg", string, string, string, boolean];

const fdiv = (a: number, b: number) => Math.floor(a / b);
const strip = (s: string) => s.replace(/^\s+|\s+$/g, "");

function parse(lines: string[], src: string) {
  const participants = new Map<string, string>();
  const order: string[] = [];
  const events: Ev[] = [];
  const body = lines.map(strip).filter((l) => l && !l.startsWith("%%"));
  if (!body.length || body[0] !== "sequenceDiagram") throw new Error(`${src}: mermaid fence must start with sequenceDiagram`);
  let depth = 0;
  let m: RegExpExecArray | null;
  for (const ln of body.slice(1)) {
    if ((m = new RegExp(`^participant\\s+(${ACTOR})(?:\\s+as\\s+(.+))?$`).exec(ln))) {
      if (participants.has(m[1]!)) throw new Error(`${src}: duplicate participant '${m[1]}'`);
      participants.set(m[1]!, m[2] ?? m[1]!);
      order.push(m[1]!);
    } else if ((m = /^(opt|alt|loop)\s+(.+)$/.exec(ln))) {
      depth++;
      events.push(["frame", m[1]!, m[2]!]);
    } else if ((m = /^else\s+(.+)$/.exec(ln))) {
      if (depth === 0) throw new Error(`${src}: else outside frame`);
      events.push(["else", m[1]!]);
    } else if (ln === "end") {
      if (depth === 0) throw new Error(`${src}: end without frame`);
      depth--;
      events.push(["end"]);
    } else if ((m = new RegExp(`^Note\\s+(?:over|left of|right of)\\s+(${ACTOR})(?:\\s*,\\s*(${ACTOR}))?\\s*:\\s*(.+)$`).exec(ln))) {
      for (const id of [m[1], m[2]]) if (id && !participants.has(id)) throw new Error(`${src}: note references undeclared participant '${id}'`);
      events.push(["note", m[1]!, m[2], m[3]!]);
    } else if ((m = new RegExp(`^(${ACTOR})\\s*(-->>|->>)\\s*(${ACTOR})\\s*:\\s*(.+)$`).exec(ln))) {
      for (const id of [m[1]!, m[3]!]) if (!participants.has(id)) throw new Error(`${src}: message references undeclared participant '${id}'`);
      events.push(["msg", m[1]!, m[3]!, m[4]!, m[2] === "-->>"]);
    } else throw new Error(`${src}: unsupported mermaid line '${ln}'`);
  }
  if (depth !== 0) throw new Error(`${src}: unclosed opt/alt/loop frame`);
  if (order.length < 2 || !events.some((e) => e[0] === "msg")) throw new Error(`${src}: mermaid needs >=2 participants and >=1 message`);
  return { participants, order, events };
}

export function renderMermaid(lines: string[], src = "synthesis"): string {
  const { participants, order, events } = parse(lines, src);
  const body = lines.map(strip).filter(Boolean);
  const label = (a: string) => participants.get(a)!;
  const colW = new Map(order.map((a) => [a, Math.max(96, Math.min(184, pyLen(label(a)) * 8 + 28))]));
  const top = 52;
  const H = { msg: 38, note: 36, frame: 30, else: 26, end: 16 } as const;
  const width = [...colW.values()].reduce((s, v) => s + v, 0) + 16;
  const height = top + events.reduce((s, e) => s + H[e[0]], 0) + 14;
  const x = new Map<string, number>();
  let cx = 8;
  for (const a of order) {
    x.set(a, cx + fdiv(colW.get(a)!, 2));
    cx += colW.get(a)!;
  }
  const X = (a: string) => x.get(a)!;
  const uid = "seq" + md5(body.join("\n")).slice(0, 8);
  const out = [
    `<div class="seq-diagram"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Sequence diagram">` +
      `<defs><marker id="${uid}" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">` +
      `<path class="seq-arrow" d="M0,0 L8,3 L0,6 z"></path></marker></defs>`,
  ];
  const ys: number[] = [];
  let y = top;
  for (const ev of events) {
    ys.push(y);
    y += H[ev[0]];
  }
  const spans = new Map<number, [number, number]>();
  const open: [number, Set<string>][] = [];
  events.forEach((ev, i) => {
    if (ev[0] === "frame") open.push([i, new Set()]);
    else if (ev[0] === "msg" && open.length) for (const fr of open) fr[1].add(ev[1]).add(ev[2]);
    else if (ev[0] === "note" && open.length) {
      for (const fr of open) {
        fr[1].add(ev[1]);
        if (ev[2]) fr[1].add(ev[2]);
      }
    } else if (ev[0] === "end" && open.length) {
      const [fi, actors] = open.pop()!;
      const xs = actors.size ? [...actors].map(X) : [fdiv(width, 2)];
      spans.set(fi, [Math.max(6, Math.min(...xs) - 52), Math.min(width - 6, Math.max(...xs) + 52)]);
    }
  });
  const stack: [number, Ev][] = [];
  events.forEach((ev, i) => {
    if (ev[0] === "frame") stack.push([i, ev]);
    else if (ev[0] === "else" && stack.length) {
      const [fi] = stack[stack.length - 1]!;
      const [lo, hi] = spans.get(fi) ?? [14, width - 14];
      out.push(
        `<line class="seq-frame" x1="${lo}" y1="${ys[i]! + 4}" x2="${hi}" y2="${ys[i]! + 4}"></line>` +
          `<text class="seq-frame-label" x="${lo + 8}" y="${ys[i]! + 18}">[${esc(ev[1], false)}]</text>`,
      );
    } else if (ev[0] === "end" && stack.length) {
      const [fi, fev] = stack.pop()! as [number, ["frame", string, string]];
      const fy = ys[fi]! + 2;
      const fh = ys[i]! + H.end - fy - 2;
      let [lo, hi] = spans.get(fi) ?? [6, width - 6];
      lo += 7 * stack.length;
      hi -= 7 * stack.length;
      out.push(
        `<rect class="seq-frame" x="${lo}" y="${fy}" width="${hi - lo}" height="${fh}" rx="6"></rect>` +
          `<text class="seq-frame-label" x="${lo + 8}" y="${fy + 16}">${fev[1]} [${esc(fev[2], false)}]</text>`,
      );
    }
  });
  for (const a of order) {
    const bw = Math.min(colW.get(a)! - 10, Math.max(64, pyLen(label(a)) * 8 + 20));
    out.push(
      `<rect class="seq-actor" x="${X(a) - fdiv(bw, 2)}" y="8" width="${bw}" height="28" rx="6"></rect>` +
        `<text class="seq-actor-label" x="${X(a)}" y="26" text-anchor="middle">${esc(label(a), false)}</text>` +
        `<line class="seq-life" x1="${X(a)}" y1="36" x2="${X(a)}" y2="${height - 8}"></line>`,
    );
  }
  events.forEach((ev, i) => {
    const yy = ys[i]! + 24;
    if (ev[0] === "note") {
      const [, a, b, text] = ev;
      const x1 = X(a), x2 = b ? X(b) : X(a);
      let lo = Math.min(x1, x2), hi = Math.max(x1, x2);
      if (lo === hi) (lo -= 62), (hi += 62);
      else (lo -= 30), (hi += 30);
      lo = Math.max(10, lo);
      hi = Math.min(width - 10, hi);
      out.push(
        `<rect class="seq-note" x="${lo}" y="${yy - 15}" width="${hi - lo}" height="26" rx="4"></rect>` +
          `<text class="seq-note-label" x="${fdiv(lo + hi, 2)}" y="${yy + 2}" text-anchor="middle">${esc(text, false)}</text>`,
      );
    } else if (ev[0] === "msg") {
      const [, a, b, text, reply] = ev;
      const cls = reply ? "seq-reply" : "seq-msg";
      if (a === b) {
        out.push(
          `<path class="${cls}" d="M${X(a)},${yy - 10} h36 v16 h-32" marker-end="url(#${uid})"></path>` +
            `<text class="seq-label" x="${X(a) + 42}" y="${yy + 2}">${esc(text, false)}</text>`,
        );
      } else {
        let lx = Math.abs(X(b) - X(a)) > 124 ? fdiv(2 * X(a) + X(b), 3) : fdiv(X(a) + X(b), 2);
        let anchor = "middle";
        if (lx < 90) (anchor = "start"), (lx = Math.max(12, lx - 70));
        if (lx > width - 90) (anchor = "end"), (lx = Math.min(width - 12, lx + 70));
        out.push(
          `<line class="${cls}" x1="${X(a)}" y1="${yy}" x2="${X(b)}" y2="${yy}" marker-end="url(#${uid})"></line>` +
            `<text class="seq-label" x="${lx}" y="${yy - 6}" text-anchor="${anchor}">${esc(text, false)}</text>`,
        );
      }
    }
  });
  out.push("</svg></div>");
  return out.join("");
}
