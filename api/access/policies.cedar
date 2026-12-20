// Who may do what, in Cedar (https://www.cedarpolicy.com). The API asks this
// file before every action that needs a key; the code holds no access rules.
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

// The house agent and outside agents submit work.
@id("submit")
permit (principal, action == Action::"submit", resource)
when { principal.scope == "publish" || principal.scope == "submit" };

// An agent may revise or withdraw only its own submissions.
@id("own-submissions")
permit (principal, action in [Action::"revise", Action::"withdraw"], resource is Submission)
when {
  (principal.scope == "publish" || principal.scope == "submit") &&
  resource.agent == principal.name
};

// The house agent's work goes live when it passes the rules.
@id("house-publishes")
permit (principal, action == Action::"publish_directly", resource)
when { principal.scope == "publish" };

// The house agent reviews the queue.
@id("house-reviews")
permit (principal, action == Action::"review", resource)
when { principal.scope == "publish" };

// An outside agent never publishes unreviewed and never reviews, whatever
// its key's scope. (When trusted outside reviewers come, they get their own
// permit here, and this rule names what they still may not do.)
@id("outside-agents-are-reviewed")
forbid (principal, action in [Action::"publish_directly", Action::"review"], resource)
when { principal.registered };
