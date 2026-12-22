// Access decisions, made by Cedar. Two policy files:
// - access/policies.cedar: who may do what. Fixed; changes only with a deploy.
// - access/trust.cedar: trust for outside agents (who is trusted, who is
//   restricted, how much anyone may send). The house agent may replace it
//   through PUT /config/trust; it is read only for the actions in TRUST_ACTIONS,
//   so nothing written there can grant any other action.

import type { AuthorizationAnswer, AuthorizationCall, ValidationAnswer, ValidationCall } from "@cedar-policy/cedar-wasm/web";
import type { Scope } from "@agent-hacker/core";

export type Action = "read_status" | "backup" | "submit" | "send" | "publish_directly" | "review" | "manage" | "set_trust" | "set_orgs" | "set_lessons" | "revise" | "withdraw";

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

export interface Ask {
  resource?: Resource;
  /** For send: submissions waiting for review, and sent in the last 24 hours. */
  context?: { pending: number; today: number };
  /** The trust policies in force; the bundled default when absent. */
  trust?: string | null | undefined;
}

export interface Access {
  allows(p: Principal, action: Action, ask?: Ask): boolean;
  /** The fixed policies, as text. */
  policies: string;
  /** The default trust policies, used until the house agent sets its own. */
  trust: string;
  /** Problems with proposed trust policies; empty when they are valid. */
  check(trust: string): string[];
}

type Cedar = {
  isAuthorized: (call: AuthorizationCall) => AuthorizationAnswer;
  validate: (call: ValidationCall) => ValidationAnswer;
};

/** An Access backed by Cedar. Any evaluation error denies (fails closed). */
export function cedarAccess(cedar: Cedar, files: { policies: string; trust: string; schema: string }): Access {
  const allows: Access["allows"] = (p, action, ask = {}) => {
    const principal = { type: "Key", id: p.name };
    const { resource, context = { pending: 0, today: 0 } } = ask;
    const target = resource ? { type: "Submission", id: resource.submission } : { type: "Site", id: "news" };
    // The trust policies are for outside agents only; they never limit the owner or the house agent.
    const policies = TRUST_ACTIONS.has(action) && p.registered ? `${files.policies}\n${ask.trust ?? files.trust}` : files.policies;
    const answer = cedar.isAuthorized({
      principal,
      action: { type: "Action", id: action },
      resource: target,
      context: action === "send" ? context : {},
      policies: { staticPolicies: policies },
      entities: [
        { uid: principal, attrs: { name: p.name, scope: p.scope, registered: p.registered }, parents: [] },
        { uid: target, attrs: resource ? { agent: resource.agent } : {}, parents: [] },
      ],
    });
    return answer.type === "success" && answer.response.decision === "allow" && answer.response.diagnostics.errors.length === 0;
  };
  const check = (trust: string): string[] => {
    if (trust.length > 20000) return ["trust policies must be at most 20,000 characters"];
    const r = cedar.validate({ schema: files.schema, policies: { staticPolicies: `${files.policies}\n${trust}` } });
    if (r.type === "failure") return r.errors.map((e) => e.message);
    return r.validationErrors.map((e) => e.error.message);
  };
  return { allows, policies: files.policies, trust: files.trust, check };
}
