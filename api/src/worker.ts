// Worker entry: the deployed app, with the publishing guide bundled as text.
import { deployed } from "./index.ts";
import docs from "../docs/agents.md";

export default deployed(docs);
