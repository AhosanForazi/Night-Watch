import { describe, expect, it } from "vitest";
import { post, sleep } from "../helpers";
import { cust, ev, ruleset, sid, start, transfer } from "../builders";

const HOLD_BIG = ruleset([{ id: "H", text: "If the amount is 10000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest." }]);
const DECL_FREEZE = ruleset([{ id: "D", text: "If the amount is 50000 Taka or more, decline it as an account takeover, freeze the account, and don't check any further rules." }]);

describe("validation", () => {
  it("returns the official error codes", async () => {
    const s = sid();
    expect((await post("{bad")).body).toEqual({ error: "MALFORMED_JSON" });
    expect((await post("[1]")).body).toEqual({ error: "MALFORMED_JSON" });
    expect((await post(ev(s, 2, "SESSION_END", 1))).body).toEqual({ error: "UNKNOWN_SESSION" });
    await post(start(s, HOLD_BIG));
    expect((await post(ev(s, 2, "NOPE", 1))).body).toEqual({ error: "UNKNOWN_TYPE" });
    const tr = transfer(s, 2, 1, 100) as any;
    expect((await post({ ...tr, amount: -5 })).body).toEqual({ error: "INVALID_FIELD" });
    expect((await post({ ...tr, amount: 1.5 })).body).toEqual({ error: "INVALID_FIELD" });
    expect((await post({ ...tr, amount: null })).body).toEqual({ error: "MISSING_FIELD" });
    expect((await post({ ...tr, rail: "SWIFT" })).body).toEqual({ error: "INVALID_FIELD" });
    expect((await post({ ...tr, ts: "2026-12-10T22:31:00Z" })).body).toEqual({ error: "INVALID_FIELD" });
    const { customer, ...noCust } = tr;
    expect((await post(noCust)).body).toEqual({ error: "MISSING_FIELD" });
    expect((await post({ ...tr, account_id: "A-404" })).body).toEqual({ error: "UNKNOWN_ACCOUNT" });
    expect((await post({ ...tr, rail: "INTERNAL", counterparty: { ...tr.counterparty, account_id: "A-404" } })).body).toEqual({ error: "UNKNOWN_ACCOUNT" });
    // a 400 does not take the seq's turn: a valid seq 2 is still accepted
    const ok = await post(tr);
    expect(ok.status).toBe(200);
    expect(ok.body.decision).toBe("APPROVE");
  });
});

describe("idempotency and ordering", () => {
  it("replays duplicates exactly and rejects payload mismatches", async () => {
    const s = sid();
    await post(start(s, HOLD_BIG));
    const a = await post(transfer(s, 2, 1, 20000));
    expect(a.body.decision).toBe("HOLD");
    await post(ev(s, 3, "RULES_UPDATE", 2, { rules: ruleset([]) }));
    const dup = await post({ ...transfer(s, 2, 1, 20000), received_at: "2026-12-10T23:59:00+06:00" });
    expect(dup.body).toEqual(a.body); // same answer even though rules changed
    expect((await post(transfer(s, 2, 1, 999))).body).toEqual({ error: "PAYLOAD_MISMATCH" });
  });

  it("buffers out-of-order events and gives up a lost seq after the gap timeout", async () => {
    const s = sid();
    await post(start(s, ruleset([])));
    const t0 = Date.now();
    const [r3, r4] = await Promise.all([post(transfer(s, 3, 3, 100)), post(transfer(s, 4, 4, 100))]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250); // waited for seq 2
    expect(r3.body.balance_after).toBe(99900);
    expect(r4.body.balance_after).toBe(99800);
    expect((await post(transfer(s, 2, 2, 100))).body).toEqual({ error: "STALE_SEQ" });
  });

  it("processes a wave in seq order regardless of arrival", async () => {
    const s = sid();
    await post(start(s, ruleset([])));
    const p5 = post(transfer(s, 5, 5, 1));
    await sleep(20);
    const p3 = post(transfer(s, 3, 3, 1));
    await sleep(20);
    const p4 = post(transfer(s, 4, 4, 1));
    const p2 = post(transfer(s, 2, 2, 1));
    const out = await Promise.all([p2, p3, p4, p5]);
    expect(out.map((r) => r.body.balance_after)).toEqual([99999, 99998, 99997, 99996]);
  });
});

