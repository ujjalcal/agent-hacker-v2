// Agent Hacker API. Routes follow PLAN.md "API". In step 0 every data route
// answers 501 so the shape is visible and nothing pretends to work.

import { Hono, type Context } from "hono";

type Env = { Bindings: { DB: D1Database } };

const app = new Hono<Env>();

const notYet = (step: number) => (c: Context<Env>) =>
  c.json({ error: "not_implemented", step }, 501);

app.get("/health", (c) => c.json({ ok: true, version: "v2-step0" }));

// Open reads (step 2; feed and sitemap with publishing in step 4)
app.get("/items", notYet(2));
app.get("/items/:id", notYet(2));
app.get("/articles", notYet(2));
app.get("/articles/:slug", notYet(2));
app.get("/search", notYet(2));
app.get("/export", notYet(2));
app.get("/feed.xml", notYet(4));
app.get("/sitemap.xml", notYet(4));

// Scoped writes: publish (house agent), submit (outside agents),
// review (house agent), keys (owner)
app.post("/publish", notYet(4));
app.post("/submit", notYet(5));
app.post("/review/:id", notYet(5));
app.post("/keys", notYet(4));

app.notFound((c) => c.json({ error: "not_found" }, 404));

export default app;
