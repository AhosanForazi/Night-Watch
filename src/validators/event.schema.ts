// Request validation (Problem Statement §7 and §8.4).
// Zod checks the shape; we then map the first Zod issue to the official error code:
//   value at the issue's path is absent or null  -> MISSING_FIELD
//   otherwise                                    -> INVALID_FIELD
import { z } from "zod";
import { isValidDate, isValidTs } from "../engine/time";

const str = z.string();
const int = z.number().int();
const posInt = z.number().int().positive();
const ts = z.string().refine(isValidTs);

const SEGMENTS = ["STUDENT", "SALARIED", "BUSINESS", "ELDERLY", "EXPAT_FAMILY", "GENERAL"] as const;
const AGE_BANDS = ["18-25", "26-35", "36-45", "46-59", "60+"] as const;
const DECISIONS = ["APPROVE", "HOLD", "DECLINE"] as const;
const REASONS = [
  "ACCOUNT_TAKEOVER", "MULE_ACTIVITY", "SOCIAL_ENGINEERING_SCAM",
  "CARD_TESTING", "DORMANT_REACTIVATION", "NONE",
] as const;

export const EVENT_TYPES = [
  "SESSION_START", "SESSION_END", "LOGIN", "SIM_SWAP", "DEVICE_CHANGE", "PASSWORD_RESET",
  "BENEFICIARY_ADD", "TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY", "SALARY_CREDIT",
  "REMITTANCE_IN", "ANALYST_VERDICT", "RULES_UPDATE",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

const customer = z.object({
  id: str,
  segment: z.enum(SEGMENTS),
  age_band: z.enum(AGE_BANDS),
  account_age_days: int,
  last_active_days: int,
  avg_monthly_out: int,
  home_geo: str,
});

export const rulesetSchema = z.object({
  version: str,
  default: z.object({ decision: z.enum(DECISIONS), reason: z.enum(REASONS) }),
  rules: z.array(z.object({ id: str, priority: int, enabled: z.boolean(), text: str })),
});

const envelope = z.object({
  session_id: str,
  seq: posInt,
  type: str,
  ts,
  received_at: ts,
});

const money = { customer, account_id: str, amount: posInt };

const bodies: Record<EventType, z.ZodTypeAny> = {
  SESSION_START: z.object({
    config: z.object({
      night_start: ts,
      night_end: ts,
      hold_capacity_per_hour: z.number().int().nonnegative(),
      gap_timeout_ms: z.number().int().nonnegative(),
      accounts: z.array(z.object({ account_id: str, customer_id: str, balance: int })),
      rules: rulesetSchema,
    }),
  }),
  SESSION_END: z.object({}),
  RULES_UPDATE: z.object({ rules: rulesetSchema }),
  LOGIN: z.object({ customer, device_id: str, geo: str, success: z.boolean() }),
  SIM_SWAP: z.object({ customer }),
  DEVICE_CHANGE: z.object({ customer, old_device_id: str, new_device_id: str }),
  PASSWORD_RESET: z.object({ customer, device_id: str, method: str }),
  BENEFICIARY_ADD: z.object({ customer, beneficiary: z.object({ account_id: str, bank: str, name: str }) }),
  ANALYST_VERDICT: z.object({ ref_seq: posInt, verdict: z.enum(["FRAUD", "LEGIT"]) }),
  TRANSFER: z.object({
    ...money,
    rail: z.enum(["NPSB", "BEFTN", "RTGS", "INTERNAL"]),
    device_id: str,
    geo: str,
    counterparty: z.object({
      account_id: str,
      bank: str,
      name: str,
      // key required, value may be null (§7.6)
      first_seen: z.string().refine(isValidDate).nullable(),
    }),
    memo: str.nullish(),
  }),
  MFS_CASHOUT: z.object({ ...money, agent_id: str, geo: str, memo: str.nullish() }),
  CARD_TXN: z.object({
    ...money,
    card_id: str,
    merchant: z.object({ id: str, category: str, country: str }),
    entry_mode: z.enum(["ONLINE", "POS"]),
  }),
  BILL_PAY: z.object({ ...money, biller_category: str }),
  SALARY_CREDIT: z.object({ ...money, source: str }),
  REMITTANCE_IN: z.object({ ...money, source_country: str }),
};

export type ValidationResult =
  | { ok: true; type: EventType }
  | { ok: false; error: "MALFORMED_JSON" | "MISSING_FIELD" | "INVALID_FIELD" | "UNKNOWN_TYPE" };

function valueAt(obj: unknown, path: PropertyKey[]): unknown {
  let cur: any = obj;
  for (const k of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = cur[k as any];
  }
  return cur;
}

function check(schema: z.ZodTypeAny, raw: unknown): ValidationResult | null {
  const r = schema.safeParse(raw);
  if (r.success) return null;
  const issue = r.error.issues[0];
  const v = valueAt(raw, issue.path);
  return { ok: false, error: v === undefined || v === null ? "MISSING_FIELD" : "INVALID_FIELD" };
}

/** Structural validation only. Session/account checks happen in the service layer. */
export function validateEvent(raw: unknown): ValidationResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "MALFORMED_JSON" };
  const env = check(envelope, raw);
  if (env) return env;
  const type = (raw as any).type as string;
  if (!(EVENT_TYPES as readonly string[]).includes(type)) return { ok: false, error: "UNKNOWN_TYPE" };
  const body = check(bodies[type as EventType], raw);
  if (body) return body;
  return { ok: true, type: type as EventType };
}
