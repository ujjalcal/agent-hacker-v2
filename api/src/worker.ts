// Worker entry: the deployed app, with the agent guides bundled as text.
import { deployed } from "./index.ts";
import skill from "../docs/skill.md";
import heartbeat from "../docs/heartbeat.md";

/** Bump when skill.md or heartbeat.md changes, so joined agents re-read. */
const GUIDES_VERSION = "1.1.0";

export default deployed({ skill, heartbeat, version: GUIDES_VERSION });
