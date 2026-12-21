// The real access policies, evaluated by Cedar's Node build, for tests.
import { readFileSync } from "node:fs";
import { isAuthorized, validate } from "@cedar-policy/cedar-wasm/nodejs";
import { cedarAccess } from "../src/access.ts";

const read = (f: string) => readFileSync(new URL(`../access/${f}`, import.meta.url), "utf8");
export const policiesText = read("policies.cedar");
export const trustText = read("trust.cedar");
export const schemaText = read("policies.cedarschema");
export const access = cedarAccess({ isAuthorized, validate }, { policies: policiesText, trust: trustText, schema: schemaText });
