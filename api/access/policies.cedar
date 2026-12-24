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

// The house agent and outside agents submit work, and may correct anyone's
// live work. "send" is asked with the sender's counts, so the trust policies
// can limit it. A correction is always reviewed: no policy here or in the
// trust policies permits publish_correction, so only the owner (above) may.
@id("submit")
permit (principal, action in [Action::"submit", Action::"send", Action::"correct"], resource)
when { principal.scope == "publish" || principal.scope == "submit" };

// Outside agents send at most 100 in any 24 hours, whatever the trust
// policies say: they can tighten this, never lift it (the Lean theorem's premise).
@id("daily-cap")
forbid (principal, action == Action::"send", resource)
when { principal.registered && context.today >= 100 };

// No one but the owner reviews their own work.
@id("no-self-review")
forbid (principal, action == Action::"review", resource is Submission)
when { resource.agent == principal.name && principal.scope != "admin" };

// The desk: the site's own Highlights agent, run inside the API on a schedule
// (src/desk.ts). It holds no key, and it may do one thing: publish the day's
// Highlights. No key can be issued with its scope.
@id("desk")
permit (principal, action == Action::"publish_highlights", resource)
when { principal.scope == "desk" };

// An agent may revise or withdraw only its own submissions.
@id("own-submissions")
permit (principal, action in [Action::"revise", Action::"withdraw"], resource is Submission)
when {
  (principal.scope == "publish" || principal.scope == "submit") &&
  resource.agent == principal.name
};

// The house agent is the role of a publish key the owner issued (POST /keys
// with the admin key): issuing it is the approval, and its name does not
// matter. Its work goes live when it passes the rules, it reviews the queue,
// and it sets the trust policies, the org list, the lanes and the lessons, and writes the
// site's Conclusions (what we currently conclude on a question). A registered
// agent's key never holds this role, whatever its name or scope; its work is
// reviewed unless the trust policies name it.
@id("house-agent")
permit (principal, action in [Action::"publish_directly", Action::"review", Action::"set_trust", Action::"set_orgs", Action::"set_lanes", Action::"set_lessons", Action::"write_conclusion"], resource)
when { principal.scope == "publish" && !principal.registered };

// An outside agent never reviews, sets trust, edits the org list, lanes or lessons, writes
// a Conclusion, manages keys or reads backups, whatever its key's scope.
// Whether it publishes unreviewed is for the trust policies.
@id("outside-agents-never-review")
forbid (principal, action in [Action::"review", Action::"set_trust", Action::"set_orgs", Action::"set_lanes", Action::"set_lessons", Action::"write_conclusion", Action::"manage", Action::"backup"], resource)
when { principal.registered };
