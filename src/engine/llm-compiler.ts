// LLM fallback: compiles ONE rule text into JSON when the deterministic parser
// is not sure. It only translates the desk's English (Problem Statement §2 allows
// "a local model or an AI API" for reading rules). It never sees a transaction
// and never makes a decision. Its output is validated before use.
import Anthropic from "@anthropic-ai/sdk";
import { Condition, Json, OPS, Outcome } from "../types";
import { BUILTINS, FEATURES } from "./feature-engine";
import { ParsedRule } from "./rule-parser";

const MODEL = process.env.NW_LLM_MODEL || "claude-opus-5-5";

export const llmEnabled = () => Boolean(process.env.ANTHROPIC_API_KEY) && process.env.NW_LLM !== "off";

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic());

const KEYWORDS = `
EVENT FIELDS (event.<path>, read from the current event):
event.type (LOGIN, DEVICE_CHANGE, SIM_SWAP, PASSWORD_RESET, BENEFICIARY_ADD, TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY, SALARY_CREDIT, REMITTANCE_IN, ANALYST_VERDICT)
event.amount, event.account_id, event.customer.id, event.customer.segment (STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY, GENERAL),
event.customer.age_band ("18-25","26-35","36-45","46-59","60+"), event.customer.account_age_days, event.customer.last_active_days,
event.customer.avg_monthly_out, event.customer.home_geo, event.geo, event.device_id, event.rail (NPSB, BEFTN, RTGS, INTERNAL),
event.memo, event.counterparty.account_id, event.counterparty.bank, event.counterparty.name, event.counterparty.first_seen,
event.agent_id, event.card_id, event.merchant.id, event.merchant.category, event.merchant.country, event.entry_mode (ONLINE, POS),
event.biller_category, event.source, event.source_country, event.success, event.old_device_id, event.new_device_id, event.method,
event.beneficiary.account_id, event.beneficiary.bank, event.beneficiary.name, event.ref_seq, event.verdict (FRAUD, LEGIT)

BUILT-IN FACTS:
account.balance = what the customer could still spend just before this event
txn.hour = Dhaka clock hour 0-23
txn.geo_is_home = whether geo is exactly the customer's home geo (boolean)
txn.amount_pct_of_monthly_avg = floor(amount*100/max(1,avg_monthly_out))
counterparty.is_new = transfer to a payee this customer has never paid before (boolean)
counterparty.first_seen_days = days since the customer first paid this payee
counterparty.confirmed_fraud = analysts confirmed this payee as a fraudster (boolean)
counterparty.mins_since_beneficiary_add = minutes since this customer last added this payee as a beneficiary

FEATURES ("Out" = transfers, MFS cash-outs, card payments or bill payments; window W means ts in [t-W, t]; "cur" = the current event also counts):
${Object.entries(FEATURES)
  .map(([n, f]) => {
    const parts = [
      f.measure === "distinct" ? `number of different ${f.field}` : f.measure === "latest" ? `${f.field} of the latest earlier` : f.measure === "minsSince" ? "whole minutes since the latest earlier" : f.measure === "max" ? "largest amount among earlier" : f.measure === "sum" ? "sum of amount over earlier" : "number of earlier",
      f.types.join("/"),
      `of the same ${f.key}`,
      f.sig.filter ? `filter=${f.sig.filter === "big" ? "amount>=10000" : f.sig.filter === "small" ? "amount<=100" : f.sig.filter === "newPayee" ? "payee never paid before (first_seen null)" : f.sig.filter === "failed" ? "login failed" : "login succeeded"}` : "",
      f.window ? `in the ${f.window} minutes before` : "",
      f.includeCurrent ? "cur counts" : "cur does not count",
    ].filter(Boolean);
    return `${n}: ${parts.join(", ")}`;
  })
  .join("\n")}
`;

