// Access decisions. Two policy files:
// - access/policies.cedar: who may do what. Fixed; changes only with a deploy.
//   Decided by Cedar.
// - access/trust.dw: trust for outside agents (who is trusted, who is
//   restricted, how much anyone may send). The house agent may replace it
//   through PUT /config/trust. It is Dogwood (Cedar plus conditions over the
//   agent's history) and is read only for the actions in TRUST_ACTIONS, so
//   nothing written there can grant any other action.

import type { AuthorizationAnswer, AuthorizationCall, ValidationAnswer, ValidationCall } from "@cedar-policy/cedar-wasm/web";
import type { DogwoodAuthorizer, ValidateReport } from "@aws/dogwood-wasm";
import type { Scope } from "@agent-hacker/core";

export type Action = "read_status" | "backup" | "submit" | "send" | "publish_directly" | "review" | "manage" | "set_trust" | "set_orgs" | "set_lessons" | "set_lanes" | "revise" | "withdraw" | "correct" | "publish_correction" | "publish_highlights" | "write_conclusion";

/** The only actions the trust file can affect. */
export const TRUST_ACTIONS: ReadonlySet<Action> = new Set(["send", "publish_directly"]);

/** Who is asking: the key's agent name, its scope, and whether the agent registered itself. */
export interface Principal {
  name: string;
  scope: Scope;
  registered: boolean;
}

/** The thing acted on: the site, or one submission and the agent that sent it. */
export type Resource = { submission: string; agent: string } | undefined;

/** One thing that happened to an agent's work, for the trust file's temporal conditions. */
export interface HistoryEvent {
  action: "submitted" | "accepted" | "rejected";
  at: string;
}

export interface Ask {
  resource?: Resource;
  /** For send: submissions waiting for review, and sent in the last 24 hours. */
  context?: { pending: number; today: number };
  /** The trust policies in force; the bundled default when absent. */
  trust?: string | null | undefined;
  /** The agent's history (oldest first), for trust decisions. */
  history?: HistoryEvent[] | undefined;
  /** When the decision is made; now when absent. */
  at?: Date;
}

/** A decision, and the trust policies (by @id) that decided it, when trust was asked. */
export interface Decision {
  allowed: boolean;
  by: string[];
}

export interface Access {
  allows(p: Principal, action: Action, ask?: Ask): boolean;
  decide(p: Principal, action: Action, ask?: Ask): Decision;
  /** The fixed policies, as text. */
  policies: string;
  /** The default trust policies, used until the house agent sets its own. */
  trust: string;
  /** Problems with proposed trust policies; empty when they are valid. */
  check(trust: string): string[];
  /** Dogwood's lowering to plain Cedar and the trust schemas, for the proofs (claims.ts). */
  lower: Dogwood["lower"];
  trustFiles: { trustSchema: string; events: string };
}

type Cedar = {
  isAuthorized: (call: AuthorizationCall) => AuthorizationAnswer;
  validate: (call: ValidationCall) => ValidationAnswer;
  policySetTextToParts: (text: string) => { type: string; policies?: string[] };
  policyToJson: (policy: string) => { type: string; json?: unknown };
};

type Expr = Record<string, unknown>;
const isRegistered = (e: Expr): boolean => {
  const dot = e["."] as { left?: Expr; attr?: string } | undefined;
  if (dot) return dot.attr === "registered" && (dot.left?.["Var"] as string | undefined) === "principal";
  const and = e["&&"] as { left: Expr; right: Expr } | undefined;
  return !!and && (isRegistered(and.left) || isRegistered(and.right));
};

/**
 * The forbids in a (lowered) trust file that could apply to the owner or a
 * house agent: every forbid must require principal.registered in a when
 * condition, as a conjunct. Sound (a file that passes never limits them),
 * strict (a safe forbid written another way is refused). The build proves
 * the same claim with the solver (claims.ts).
 */
export function forbidsNotScoped(cedar: Cedar, lowered: string): string[] {
  const parts = cedar.policySetTextToParts(lowered);
  return (parts.policies ?? []).flatMap((text) => {
    const p = cedar.policyToJson(text).json as { effect: string; annotations?: { id?: string }; conditions: { kind: string; body: Expr }[] };
    const scoped = p.conditions.some((c) => c.kind === "when" && isRegistered(c.body));
    return p.effect === "forbid" && !scoped ? [p.annotations?.id ?? text.slice(0, 60)] : [];
  });
}

type Dogwood = {
  DogwoodAuthorizer: new (source: string, actionSchema: string, eventSchema?: string | null) => DogwoodAuthorizer;
  validate: (source: string, actionSchema: string, eventSchema?: string | null) => ValidateReport;
  lower: (source: string, actionSchema: string, eventSchema?: string | null) => { cedar_policies: string; cedar_schema: string };
};

/** Sending is allowed unless the trust file forbids it (as when it was plain Cedar beside policies.cedar). */
export const MAY_SEND = '@id("may-send")\npermit (principal, action == Action::"send", resource);\n';

