import { describe, expect, it } from "vitest";
import { computeBuiltin, computeFeature } from "../../src/engine/feature-engine";
import { tsToSec } from "../../src/engine/time";
import { NWEvent } from "../../src/types";
import { cust, t } from "../builders";

let seq = 1;
const E = (type: string, min: number, raw: any = {}): NWEvent => ({ seq: seq++, type, ts: t(min), tsSec: tsToSec(t(min)), raw: { type, ts: t(min), customer: cust(), account_id: "A-1", ...raw } });

describe("features", () => {
  it("window includes both ends, excludes the current event unless stated", () => {
    const h = [E("TRANSFER", 0, { amount: 5 }), E("CARD_TXN", 10, { amount: 7, card_id: "K" }), E("BILL_PAY", 15, { amount: 9 })];
    const cur = E("TRANSFER", 20, { amount: 100 });
    expect(computeFeature("f.out_count_10m", cur, h)).toBe(2); // t-10 exactly counts
    expect(computeFeature("f.out_count_20m", cur, h)).toBe(3);
    expect(computeFeature("f.out_sum_30m_inc", cur, h)).toBe(121);
    expect(computeFeature("f.out_sum_30m", cur, h)).toBe(21);
    expect(computeFeature("f.mins_since_out", cur, h)).toBe(5);
    expect(computeFeature("f.tr_max_60m", cur, h)).toBe(5);
    expect(computeFeature("f.card_30m", cur, h)).toBe(null); // current has no card_id
  });
  it("failed logins, minutes since, latest values", () => {
    const h = [E("LOGIN", 0, { success: false, device_id: "D" }), E("LOGIN", 30, { success: false, device_id: "D" }), E("SIM_SWAP", 31), E("PASSWORD_RESET", 32, { method: "CALL_CENTER" })];
    const cur = E("TRANSFER", 45, { amount: 1, counterparty: { account_id: "X", first_seen: null } });
    expect(computeFeature("f.failed_logins_45m", cur, h)).toBe(2);
    expect(computeFeature("f.failed_logins_30m", cur, h)).toBe(1);
    expect(computeFeature("f.mins_since_sim_swap", cur, h)).toBe(14);
    expect(computeFeature("f.last_reset_method", cur, h)).toBe("CALL_CENTER");
    expect(computeFeature("f.mins_since_login", cur, h)).toBe(null);
  });
  it("distinct values and payee-keyed features", () => {
    const tr = (min: number, acc: string) => E("TRANSFER", min, { account_id: acc, amount: 10, counterparty: { account_id: "X-M", first_seen: null } });
    const h = [tr(0, "A-1"), tr(5, "A-2"), tr(6, "A-2")];
    const cur = tr(10, "A-3");
    expect(computeFeature("f.payers_60m", cur, h)).toBe(2);
    expect(computeFeature("f.senders_to_cp_60m", cur, h)).toBe(3);
    expect(computeFeature("f.out_new_sum_90m", { ...cur, raw: { ...cur.raw, account_id: "A-2" } }, h)).toBe(20);
  });
  it("built-ins", () => {
    const cur = E("TRANSFER", 50, { amount: 45000, geo: "Dhaka", counterparty: { account_id: "X", first_seen: "2026-12-01" } });
    const ctx = { event: cur, history: [], availableBefore: 80000, confirmedFraud: new Set<string>() };
    expect(computeBuiltin("txn.hour", ctx)).toBe(23);
    expect(computeBuiltin("txn.geo_is_home", ctx)).toBe(false);
    expect(computeBuiltin("txn.amount_pct_of_monthly_avg", ctx)).toBe(150);
    expect(computeBuiltin("counterparty.is_new", ctx)).toBe(false);
    expect(computeBuiltin("counterparty.first_seen_days", ctx)).toBe(9);
    const card = E("CARD_TXN", 50, { amount: 1, card_id: "K" });
    expect(computeBuiltin("txn.geo_is_home", { ...ctx, event: card })).toBe(null);
    expect(computeBuiltin("counterparty.is_new", { ...ctx, event: card })).toBe(null);
  });
});
