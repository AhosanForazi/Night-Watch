// Evaluates compiled rules (Rule Language §1.2-§1.4).
import { CompiledRule, CompiledRuleset, Condition, Decision, Json, Leaf, Reason } from "../types";

const isMissing = (v: unknown) => v === undefined || v === null;
const sameType = (a: unknown, b: unknown) => typeof a === typeof b && a !== null && b !== null;
const norm = (s: string) => s.normalize("NFC").toLowerCase();

/** One leaf. Never throws; missing / wrong type -> false (except is_missing). */
export function evalLeaf(leaf: Leaf, fact: Json | undefined): boolean {
  const v = leaf.value;
  if (leaf.op === "is_missing") return isMissing(fact);
  if (isMissing(fact) || typeof fact === "object") return false;
  switch (leaf.op) {
    case "eq":
      return sameType(fact, v) && fact === v;
    case "neq":
      return sameType(fact, v) && fact !== v;
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (typeof fact !== "number" || typeof v !== "number") return false;
      if (leaf.op === "gt") return fact > v;
      if (leaf.op === "gte") return fact >= v;
      if (leaf.op === "lt") return fact < v;
      return fact <= v;
    }
    case "in":
      return Array.isArray(v) && v.some((x) => sameType(x, fact) && x === fact);
    case "not_in":
      return Array.isArray(v) && !v.some((x) => sameType(x, fact) && x === fact);
    case "contains_any": {
      if (typeof fact !== "string" || !Array.isArray(v)) return false;
      const f = norm(fact);
      return v.some((x) => typeof x === "string" && f.includes(norm(x)));
    }
  }
  return false;
}

export function evalCondition(c: Condition, facts: (name: string) => Json): boolean {
  if ("all" in c) return c.all.every((x) => evalCondition(x, facts));
  if ("any" in c) return c.any.some((x) => evalCondition(x, facts));
  if ("not" in c) return !evalCondition(c.not, facts);
  return evalLeaf(c, facts(c.fact));
}

/** Every fact name a condition reads, in reading order, without duplicates. */
export function factsOf(c: Condition, out: string[] = []): string[] {
  if ("all" in c) c.all.forEach((x) => factsOf(x, out));
  else if ("any" in c) c.any.forEach((x) => factsOf(x, out));
  else if ("not" in c) factsOf(c.not, out);
  else if (!out.includes(c.fact)) out.push(c.fact);
  return out;
}

/** Priority ascending, ties by id in code-point order. */
export function sortRules(rules: CompiledRule[]): CompiledRule[] {
  return [...rules].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const SEVERITY: Record<Decision, number> = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

export interface RuleResult {
  decision: Decision;
  reasons: Reason[];
  matched: CompiledRule[];
}

/**
 * Runs the ruleset. How several matches combine is NOT defined by the spec (ambiguity A1):
 * we use "most severe decision wins" and list the matched reasons in evaluation order.
 * Change only this function if that reading turns out wrong.
 */
export function runRules(rs: CompiledRuleset, facts: (name: string) => Json): RuleResult {
  const matched: CompiledRule[] = [];
  for (const r of rs.rules) {
    if (!r.enabled) continue;
    if (evalCondition(r.when, facts)) {
      matched.push(r);
      if (r.stop) break;
    }
  }
  if (matched.length === 0) return { decision: rs.default.decision, reasons: [rs.default.reason], matched };
  let decision: Decision = matched[0].then.decision;
  for (const r of matched) if (SEVERITY[r.then.decision] > SEVERITY[decision]) decision = r.then.decision;
  const reasons: Reason[] = [];
  for (const r of matched) if (!reasons.includes(r.then.reason)) reasons.push(r.then.reason);
  const nonNone = reasons.filter((x) => x !== "NONE");
  return { decision, reasons: nonNone.length ? nonNone : ["NONE"], matched };
}
