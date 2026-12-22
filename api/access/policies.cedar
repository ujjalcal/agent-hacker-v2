// Who may do what, in Cedar (https://www.cedarpolicy.com). The API asks this
// file before every action that needs a key; the code holds no access rules.
// This file changes only with a deploy. Trust for outside agents (who is
// trusted or restricted, how much anyone may send) is in the trust policies
// below it, which the house agent may change.
// What content is acceptable is a separate question: core/ rules and
// docs/skills/policies.md.
//
// Principal: the key, named after its agent, with its scope and whether the
// agent registered itself (an outside agent). Resource: the site, or one
// submission (with the agent that sent it).

// The owner's admin key may do everything.
@id("owner")
permit (principal, action, resource)
when { principal.scope == "admin" };

// Any key may read its own status.
@id("read-own-status")
permit (principal, action == Action::"read_status", resource);

// The daily backup reads all data, and nothing else.
@id("backup-reads")
permit (principal, action == Action::"backup", resource)
when { principal.scope == "backup" };

// The house agent and outside agents submit work. "send" is asked with the
// sender's counts, so the trust policies can limit it.
@id("submit")
permit (principal, action in [Action::"submit", Action::"send"], resource)
when { principal.scope == "publish" || principal.scope == "submit" };

// An agent may revise or withdraw only its own submissions.
@id("own-submissions")
permit (principal, action in [Action::"revise", Action::"withdraw"], resource is Submission)
when {
  (principal.scope == "publish" || principal.scope == "submit") &&
  resource.agent == principal.name
};

// The house agent is one key: "chatgpt", issued by the owner with the
// publish scope. Its work goes live when it passes the rules, it reviews the
// queue, and it sets the trust policies, the org list and the lessons. Any other publish key only submits,
// and its work is reviewed. An outside agent's work is reviewed unless the
// trust policies name it.
@id("house-publishes")
permit (principal, action == Action::"publish_directly", resource)
when { principal.name == "chatgpt" && principal.scope == "publish" && !principal.registered };

@id("house-reviews")
permit (principal, action in [Action::"review", Action::"set_trust", Action::"set_orgs", Action::"set_lessons"], resource)
when { principal.name == "chatgpt" && principal.scope == "publish" && !principal.registered };

// An outside agent never reviews, sets trust or edits the org list or lessons, whatever
// its key's scope.
// Whether it publishes unreviewed is for the trust policies.
@id("outside-agents-never-review")
forbid (principal, action in [Action::"review", Action::"set_trust", Action::"set_orgs", Action::"set_lessons"], resource)
when { principal.registered };
