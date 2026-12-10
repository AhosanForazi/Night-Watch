// Shared types for Night Watch.

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export type Decision = "APPROVE" | "HOLD" | "DECLINE";
export type Reason =
  | "ACCOUNT_TAKEOVER"
  | "MULE_ACTIVITY"
  | "SOCIAL_ENGINEERING_SCAM"
  | "CARD_TESTING"
  | "DORMANT_REACTIVATION"
  | "NONE";

export const OPS = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "contains_any", "is_missing"] as const;
export type Op = (typeof OPS)[number];

export type Leaf = { fact: string; op: Op; value?: Json };
export type Condition = Leaf | { all: Condition[] } | { any: Condition[] } | { not: Condition };

export interface Outcome {
  decision: Decision;
  reason: Reason;
  freeze: boolean;
}

/** A rule after its English text was compiled (Rule Language §1.1). */
export interface CompiledRule {
  id: string;
  priority: number;
  enabled: boolean;
  when: Condition;
  then: Outcome;
  stop: boolean;
}

export interface CompiledRuleset {
  version: string;
  default: { decision: Decision; reason: Reason };
  rules: CompiledRule[]; // already sorted by (priority, id)
}

/** Ruleset exactly as it arrives in JSON. */
export interface RawRuleset {
  version: string;
  default: { decision: Decision; reason: Reason };
  rules: { id: string; priority: number; enabled: boolean; text: string }[];
}

/** A validated event. `raw` is the original JSON object (unknown fields kept, never used). */
export interface NWEvent {
  seq: number;
  type: string;
  ts: string;
  tsSec: number; // ts as epoch seconds
  raw: Record<string, any>;
}

export interface DecideBody {
  decision: Decision | "ACK";
  reason_codes: string[];
  matched_rules: string[];
  actions: { type: "FREEZE"; account_id: string }[];
  balance_after?: number;
  facts?: Record<string, Json>;
  explanation?: string;
}

export interface HttpResult {
  status: number;
  body: DecideBody | { error: string };
}

export const MONEY_IN = new Set(["SALARY_CREDIT", "REMITTANCE_IN"]);
export const MONEY_OUT = new Set(["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"]);
export const ACK_BODY = (): DecideBody => ({ decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] });
