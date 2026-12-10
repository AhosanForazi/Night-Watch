import request from "supertest";
import { createApp } from "../src/app";

export const app = createApp();
export const post = (body: unknown) => request(app).post("/decide").set("content-type", "application/json").send(typeof body === "string" ? body : JSON.stringify(body));
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Graded fields only (explanation is not graded). */
export function graded(body: any) {
  if (!body || body.error) return body;
  const out: any = { decision: body.decision, reason_codes: body.reason_codes, matched_rules: body.matched_rules, actions: body.actions };
  if (body.balance_after !== undefined && body.balance_after !== null) out.balance_after = body.balance_after;
  if (body.facts && Object.keys(body.facts).length) out.facts = body.facts;
  return out;
}