describe("concurrency and isolation", () => {
  it("never overspends in a rush and keeps sessions apart", async () => {
    const a = sid(), b = sid();
    await Promise.all([post(start(a, ruleset([]), [{ account_id: "A-1", customer_id: "C-1", balance: 10000 }])), post(start(b, ruleset([]), [{ account_id: "A-1", customer_id: "C-1", balance: 10000 }]))]);
    const seqs = Array.from({ length: 30 }, (_, i) => i + 2).sort(() => Math.random() - 0.5);
    const res = await Promise.all([...seqs.map((q) => post(transfer(a, q, q, 1000))), post(transfer(b, 2, 2, 500))]);
    const aRes = res.slice(0, 30);
    expect(aRes.filter((r) => r.body.decision === "APPROVE").length).toBe(10);
    expect(aRes.filter((r) => r.body.reason_codes[0] === "INSUFFICIENT_FUNDS").length).toBe(20);
    expect(res[30].body.balance_after).toBe(9500);
  });
});

describe("ledger and consequences", () => {
  it("holds, releases on FRAUD, captures on LEGIT, marks the payee", async () => {
    const s = sid();
    const rules = ruleset([
      { id: "CF", text: "If the payee has been confirmed as a fraudster by the analysts, decline it as mule activity and don't check any further rules." },
      { id: "H", text: "If the amount is 10000 Taka or more, hold it for the analysts as mule activity, and keep checking the rest." },
    ]);
    await post(start(s, rules));
    expect((await post(transfer(s, 2, 1, 20000))).body.balance_after).toBe(80000);
    expect((await post(transfer(s, 3, 2, 30000))).body.balance_after).toBe(50000);
    await post(ev(s, 4, "ANALYST_VERDICT", 3, { ref_seq: 2, verdict: "FRAUD" }));
    await post(ev(s, 5, "ANALYST_VERDICT", 4, { ref_seq: 3, verdict: "LEGIT" }));
    await post(ev(s, 6, "ANALYST_VERDICT", 5, { ref_seq: 2, verdict: "FRAUD" })); // repeat: nothing more
    const r = await post(transfer(s, 7, 6, 100));
    expect(r.body.decision).toBe("DECLINE");
    expect(r.body.matched_rules).toEqual(["CF"]);
    expect(r.body.facts["counterparty.confirmed_fraud"]).toBe(true);
    expect(r.body.balance_after).toBe(70000); // 100000 - 30000 captured, 20000 released
  });

  it("freezes on a freeze rule; frozen accounts decline but still receive money", async () => {
    const s = sid();
    await post(start(s, DECL_FREEZE));
    const d = await post(transfer(s, 2, 1, 60000));
    expect(d.body.actions).toEqual([{ type: "FREEZE", account_id: "A-1" }]);
    const f = await post(transfer(s, 3, 2, 10));
    expect(f.body.reason_codes).toEqual(["ACCOUNT_FROZEN"]);
    const c = await post(ev(s, 4, "SALARY_CREDIT", 3, { customer: cust(), account_id: "A-1", amount: 500, source: "ACME" }));
    expect(c.body).toMatchObject({ decision: "APPROVE", reason_codes: ["NONE"], balance_after: 100500 });
  });

  it("converts HOLD to APPROVE when the hour's capacity is used", async () => {
    const s = sid();
    await post(start(s, HOLD_BIG, undefined, { hold_capacity_per_hour: 1 }));
    expect((await post(transfer(s, 2, 1, 20000))).body.decision).toBe("HOLD");
    const r = await post(transfer(s, 3, 2, 20000));
    expect(r.body).toMatchObject({ decision: "APPROVE", reason_codes: ["HOLD_CAPACITY_EXCEEDED"], matched_rules: ["H"], balance_after: 60000 });
  });

  it("INTERNAL transfers credit the receiver now (approve) or on LEGIT (hold)", async () => {
    const s = sid();
    const accounts = [{ account_id: "A-1", customer_id: "C-1", balance: 100000 }, { account_id: "A-2", customer_id: "C-2", balance: 0 }];
    await post(start(s, HOLD_BIG, accounts));
    const internal = (seq: number, min: number, amt: number) => transfer(s, seq, min, amt, { rail: "INTERNAL", counterparty: { account_id: "A-2", bank: "Byte City Bank", name: "Two", first_seen: "2026-01-01" } });
    await post(internal(2, 1, 500)); // approve
    await post(internal(3, 2, 20000)); // hold
    await post(ev(s, 4, "ANALYST_VERDICT", 3, { ref_seq: 3, verdict: "LEGIT" }));
    const r = await post(ev(s, 5, "SALARY_CREDIT", 4, { customer: cust("C-2"), account_id: "A-2", amount: 1, source: "X" }));
    expect(r.body.balance_after).toBe(20501);
  });
});
