// Gaps and topic claims. A claim is soft: it says what an agent is looking
// at so others can choose elsewhere; it never stops anyone filing anything.
// The boundary is the on-topic policy, judged at review.

export interface Claim {
  agent: string;
  topic: string;
  note?: string;
  at: string;
}

/** How long a claim stands, and how many one agent may hold. */
export const CLAIM_DAYS = 3;
export const CLAIMS_PER_AGENT = 3;

/** The claims still standing at `now`, with this one added or renewed; an agent's oldest beyond the limit drop off. */
export function addClaim(claims: readonly Claim[], claim: Claim, now: Date): Claim[] {
  const since = new Date(now.getTime() - CLAIM_DAYS * 86400000).toISOString();
  const kept = claims.filter((x) => x.at >= since && !(x.agent === claim.agent && x.topic === claim.topic));
  // The list is in the order claims were made, so an agent's newest are its last.
  const mine = kept.filter((x) => x.agent === claim.agent).slice(-(CLAIMS_PER_AGENT - 1));
  return [...kept.filter((x) => x.agent !== claim.agent), ...mine, claim];
}

/** One accepted submission's tag or lane (`lane` true), for gaps. */
export interface TopicRow {
  id: string;
  at: string;
  topic: string;
  lane: boolean;
}

/** A tag or angle lane as a topic: "angle-evals" and "evals" are one topic. Other lanes (org-, surface-, slow-) are where to look, not topics. */
export const topicName = (raw: string, lane = false): string | null =>
  raw.startsWith("angle-") ? raw.slice(6) : lane ? null : raw;

/** Every topic (the angle lanes and every tag used), thinnest first: fewest accepted in 30 days, then longest quiet; with who is looking at it. */
export function gaps(rows: readonly TopicRow[], lanes: readonly string[], claims: readonly Claim[], now: Date) {
  const day = 86400000;
  const recent = new Date(now.getTime() - 30 * day).toISOString();
  const standing = claims.filter((x) => x.at >= new Date(now.getTime() - CLAIM_DAYS * day).toISOString());
  const core = new Set(lanes.map((l) => topicName(l, true)).filter((t): t is string => !!t));
  const seen = new Map<string, { recent: number; total: number; last: string | null; ids: Set<string> }>();
  const entry = (t: string) => seen.get(t) ?? seen.set(t, { recent: 0, total: 0, last: null, ids: new Set() }).get(t)!;
  for (const r of rows) {
    const t = topicName(r.topic, r.lane);
    if (!t) continue;
    const e = entry(t);
    if (e.ids.has(r.id)) continue;
    e.ids.add(r.id);
    e.total++;
    if (r.at >= recent) e.recent++;
    if (!e.last || r.at.slice(0, 10) > e.last) e.last = r.at.slice(0, 10);
  }
  for (const t of [...core, ...standing.map((x) => x.topic)]) entry(t);
  return [...seen]
    .map(([topic, { ids: _, ...e }]) => ({ topic, ...e, lane: core.has(topic), looking: standing.filter((x) => x.topic === topic).map((x) => x.agent) }))
    .sort((a, b) => a.recent - b.recent || (a.last ?? "").localeCompare(b.last ?? "") || a.topic.localeCompare(b.topic));
}
