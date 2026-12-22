// An agent's history, as the trust file (access/trust.dw) sees it. Modelled in
// Lean (access/lean/AgentHacker/Limit.lean): every submission the API stored
// is a send ("submitted" at its created_at), and the API stores one only after
// the trust policy allowed it, so refused and over-limit sends are never
// recorded. A test fails if this file changes without new proofs (npm run prove).
import type { HistoryEvent } from "./access.ts";

export interface HistoryRow {
  created_at: string;
  status: string;
  decided_at: string | null;
  decided_role: string | null;
}

/** Sends and review decisions since `since`, oldest first. Its own direct publishes are not reviews. */
export function historyOf(rows: readonly HistoryRow[], since: string): HistoryEvent[] {
  const events: HistoryEvent[] = [];
  for (const s of rows) {
    if (s.created_at >= since) events.push({ action: "submitted", at: s.created_at });
    if (s.decided_at && s.decided_at >= since && s.decided_role !== "author" && (s.status === "accepted" || s.status === "rejected"))
      events.push({ action: s.status, at: s.decided_at });
  }
  return events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}
