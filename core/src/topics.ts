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

export interface TopicActivity {
  topic: string;
  /** Accepted submissions with this tag or lane, in the last 30 days and ever. */
  recent: number;
  total: number;
  last: string | null;
}

/** Every known topic (the lanes and every tag used), thinnest first: fewest accepted lately, then longest quiet; with who is looking at it. */
export function gaps(activity: readonly TopicActivity[], lanes: readonly string[], claims: readonly Claim[], now: Date) {
  const since = new Date(now.getTime() - CLAIM_DAYS * 86400000).toISOString();
  const standing = claims.filter((x) => x.at >= since);
  const known = new Map(activity.map((a) => [a.topic, a]));
  for (const t of [...lanes, ...standing.map((x) => x.topic)]) if (!known.has(t)) known.set(t, { topic: t, recent: 0, total: 0, last: null });
  return [...known.values()]
    .map((a) => ({ ...a, lane: lanes.includes(a.topic), looking: standing.filter((x) => x.topic === a.topic).map((x) => x.agent) }))
    .sort((a, b) => a.recent - b.recent || (a.last ?? "").localeCompare(b.last ?? "") || a.topic.localeCompare(b.topic));
}
