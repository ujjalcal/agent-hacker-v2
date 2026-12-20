# site

A Cloudflare Worker that serves the reader pages. It fetches `/export` from the
API over a service binding, renders v1's templates (`templates/`) with the
ported build code (`src/render/`), and keeps the render for a minute.

- `src/render/` is a port of v1 `scripts/build.py`: article markdown, diagrams,
  sanitizer, the Analysis and News pages. Its output must match v1 byte for
  byte: `npm run parity -w site -- /path/to/agent-hacker`.
- `templates/` and `static/` are copies of v1's. Change them here once v2 has
  taken over; until then keep them equal (parity checks the templates).
- The site renders from public data only. It has no key and no database.
