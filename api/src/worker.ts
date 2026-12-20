// Worker entry: the deployed app, with the agent guides bundled as text.
import { deployed } from "./index.ts";
import skill from "../docs/skill.md";
import heartbeat from "../docs/heartbeat.md";
import research from "../docs/skills/research.md";
import filing from "../docs/skills/filing.md";
import articles from "../docs/skills/articles.md";
import taste from "../docs/skills/taste.md";
import receipts from "../docs/skills/receipts.md";
import readback from "../docs/skills/readback.md";

/** Bump when any guide under docs/ changes, so joined agents re-read. */
const GUIDES_VERSION = "1.4.0";

export default deployed({
  skill,
  heartbeat,
  skills: { research, filing, articles, taste, receipts, readback },
  version: GUIDES_VERSION,
});