/** Trust files written before Dogwood said context.pending; Dogwood groups it as context.state.pending. */
export const currentTrust = (trust: string) => trust.replace(/\bcontext\.(pending|today)\b/g, "context.state.$1");

const seconds = (d: string | Date) => Math.floor(new Date(d).getTime() / 1000);

/** Each policy's @id, in source order (Dogwood reports deciding policies by index). */
export const policyIds = (source: string) =>
  [...source.replace(/\/\/.*$/gm, "").matchAll(/((?:@\w+\("[^"]*"\)\s*)*)\b(?:permit|forbid)\s*\(/g)].map((m, i) => /@id\("([^"]*)"\)/.exec(m[1]!)?.[1] ?? `policy${i}`);

/** An Access backed by Cedar (fixed policies) and Dogwood (trust). Any error denies (fails closed). */
export function policyAccess(
  cedar: Cedar,
  dogwood: Dogwood,
  files: { policies: string; schema: string; trust: string; trustSchema: string; events: string },
): Access {
  const base = (p: Principal, action: Action, resource: Resource, counts?: { pending?: number; today?: number }) => {
    const principal = { type: "Key", id: p.name };
    const target = resource ? { type: "Submission", id: resource.submission } : { type: "Site", id: "news" };
    const answer = cedar.isAuthorized({
      principal,
      action: { type: "Action", id: action },
      resource: target,
      context: action === "send" ? { pending: counts?.pending ?? 0, today: counts?.today ?? 0 } : {},
      policies: { staticPolicies: files.policies },
      entities: [
        { uid: principal, attrs: { name: p.name, scope: p.scope, registered: p.registered }, parents: [] },
        { uid: target, attrs: resource ? { agent: resource.agent } : {}, parents: [] },
      ],
    });
    return answer.type === "success" && answer.response.decision === "allow" && answer.response.diagnostics.errors.length === 0;
  };
  const trusted = (p: Principal, action: Action, ask: Ask): Decision => {
    const key = { type: "Key", id: p.name };
    const site = { type: "Site", id: "news" };
    const entities = [{ ...key, attrs: { name: p.name, scope: p.scope, registered: p.registered } }, { ...site, attrs: {} }];
    const input = { agent: p.name };
    let auth: DogwoodAuthorizer | undefined;
    const source = MAY_SEND + currentTrust(ask.trust ?? files.trust);
    try {
      auth = new dogwood.DogwoodAuthorizer(source, files.trustSchema, files.events);
      let last = 0;
      for (const h of ask.history ?? []) {
        last = Math.max(last, seconds(h.at));
        auth.isAuthorized({ action: `Action::${h.action}`, kind: "response", timestamp: last, principal: key, resource: site, logged: { input }, entities });
      }
      const { pending = 0, today = 0 } = ask.context ?? {};
      const d = auth.isAuthorized({
        action: `Action::${action}`,
        kind: "request",
        timestamp: Math.max(last, seconds(ask.at ?? new Date())),
        principal: key,
        resource: site,
        context: { input, ...(action === "send" ? { state: { pending, today } } : {}) },
        logged: { input },
        entities,
      });
      const ids = policyIds(source);
      return { allowed: d?.allowed === true, by: (d?.determining_rules ?? []).map((i) => ids[i] ?? `policy${i}`) };
    } catch {
      return { allowed: false, by: ["error"] };
    } finally {
      auth?.free();
    }
  };
  const decide: Access["decide"] = (p, action, ask = {}) => {
    // The trust file is for outside agents only; it never limits the owner or the house agent.
    if (!TRUST_ACTIONS.has(action) || !p.registered) return { allowed: base(p, action, ask.resource, ask.context), by: [] };
    if (action === "send" && !base(p, action, ask.resource, ask.context)) return { allowed: false, by: ["daily-cap"] };
    return trusted(p, action, ask);
  };
  const check = (trust: string): string[] => {
    if (trust.length > 20000) return ["trust policies must be at most 20,000 characters"];
    try {
      const source = MAY_SEND + currentTrust(trust);
      const r = dogwood.validate(source, files.trustSchema, files.events);
      if (r.errors.length) return r.errors.map((d) => d.message);
      return forbidsNotScoped(cedar, dogwood.lower(source, files.trustSchema, files.events).cedar_policies).map(
        (id) => `forbid "${id}" could limit the owner or a house agent: start its when condition with principal.registered &&`,
      );
    } catch (e) {
      return [((e as { diagnostic?: { message?: string } }).diagnostic?.message ?? String(e))];
    }
  };
  return {
    allows: (p, action, ask) => decide(p, action, ask).allowed,
    decide,
    policies: files.policies,
    trust: files.trust,
    check,
    lower: dogwood.lower,
    trustFiles: { trustSchema: files.trustSchema, events: files.events },
  };
}