const SYSTEM = `You translate one fraud rule, spoken in English by a bank's risk desk, into an exact JSON rule.
Output ONLY a JSON object, no prose, no code fences:
{"when": <condition>, "then": {"decision": "APPROVE"|"HOLD"|"DECLINE", "reason": "ACCOUNT_TAKEOVER"|"MULE_ACTIVITY"|"SOCIAL_ENGINEERING_SCAM"|"CARD_TESTING"|"DORMANT_REACTIVATION"|"NONE", "freeze": boolean}, "stop": boolean}
condition = {"fact": keyword, "op": op, "value": value} | {"all": [condition,...]} | {"any": [condition,...]} | {"not": condition}
ops: eq, neq, gt, gte, lt, lte, in, not_in, contains_any, is_missing (no value).

Conventions the desk always follows:
- "X or more"/"at least X" = gte; "X or less"/"no more than X" = lte; "more than X" = gt; "less than X" = lt.
- "is not equal to"/"is something other than" = neq. "is one of" = in. "is none of" = not_in. "contains any of these, ignoring case: ..." = contains_any. "is missing or null" = is_missing.
- "it is not the case that ..." = not over the whole group it covers.
- "both ... and ..." / "all of these: ..." / "N things come together: ..." = all. "either ... or ..." / "any one of these: ..." = any.
- Quoted text values are kept exactly (case, spacing). Numbers are integers. Booleans true/false, null is null. "the number 1" is the number 1, "the string \\"7000\\"" is a string.
- Enum words in plain language map to the enum value: "sent by RTGS" -> event.rail eq "RTGS"; "elderly customers" -> event.customer.segment eq "ELDERLY"; "aged 60 or more" -> event.customer.age_band eq "60+".
- "it's a transfer to a payee they have never paid before" compiles to only {"fact":"counterparty.is_new","op":"eq","value":true}.
- "a SIM swap 60 minutes ago or less" -> {"fact":"f.mins_since_sim_swap","op":"lte","value":60}.
- Decision words: approve / hold / decline. Reason: "as an account takeover", "as mule activity", "as a social engineering scam", "as card testing", "as a dormant reactivation", "with no fraud reason" = NONE.
- freeze true only if it says "freeze the account". stop true for "don't check any further rules", false for "keep checking the rest".
- Use ONLY keywords from the table below. If the text mentions something the table does not define (a risk score, a window the table doesn't have, etc.), use the fact name "undefined.<short_name>" for that leaf; never substitute a similar keyword.
- Add nothing that is not said.

KEYWORD TABLE:
${KEYWORDS}`;

function validCondition(c: any, depth = 0): c is Condition {
  if (depth > 10 || !c || typeof c !== "object") return false;
  if (Array.isArray(c.all)) return c.all.every((x: any) => validCondition(x, depth + 1));
  if (Array.isArray(c.any)) return c.any.every((x: any) => validCondition(x, depth + 1));
  if ("not" in c) return validCondition(c.not, depth + 1);
  if (typeof c.fact !== "string" || !(OPS as readonly string[]).includes(c.op)) return false;
  const known = c.fact.startsWith("event.") || c.fact.startsWith("undefined.") || BUILTINS.includes(c.fact) || c.fact in FEATURES;
  if (!known) c.fact = "undefined." + c.fact; // anything else counts as missing
  if (["in", "not_in", "contains_any"].includes(c.op) && !Array.isArray(c.value)) return false;
  if (["gt", "gte", "lt", "lte"].includes(c.op) && typeof c.value !== "number") return false;
  return true;
}

function validOutcome(t: any): t is Outcome {
  return (
    t && ["APPROVE", "HOLD", "DECLINE"].includes(t.decision) &&
    ["ACCOUNT_TAKEOVER", "MULE_ACTIVITY", "SOCIAL_ENGINEERING_SCAM", "CARD_TESTING", "DORMANT_REACTIVATION", "NONE"].includes(t.reason)
  );
}

export async function llmCompileRule(text: string, timeoutMs: number): Promise<ParsedRule> {
  const resp = await getClient().messages.create(
    {
      model: MODEL,
      max_tokens: 4000,
      output_config: { effort: (process.env.NW_LLM_EFFORT as any) || "low" },
      system: SYSTEM,
      messages: [{ role: "user", content: `Rule text:\n${text}` }],
    } as any,
    { timeout: timeoutMs, maxRetries: 0 },
  );
  if (resp.stop_reason === "refusal") throw new Error("LLM refused");
  let out = "";
  for (const b of resp.content) if (b.type === "text") out += b.text;
  const json = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1));
  if (!validCondition(json.when) || !validOutcome(json.then) || typeof json.stop !== "boolean") throw new Error("LLM output invalid");
  json.then.freeze = json.then.decision === "DECLINE" && json.then.freeze === true;
  return { when: json.when as Condition, then: json.then, stop: json.stop };
}

export type { Json };
