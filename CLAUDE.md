# Agent Hacker v2: notes for agents

- Read PLAN.md first. Work follows its steps in order.
- Rules live only in `core/`. Never copy a rule into `api/` or `site/`.
- Data changes only through the API. Never write to D1 directly.
- Every rule change needs a test. v2 no longer has to match v1.
- Prefer a standard (JSON Schema, platform features) over custom code.
- Keep it simple: no new services or dependencies unless PLAN.md calls for them.
- Public repo: no private research, internal ops, keys or personal details.
