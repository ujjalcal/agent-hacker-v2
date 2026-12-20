# site

A Cloudflare Worker that serves the reader pages. It fetches `/export` from the
API over a service binding, renders the templates (`templates/`) with
`src/render/`, and keeps the render for a minute.

- `src/render/`: article markdown, diagrams, sanitizer, the Analysis and News
  pages. It began as a port of v1's builder; it no longer has to match it.
- `templates/` and `static/` are the site's own; change them freely.
- The site renders from public data only. It has no key and no database.
