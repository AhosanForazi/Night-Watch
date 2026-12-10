import { describe, expect, it } from "vitest";
import { evalCondition, evalLeaf, runRules, sortRules } from "../../src/engine/rule-evaluator";

describe("operators", () => {
  it("is strict about types and missing values", () => {
    expect(evalLeaf({ fact: "x", op: "eq", value: 1 }, true)).toBe(false);
    expect(evalLeaf({ fact: "x", op: "neq", value: "a" }, null)).toBe(false);
    expect(evalLeaf({ fact: "x", op: "not_in", value: ["a"] }, null)).toBe(false);
    expect(evalLeaf({ fact: "x", op: "not_in", value: [] }, "b")).toBe(true);
    expect(evalLeaf({ fact: "x", op: "in", value: [] }, "b")).toBe(false);
    expect(evalLeaf({ fact: "x", op: "in", value: ["1"] }, 1)).toBe(false);
    expect(evalLeaf({ fact: "x", op: "eq", value: "Cash" }, "cash")).toBe(false);
    expect(evalLeaf({ fact: "x", op: "gte", value: 5 }, true)).toBe(false);
    expect(evalLeaf({ fact: "x", op: "contains_any", value: ["BONUS"] }, "Invest bonus")).toBe(true);
    expect(evalLeaf({ fact: "x", op: "contains_any", value: [""] }, "")).toBe(true);
    expect(evalLeaf({ fact: "x", op: "contains_any", value: [] }, "abc")).toBe(false);
    expect(evalLeaf({ fact: "x", op: "is_missing" }, null)).toBe(true);
    expect(evalCondition({ not: { fact: "x", op: "eq", value: 1 } }, () => null)).toBe(true);
    expect(evalCondition({ all: [] }, () => null)).toBe(true);
    expect(evalCondition({ any: [] }, () => null)).toBe(false);
  });
  it("orders by priority then id, honours stop and disabled", () => {
    const mk = (id: string, priority: number, decision: any, stop: boolean, enabled = true) => ({ id, priority, enabled, stop, when: { all: [] }, then: { decision, reason: "MULE_ACTIVITY" as const, freeze: false } });
    const rules = sortRules([mk("B", 10, "HOLD", false), mk("A", 10, "APPROVE", false), mk("C", 5, "DECLINE", false, false), mk("D", 20, "HOLD", true), mk("E", 30, "DECLINE", false)]);
    const r = runRules({ version: "x", default: { decision: "APPROVE", reason: "NONE" }, rules }, () => null);
    expect(r.matched.map((m) => m.id)).toEqual(["A", "B", "D"]);
    expect(r.decision).toBe("HOLD");
  });
});
