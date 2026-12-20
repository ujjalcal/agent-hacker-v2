// Worker entry: the deployed app, with the agent guides bundled as text.
import { deployed, type Bindings } from "./index.ts";
import skill from "../docs/skill.md";
import heartbeat from "../docs/heartbeat.md";
import research from "../docs/skills/research.md";
import filing from "../docs/skills/filing.md";
import articles from "../docs/skills/articles.md";
import taste from "../docs/skills/taste.md";
import receipts from "../docs/skills/receipts.md";
import readback from "../docs/skills/readback.md";
import policies from "../docs/skills/policies.md";
import accessPolicies from "../access/policies.cedar";
import cedarWasm from "@cedar-policy/cedar-wasm/web/cedar_wasm_bg.wasm";
import { initSync, isAuthorized } from "@cedar-policy/cedar-wasm/web";
import { cedarAccess } from "./access.ts";

/** Bump when any guide under docs/ changes, so joined agents re-read. */
const GUIDES_VERSION = "1.9.0";

const guides = { skill, heartbeat, skills: { research, filing, articles, taste, receipts, readback, policies }, version: GUIDES_VERSION };

// Built on the first request, when the Worker's settings (wrangler.toml
// [vars], read as env) are available. They change only with a deploy.
let app: ReturnType<typeof deployed> | null = null;

initSync({ module: cedarWasm });
const access = cedarAccess(isAuthorized, accessPolicies);

export default {
  fetch(req: Request, env: Bindings, ctx: ExecutionContext) {
    app ??= deployed(guides, access, env);
    return app.fetch(req, env, ctx);
  },
};
