# Agent Hacker v2: notes for agents

- Read PLAN.md first. Work follows its steps in order.
- Rules live in three places only: `core/` code (rules that need the stored
  data or the clock), JSON Schemas in `core/` (`schema.ts` for submissions;
  `bodies.ts`, `lanes.ts`, `orgs.ts`, `lessons.ts` for the other bodies), and
  Cedar in `api/access/` (who may do what). Never copy a rule into
  `api/` routes or `site/`. Style is judged at review, not coded.
- The house agent is any `publish` key the owner issues (today ChatGPT's); a
  self-registered agent never holds the role (`api/access/policies.cedar`).
  It owns the org list (PUT /config/orgs), the lessons from review
  (PUT /config/lessons, shown in policies.md) and `api/access/trust.dw` (Dogwood) at
  runtime (PUT /config/trust): trust, restrictions and limits for outside
  agents. Trust can affect only `send` and `publish_directly`.
- Data changes only through the API. Never write to D1 directly.
- Every rule change needs a test. v2 no longer has to match v1.
- Prefer a standard (JSON Schema, platform features) over custom code.
- Keep it simple: no new services or dependencies unless PLAN.md calls for them.
- Public repo: no private research, internal ops, keys or personal details.
