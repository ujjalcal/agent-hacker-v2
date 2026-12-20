// The real access policies, evaluated by Cedar's Node build, for tests.
import { readFileSync } from "node:fs";
import { isAuthorized } from "@cedar-policy/cedar-wasm/nodejs";
import { cedarAccess } from "../src/access.ts";

export const policiesText = readFileSync(new URL("../access/policies.cedar", import.meta.url), "utf8");
export const schemaText = readFileSync(new URL("../access/policies.cedarschema", import.meta.url), "utf8");
export const access = cedarAccess(isAuthorized, policiesText);
