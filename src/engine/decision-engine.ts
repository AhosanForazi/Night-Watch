// The decision pipeline for money events (Problem Statement §10.2).
import { credit, debit, reserve } from "../services/banking.service";
import { SessionState } from "../state/session-store";
import { DecideBody, Json, MONEY_IN, NWEvent } from "../types";
import { computeFact, FactContext, isTableFact } from "./feature-engine";
import { factsOf, runRules } from "./rule-evaluator";
import { dhakaHourKey } from "./time";


const fmt = (v: Json) => (typeof v === "string" ? JSON.stringify(v) : String(v));

export function decideMoneyEvent(s: SessionState, ev: NWEvent): DecideBody {
  const r = ev.raw;
  const acc = s.accounts.get(r.account_id)!;

  // 1. Money coming in
  if (MONEY_IN.has(ev.type)) {
    credit(s, r.account_id, r.amount);
    return {
      decision: "APPROVE", reason_codes: ["NONE"], matched_rules: [], actions: [],
      balance_after: acc.available, facts: {},
      explanation: `APPROVE: ${ev.type} of ${r.amount} credited to ${r.account_id}; incoming money is not checked by rules.`,
    };
  }
  // 2. Frozen account
  if (acc.frozen)
    return {
      decision: "DECLINE", reason_codes: ["ACCOUNT_FROZEN"], matched_rules: [], actions: [],
      balance_after: acc.available, facts: {},
      explanation: `DECLINE: account ${r.account_id} is frozen.`,
    };
  // 3. Funds
  if (acc.available < r.amount)
    return {
      decision: "DECLINE", reason_codes: ["INSUFFICIENT_FUNDS"], matched_rules: [], actions: [],
      balance_after: acc.available, facts: {},
      explanation: `DECLINE: available balance ${acc.available} is lower than the amount ${r.amount}.`,
    };

  // 4. Rule engine
  const ctx: FactContext = { event: ev, history: s.history, availableBefore: acc.available, confirmedFraud: s.confirmedFraud };
  const cache = new Map<string, Json>();
  const fact = (name: string): Json => {
    if (!cache.has(name)) cache.set(name, computeFact(name, ctx));
    return cache.get(name)!;
  };
  const facts: Record<string, Json> = {};
  const rs = s.ruleset;
  if (rs) for (const rule of rs.rules) if (rule.enabled) for (const n of factsOf(rule.when)) if (isTableFact(n) && !(n in facts)) facts[n] = fact(n);
  const result = rs ? runRules(rs, fact) : { decision: s.defaultOutcome.decision, reasons: [s.defaultOutcome.reason], matched: [] };
  let decision = result.decision;
  let reasons: string[] = result.reasons;
  const matchedIds = result.matched.map((m) => m.id);

  // 5. Hold capacity
  if (decision === "HOLD") {
    const hourKey = dhakaHourKey(ev.ts);
    const used = s.holdsPerHour.get(hourKey) ?? 0;
    if (used >= s.holdCapacityPerHour) {
      decision = "APPROVE";
      reasons = ["HOLD_CAPACITY_EXCEEDED"];
    } else s.holdsPerHour.set(hourKey, used + 1);
  }
  // 6. Freeze
  const actions: DecideBody["actions"] = [];
  if (decision === "DECLINE" && result.matched.some((m) => m.then.decision === "DECLINE" && m.then.freeze)) {
    acc.frozen = true;
    actions.push({ type: "FREEZE", account_id: r.account_id });
  }
  // 7. Apply
  if (decision === "APPROVE") {
    debit(s, r.account_id, r.amount);
    if (ev.type === "TRANSFER" && r.rail === "INTERNAL") credit(s, r.counterparty.account_id, r.amount);
  } else if (decision === "HOLD") reserve(s, ev);

  const factText = Object.entries(facts).map(([k, v]) => `${k}=${fmt(v)}`).join(", ");
  const by = matchedIds.length ? `by ${matchedIds.join(", ")}` : "by default (no rule matched)";
  return {
    decision, reason_codes: reasons, matched_rules: matchedIds, actions,
    balance_after: acc.available, facts,
    explanation: `${decision} ${by} (${reasons.join(", ")})${factText ? `; facts: ${factText}` : ""}.`,
  };
}
