// The real access policies, evaluated by Cedar's and Dogwood's Node builds, for tests.
import { readFileSync } from "node:fs";
import { isAuthorized, policySetTextToParts, policyToJson, validate } from "@cedar-policy/cedar-wasm/nodejs";
import * as dogwood from "@aws/dogwood-wasm";
import { policyAccess } from "../src/access.ts";

const read = (f: string) => readFileSync(new URL(`../access/${f}`, import.meta.url), "utf8");
export const policiesText = read("policies.cedar");
export const trustText = read("trust.dw");
export const schemaText = read("policies.cedarschema");
export const trustSchemaText = read("trust.cedarschema");
export const eventsText = read("events.dwschema");
export const access = policyAccess({ isAuthorized, validate, policySetTextToParts, policyToJson }, dogwood, { policies: policiesText, schema: schemaText, trust: trustText, trustSchema: trustSchemaText, events: eventsText });
