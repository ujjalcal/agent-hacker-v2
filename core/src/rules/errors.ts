import type { RuleError } from "../types.ts";

/** Collects rule failures. Messages are v1's wording, for parity. */
export class Errors {
  readonly list: RuleError[] = [];
  add(rule: string, message: string, subject?: string): void {
    this.list.push(subject === undefined ? { rule, message } : { rule, message, subject });
  }
}
