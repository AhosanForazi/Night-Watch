// OpenAPI 3 description of the two endpoints, used by Swagger UI at /docs.
import night0 from "../../tests/fixtures/night0.json";

const ts = { type: "string", example: "2026-12-10T23:20:00+06:00", pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\+06:00$" };
const customer = {
  type: "object",
  required: ["id", "segment", "age_band", "account_age_days", "last_active_days", "avg_monthly_out", "home_geo"],
  properties: {
    id: { type: "string" },
    segment: { type: "string", enum: ["STUDENT", "SALARIED", "BUSINESS", "ELDERLY", "EXPAT_FAMILY", "GENERAL"] },
    age_band: { type: "string", enum: ["18-25", "26-35", "36-45", "46-59", "60+"] },
    account_age_days: { type: "integer" },
    last_active_days: { type: "integer" },
    avg_monthly_out: { type: "integer" },
    home_geo: { type: "string" },
  },
};
const ruleset = {
  type: "object",
  required: ["version", "default", "rules"],
  properties: {
    version: { type: "string" },
    default: { type: "object", properties: { decision: { type: "string", enum: ["APPROVE", "HOLD", "DECLINE"] }, reason: { type: "string" } } },
    rules: { type: "array", items: { type: "object", properties: { id: { type: "string" }, priority: { type: "integer" }, enabled: { type: "boolean" }, text: { type: "string" } } } },
  },
};
const amount = { type: "integer", minimum: 1 };

const Event = {
  type: "object",
  description:
    "Envelope + the fields of the event type (Problem Statement §7). Fields by type:\n" +
    "- SESSION_START: config\n- RULES_UPDATE: rules\n- SESSION_END: none\n" +
    "- LOGIN: customer, device_id, geo, success\n- SIM_SWAP: customer\n- DEVICE_CHANGE: customer, old_device_id, new_device_id\n" +
    "- PASSWORD_RESET: customer, device_id, method\n- BENEFICIARY_ADD: customer, beneficiary\n- ANALYST_VERDICT: ref_seq, verdict\n" +
    "- TRANSFER: customer, account_id, amount, rail, device_id, geo, counterparty, memo?\n- MFS_CASHOUT: customer, account_id, amount, agent_id, geo, memo?\n" +
    "- CARD_TXN: customer, account_id, amount, card_id, merchant, entry_mode\n- BILL_PAY: customer, account_id, amount, biller_category\n" +
    "- SALARY_CREDIT: customer, account_id, amount, source\n- REMITTANCE_IN: customer, account_id, amount, source_country",
  required: ["session_id", "seq", "type", "ts", "received_at"],
  properties: {
    session_id: { type: "string" },
    seq: { type: "integer", minimum: 1 },
    type: {
      type: "string",
      enum: ["SESSION_START", "SESSION_END", "LOGIN", "SIM_SWAP", "DEVICE_CHANGE", "PASSWORD_RESET", "BENEFICIARY_ADD", "TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY", "SALARY_CREDIT", "REMITTANCE_IN", "ANALYST_VERDICT", "RULES_UPDATE"],
    },
    ts,
    received_at: ts,
    customer,
    account_id: { type: "string" },
    amount,
    rail: { type: "string", enum: ["NPSB", "BEFTN", "RTGS", "INTERNAL"] },
    device_id: { type: "string" },
    geo: { type: "string" },
    memo: { type: "string", nullable: true },
    counterparty: {
      type: "object",
      properties: { account_id: { type: "string" }, bank: { type: "string" }, name: { type: "string" }, first_seen: { type: "string", format: "date", nullable: true } },
    },
    merchant: { type: "object", properties: { id: { type: "string" }, category: { type: "string" }, country: { type: "string" } } },
    beneficiary: { type: "object", properties: { account_id: { type: "string" }, bank: { type: "string" }, name: { type: "string" } } },
    agent_id: { type: "string" },
    card_id: { type: "string" },
    entry_mode: { type: "string", enum: ["ONLINE", "POS"] },
    biller_category: { type: "string" },
    source: { type: "string" },
    source_country: { type: "string" },
    success: { type: "boolean" },
    old_device_id: { type: "string" },
    new_device_id: { type: "string" },
    method: { type: "string" },
    ref_seq: { type: "integer" },
    verdict: { type: "string", enum: ["FRAUD", "LEGIT"] },
    config: {
      type: "object",
      properties: {
        night_start: ts,
        night_end: ts,
        hold_capacity_per_hour: { type: "integer" },
        gap_timeout_ms: { type: "integer" },
        accounts: { type: "array", items: { type: "object", properties: { account_id: { type: "string" }, customer_id: { type: "string" }, balance: { type: "integer" } } } },
        rules: ruleset,
      },
    },
    rules: ruleset,
  },
};

const Decision = {
  type: "object",
  required: ["decision", "reason_codes", "matched_rules", "actions"],
  properties: {
    decision: { type: "string", enum: ["APPROVE", "HOLD", "DECLINE", "ACK"] },
    reason_codes: { type: "array", items: { type: "string" } },
    matched_rules: { type: "array", items: { type: "string" } },
    actions: { type: "array", items: { type: "object", properties: { type: { type: "string", enum: ["FREEZE"] }, account_id: { type: "string" } } } },
    balance_after: { type: "integer", description: "Money events only" },
    facts: { type: "object", additionalProperties: true, description: "Every built-in fact and feature read by an enabled rule" },
    explanation: { type: "string", description: "Money events only, not graded" },
  },
};
const ErrorBody = (codes: string[]) => ({ type: "object", properties: { error: { type: "string", enum: codes } } });

const examples: Record<string, any> = {};
const sid = "DEMO-" + "1";
for (const d of (night0 as any).deliveries) {
  examples[`seq${d.event.seq}_${d.event.type}`] = { summary: `Night 0 seq ${d.event.seq}: ${d.event.type}`, value: { ...d.event, session_id: sid } };
}
examples["seq8_ANALYST_VERDICT_extra"] = {
  summary: "Extra: FRAUD verdict on the held seq 6 (send after seq 6, before SESSION_END)",
  value: { session_id: sid, seq: 7, type: "ANALYST_VERDICT", ts: "2026-12-10T23:25:00+06:00", received_at: "2026-12-10T23:25:00+06:00", ref_seq: 6, verdict: "FRAUD" },
};

export const openapi: any = {
  openapi: "3.0.3",
  info: {
    title: "Night Watch",
    version: "1.0.0",
    description:
      "Deterministic real-time fraud decision engine (BYTE CITY AI Hackathon, RUET CSE Fest 2K27). " +
      "Send the Night 0 examples in seq order with the same session_id to replay the practice night.",
  },
  paths: {
    "/health": {
      get: { summary: "Readiness", responses: { 200: { description: "OK", content: { "application/json": { example: { status: "ok" } } } } } },
    },
    "/decide": {
      post: {
        summary: "Process one event and return its decision",
        requestBody: { required: true, content: { "application/json": { schema: Event, examples } } },
        responses: {
          200: {
            description: "Decision or ACK",
            content: {
              "application/json": {
                schema: Decision,
                examples: {
                  ack: { value: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] } },
                  hold: { value: (night0 as any).deliveries[5].body },
                },
              },
            },
          },
          400: { description: "Invalid event (no state change, seq not consumed)", content: { "application/json": { schema: ErrorBody(["MALFORMED_JSON", "MISSING_FIELD", "INVALID_FIELD", "UNKNOWN_TYPE", "UNKNOWN_SESSION", "UNKNOWN_ACCOUNT"]) } } },
          409: { description: "Sequence conflict", content: { "application/json": { schema: ErrorBody(["PAYLOAD_MISMATCH", "STALE_SEQ"]) } } },
          422: { description: "Ruleset could not be compiled (SESSION_START / RULES_UPDATE only)", content: { "application/json": { schema: ErrorBody(["COMPILATION_FAILED"]) } } },
        },
      },
    },
  },
};
