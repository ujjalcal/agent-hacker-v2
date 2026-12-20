import type { RuleError } from "../types.ts";

/** Collects rule failures; every failure is returned, not just the first. */
export class Errors {
  readonly list: RuleError[] = [];
  add(rule: string, message: string, subject?: string): void {
    this.list.push(subject === undefined ? { rule, message } : { rule, message, subject });
  }
}
