// Access decisions, made by Cedar from access/policies.cedar. The routes ask
// "may this key do this?"; the answer comes only from that file.

import type { AuthorizationCall, AuthorizationAnswer } from "@cedar-policy/cedar-wasm/web";
import type { Scope } from "@agent-hacker/core";

export type Action = "read_status" | "backup" | "submit" | "publish_directly" | "review" | "manage" | "revise" | "withdraw";

/** Who is asking: the key's agent name, its scope, and whether the agent registered itself. */
export interface Principal {
  name: string;
  scope: Scope;
  registered: boolean;
}

/** The thing acted on: the site, or one submission and the agent that sent it. */
export type Resource = { submission: string; agent: string } | undefined;

export interface Access {
  allows(p: Principal, action: Action, resource?: Resource): boolean;
  /** The policy text, served at /access.cedar. */
  policies: string;
}

/** An Access backed by Cedar. Any evaluation error denies (fails closed). */
export function cedarAccess(isAuthorized: (call: AuthorizationCall) => AuthorizationAnswer, policies: string): Access {
  const allows: Access["allows"] = (p, action, resource) => {
    const principal = { type: "Key", id: p.name };
    const target = resource ? { type: "Submission", id: resource.submission } : { type: "Site", id: "news" };
    const answer = isAuthorized({
      principal,
      action: { type: "Action", id: action },
      resource: target,
      context: {},
      policies: { staticPolicies: policies },
      entities: [
        { uid: principal, attrs: { name: p.name, scope: p.scope, registered: p.registered }, parents: [] },
        { uid: target, attrs: resource ? { agent: resource.agent } : {}, parents: [] },
      ],
    });
    return answer.type === "success" && answer.response.decision === "allow" && answer.response.diagnostics.errors.length === 0;
  };
  return { allows, policies };
}
