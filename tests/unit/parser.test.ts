import { describe, expect, it } from "vitest";
import { parseRuleText } from "../../src/engine/rule-parser";

const R2_ATO02 = "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.";
const R1_ATO02 = "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.";
const ATO02 = {
  when: { all: [
    { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
    { fact: "counterparty.is_new", op: "eq", value: true },
    { any: [{ fact: "event.amount", op: "gte", value: 50000 }, { fact: "f.out_count_10m", op: "gte", value: 1 }] },
  ] },
  then: { decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: true },
  stop: true,
};

describe("rule parser (Rule Language §1.7 example)", () => {
  it("compiles both wordings of R-ATO-02 to the same rule", () => {
    expect(parseRuleText(R1_ATO02)).toEqual(ATO02);
    expect(parseRuleText(R2_ATO02)).toEqual(ATO02);
  });
  it("compiles R-ATO-03", () => {
    expect(parseRuleText("If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.")).toEqual({
      when: { all: [{ fact: "f.failed_logins_45m", op: "gte", value: 2 }, { fact: "f.mins_since_sim_swap", op: "lte", value: 60 }] },
      then: { decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false },
      stop: false,
    });
  });
  it("handles lists, not, contains_any and enums", () => {
    expect(parseRuleText('If the memo contains any of these, ignoring case: "invest", "bonus", and the customer is elderly, decline it as a social engineering scam and don\'t check any further rules.').when).toEqual({
      all: [{ fact: "event.memo", op: "contains_any", value: ["invest", "bonus"] }, { fact: "event.customer.segment", op: "eq", value: "ELDERLY" }],
    });
    expect(parseRuleText('If it is not the case that the merchant\'s country is one of "BD", hold it as card testing, and keep checking the rest.').when).toEqual({ not: { fact: "event.merchant.country", op: "in", value: ["BD"] } });
  });
  it("maps an undefined window to a missing fact", () => {
    expect(parseRuleText("If the customer has failed to log in 2 or more times in the 15 minutes before this event, decline it as an account takeover and keep checking the rest.").when).toEqual({ fact: "undefined.feature", op: "gte", value: 2 });
  });
});
