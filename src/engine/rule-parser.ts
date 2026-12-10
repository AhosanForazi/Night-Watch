// Deterministic English -> rule parser (Rule Language §1.7 conventions).
// It is deliberately strict: whenever it is not sure, it throws ParseError and
// the compiler falls back to the LLM (if configured). It never guesses silently.
import { Condition, Decision, Json, Leaf, Outcome, Reason } from "../types";
import { FEATURES } from "./feature-engine";

export class ParseError extends Error {}
const fail = (msg: string): never => {
  throw new ParseError(msg);
};

export interface ParsedRule {
  when: Condition;
  then: Outcome;
  stop: boolean;
}

// ---------------------------------------------------------------- protection
// Quotes, parentheses and some phrases are replaced by tokens (§X0§) so that
// splitting on commas / "and" / "or" never cuts inside them.
interface Ctx {
  quotes: string[];
  parens: string[];
  lists: Json[][];
}

const EV = String.raw`(?:an? )?(?:transfers?|MFS cash-outs?|MFS cashouts?|cash-outs?|card payments?|card transactions?|bill payments?|logins?|log-ins?|password resets?|device changes?|SIM swaps?)`;
const EV_LIST = new RegExp(`${EV}(?:(?:,\\s*|\\s+)(?:(?:or|and)\\s+)?${EV})+`, "gi");

function protect(text: string, ctx: Ctx): string {
  let s = text
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/"([^"]*)"/g, (_m, q) => {
    ctx.quotes.push(q);
    return `§Q${ctx.quotes.length - 1}§`;
  });
  s = s.replace(/\(([^()]*)\)/g, (_m, p) => {
    ctx.parens.push(p);
    return `§P${ctx.parens.length - 1}§`;
  });
  s = s.replace(/\bcontains? any of these,? ignoring case:?/gi, "§CANY§");
  s = s.replace(/\b(?:is |are )?missing or null\b/gi, " §MISSING§");
  s = s.replace(/\bor more\b/gi, "§GTE§").replace(/\bor less\b/gi, "§LTE§").replace(/\bor fewer\b/gi, "§LTE§");
  s = s.replace(/,?\s*\b(?:including|counting) (?:this one|the current one|this event|this transfer|this payment)\b(?: too| as well)?/gi, " §INC§");
  s = s.replace(/,?\s*\bwith this one (?:included|counted)\b/gi, " §INC§");
  s = s.replace(/,\s+(?=(?:is|are|was|were|equals|comes to|reaches)\b)/gi, " ");
  s = s.replace(EV_LIST, (m) => m.replace(/,/g, "‚").replace(/\bor\b/g, "OR_").replace(/\band\b/g, "AND_"));
  // Value lists after "one of" / "none of" / contains-any: tokens separated by commas, "and", "or".
  const item = String.raw`(?:§Q\d+§|-?\d+|true|false|null|[A-Z][A-Z0-9_+\-]*)`;
  const listRe = new RegExp(`((?:\\bone of|\\bnone of|§CANY§)(?: these| the following)?:?\\s*)(${item}(?:(?:\\s*,\\s*|\\s+)(?:(?:and|or)\\s+)?${item})*)`, "g");
  s = s.replace(listRe, (_m, head, body) => {
    const vals = (body.match(new RegExp(item, "g")) || []).map((t: string) => tokenValue(t, ctx));
    ctx.lists.push(vals);
    return `${head}§L${ctx.lists.length - 1}§`;
  });
  return s;
}

function tokenValue(t: string, ctx: Ctx): Json {
  const q = /^§Q(\d+)§$/.exec(t);
  if (q) return ctx.quotes[Number(q[1])];
  if (/^-?\d+$/.test(t)) return Number(t);
  if (t === "true") return true;
  if (t === "false") return false;
  if (t === "null") return null;
  return t;
}

/** Text with parentheses restored (for detection), quotes still tokens. */
const expand = (s: string, ctx: Ctx) => s.replace(/§P(\d+)§/g, (_m, i) => `(${ctx.parens[Number(i)]})`);

// ---------------------------------------------------------------- outcome
const REASON_PHRASES: [RegExp, Reason][] = [
  [/\baccount takeover\b/i, "ACCOUNT_TAKEOVER"],
  [/\bmule activity\b/i, "MULE_ACTIVITY"],
  [/\bsocial engineering scam\b/i, "SOCIAL_ENGINEERING_SCAM"],
  [/\bcard testing\b/i, "CARD_TESTING"],
  [/\bdormant reactivation\b/i, "DORMANT_REACTIVATION"],
  [/\bno fraud reason\b/i, "NONE"],
];
const DECISION_RE = /\b(approv\w*|hold(?:s|ing)?|held|declin\w*)\b(?:\s+(?:it|this|the (?:event|payment|transaction|transfer)))?/gi;
const STOP_RE = /\b(?:don't|do not|dont|never) (?:check|evaluate|look at) any (?:further|more|other|later) rules?\b/i;
const CONT_RE = /\bkeep checking the rest\b/i;
const FREEZE_RE = /\bfreez\w* (?:the|their|this) account\b/i;

function decisionOf(word: string): Decision {
  const w = word.toLowerCase();
  if (w.startsWith("approv")) return "APPROVE";
  if (w.startsWith("declin")) return "DECLINE";
  return "HOLD";
}

function parseOutcome(s: string): { then: Outcome; stop: boolean } {
  const decisions = new Set<Decision>();
  for (const m of s.matchAll(DECISION_RE)) decisions.add(decisionOf(m[1]));
  if (decisions.size !== 1) fail(`decision words: ${[...decisions].join(",") || "none"}`);
  const reasons = REASON_PHRASES.filter(([re]) => re.test(s)).map(([, r]) => r);
  if (reasons.length !== 1) fail(`reason phrases: ${reasons.length}`);
  const stop = STOP_RE.test(s);
  const cont = CONT_RE.test(s);
  if (stop === cont) fail("stop flag not said exactly once");
  const decision = [...decisions][0];
  return { then: { decision, reason: reasons[0], freeze: decision === "DECLINE" && FREEZE_RE.test(s) }, stop };
}

/** Removes the outcome words, returns the condition text. */
function conditionText(s: string): string {
  // Sentences that only carry outcome words ("Once that matches, don't check any further rules.") are dropped.
  const sentences = s.split(/(?<=\.)\s+(?=[A-Z§])/);
  const condParts: string[] = [];
  for (const sent of sentences) {
    const m = /\b(if|when|whenever)\b/i.exec(sent);
    if (!m) {
      const stripped = sent
        .replace(DECISION_RE, "")
        .replace(STOP_RE, "")
        .replace(CONT_RE, "")
        .replace(FREEZE_RE, "")
        .replace(/\b(once|after|if) (that|this|it) (matches|applies|happens)\b/gi, "")
        .replace(/\b(as an?|with no fraud reason|for the analysts|then|and|also|,|\.)\b/gi, "");
      if (REASON_PHRASES.some(([re]) => re.test(stripped)) || /\w/.test(stripped.replace(/\b(account takeover|mule activity|social engineering scam|card testing|dormant reactivation|fraud reason|no)\b/gi, "").replace(/[^a-z]/gi, ""))) {
        if (/\w{3,}/.test(stripped.replace(/\b(account takeover|mule activity|social engineering scam|card testing|dormant reactivation|fraud reason|no|it|the|a|an)\b/gi, "")))
          fail(`unexplained sentence: ${sent}`);
      }
      continue;
    }
    const before = sent.slice(0, m.index);
    let after = sent.slice(m.index + m[0].length);
    if (DECISION_RE.test(before)) {
      DECISION_RE.lastIndex = 0;
      condParts.push(after); // outcome first: "Decline it ... when <cond>."
    } else {
      DECISION_RE.lastIndex = 0;
      // condition first: "If <cond>, (then) hold it ..."
      const d = new RegExp(DECISION_RE.source, "i").exec(after);
      if (!d) fail("no decision after condition");
      after = after.slice(0, d!.index).replace(/[,;]?\s*(?:then|we should|you should|please)?\s*$/i, "");
      condParts.push(after);
    }
  }
  if (condParts.length !== 1) fail(`condition parts: ${condParts.length}`);
  return condParts[0].replace(/[.;,\s]+$/, "").trim();
}

// ---------------------------------------------------------------- grouping
const COUNT_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function clean(s: string): string {
  let t = s.trim();
  for (let i = 0; i < 4; i++) {
    t = t
      .replace(/^[,;:\s]+/, "")
      .replace(/^(?:and|also|plus|then)\s+/i, "")
      .replace(/^on top of (?:both of |all of |each of )?(?:that|those|these|this|them|both|all)(?: (?:two|three|four|conditions|things))?,?\s*/i, "")
      .replace(/^in addition(?: to (?:that|those|these|both|all))?,?\s*/i, "")
      .replace(/^(?:at the same time|as well),?\s*/i, "")
      .replace(/[,;.\s]+$/, "")
      .trim();
  }
  return t;
}

/** Split on top-level commas / semicolons. */
function splitItems(s: string): string[] {
  const parts = s.includes(";") ? s.split(/\s*;\s*/) : s.split(/\s*,\s*/);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function parseGroup(items: string[], kind: "all" | "any", ctx: Ctx, depth: number, expected?: number): Condition {
  const cleaned = items.map((x) => x.replace(/^(?:and|or)\s+/i, "")).map(clean).filter(Boolean);
  if (expected !== undefined && cleaned.length !== expected) fail(`expected ${expected} items, got ${cleaned.length}`);
  const conds = cleaned.map((x) => parseCond(x, ctx, depth + 1));
  return kind === "all" ? { all: conds } : { any: conds };
}

function trySplitBinary(s: string, sep: RegExp, kind: "all" | "any", ctx: Ctx, depth: number): Condition | null {
  const idxs: [number, number][] = [];
  for (const m of s.matchAll(sep)) idxs.push([m.index!, m[0].length]);
  for (const [i, len] of idxs) {
    try {
      const l = parseCond(clean(s.slice(0, i)), ctx, depth + 1);
      const r = parseCond(clean(s.slice(i + len)), ctx, depth + 1);
      return kind === "all" ? { all: [l, r] } : { any: [l, r] };
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
    }
  }
  return null;
}

function parseCond(input: string, ctx: Ctx, depth: number): Condition {
  if (depth > 8) fail("too deep");
  const s = clean(input);
  if (!s) fail("empty condition");

  let m = /^it(?:'s| is) not the case that\s+(.+)$/i.exec(s);
  if (m) return { not: parseCond(m[1], ctx, depth + 1) };

  if (/^(?:all|each|every one) of an empty (?:list|set|group) of conditions/i.test(s)) return { all: [] };
  if (/^(?:any|any one|at least one|either|one) of an empty (?:list|set|group) of conditions/i.test(s)) return { any: [] };

  // "all of these: a, b, and c" / "any one of these: ..." / "three things come together: ..."
  m = /^(?:(?:the )?(all|both|each|every one|any|any one|at least one|one or more|either) of (?:these|the following|them)(?: ([a-z]+|\d+))?(?: (?:things|conditions|checks))?(?: [a-z ]+?)?|(?:these |the following )?([a-z]+|\d+) (?:things|conditions)(?: [a-z ]+?)?)\s*:\s*(.+)$/i.exec(s);
  if (m) {
    const anyWord = m[1] && /^(any|any one|at least one|one or more|either)$/i.test(m[1]);
    const countWord = (m[2] || m[3] || "").toLowerCase();
    const expected = COUNT_WORDS[countWord] ?? (/^\d+$/.test(countWord) ? Number(countWord) : undefined);
    return parseGroup(splitItems(m[4]), anyWord ? "any" : "all", ctx, depth, expected);
  }

  m = /^both\s+(.+)$/i.exec(s);
  if (m) {
    const r = trySplitBinary(m[1], /,?\s+and\s+/gi, "all", ctx, depth);
    if (r) return r;
    fail("cannot split both/and");
  }
  m = /^either\s+(.+)$/i.exec(s);
  if (m) {
    const r = trySplitBinary(m[1], /,?\s+or\s+/gi, "any", ctx, depth);
    if (r) return r;
    fail("cannot split either/or");
  }

  // Top-level comma list: "a, and b, and c" / "a, or b".
  const items = splitItems(s);
  if (items.length > 1) {
    const conn = new Set(items.slice(1).map((x) => (/^or\b/i.test(x) ? "or" : /^and\b/i.test(x) ? "and" : "")).filter(Boolean));
    if (conn.size > 1) fail("mixed and/or");
    const kind = conn.has("or") ? "any" : "all";
    return parseGroup(items, kind, ctx, depth);
  }

  // A bare "a and b" / "a or b" (both sides must be valid conditions), else a single leaf.
  const a = trySplitBinary(s, /\s+and\s+/gi, "all", ctx, depth);
  if (a) return a;
  const o = trySplitBinary(s, /\s+or\s+/gi, "any", ctx, depth);
  if (o) return o;
  return parseLeaf(s, ctx);
}

// ---------------------------------------------------------------- leaves
const SEGMENTS: [RegExp, string][] = [
  [/\belderly\b/i, "ELDERLY"],
  [/\bstudents?\b/i, "STUDENT"],
  [/\bsalaried\b/i, "SALARIED"],
  [/\bbusiness(?:es)?\b/i, "BUSINESS"],
  [/\bexpat[- ]famil(?:y|ies)\b/i, "EXPAT_FAMILY"],
  [/\bgeneral\b/i, "GENERAL"],
];

interface OpVal {
  op: Leaf["op"];
  value?: Json;
  explicit: boolean; // value said explicitly (vs implied boolean true)
}

function parseValueText(t: string, ctx: Ctx): Json | undefined {
  const s = t.trim().replace(/[.,;]+$/, "");
  let m = /^(?:the number\s+)?(-?\d+)(?:\s*(?:taka|minutes?|days?|hours?|percent))?$/i.exec(s);
  if (m) return Number(m[1]);
  m = /^(?:the string\s+)?§Q(\d+)§$/i.exec(s);
  if (m) return ctx.quotes[Number(m[1])];
  if (/^true$/i.test(s)) return true;
  if (/^false$/i.test(s)) return false;
  if (/^null$/i.test(s)) return null;
  if (/^[A-Z][A-Z0-9_+\-]*$/.test(s)) return s;
  return undefined;
}

function findOpVal(s: string, ctx: Ctx): OpVal | null {
  if (/§MISSING§/.test(s)) return { op: "is_missing", explicit: true };
  let m = /§CANY§\s*§L(\d+)§/.exec(s);
  if (m) return { op: "contains_any", value: ctx.lists[Number(m[1])], explicit: true };
  if (/\bnone of an empty (?:list|set) of values/i.test(s)) return { op: "not_in", value: [], explicit: true };
  if (/\bone of an empty (?:list|set) of values/i.test(s)) return { op: "in", value: [], explicit: true };
  m = /\bnone of(?: these| the following)?:?\s*§L(\d+)§/i.exec(s);
  if (m) return { op: "not_in", value: ctx.lists[Number(m[1])], explicit: true };
  m = /\bone of(?: these| the following)?:?\s*§L(\d+)§/i.exec(s);
  if (m) return { op: "in", value: ctx.lists[Number(m[1])], explicit: true };
  m = /\b(?:is|are|was) (?:not equal to|something other than|different from)\s+(.+)$/i.exec(s);
  if (m) {
    const v = parseValueText(m[1], ctx);
    if (v === undefined) fail(`neq value: ${m[1]}`);
    return { op: "neq", value: v as Json, explicit: true };
  }

  const nums: OpVal[] = [];
  const unit = String.raw`(?:\s+(?:taka|minutes?|days?|hours?|times|percent|ago|minutes ago|days ago|hours ago))*`;
  for (const x of s.matchAll(new RegExp(String.raw`(?<![\w§])(-?\d+)${unit}\s*§GTE§`, "gi"))) nums.push({ op: "gte", value: Number(x[1]), explicit: true });
  for (const x of s.matchAll(new RegExp(String.raw`(?<![\w§])(-?\d+)${unit}\s*§LTE§`, "gi"))) nums.push({ op: "lte", value: Number(x[1]), explicit: true });
  for (const x of s.matchAll(/\bat least (-?\d+)/gi)) nums.push({ op: "gte", value: Number(x[1]), explicit: true });
  for (const x of s.matchAll(/\bno more than (-?\d+)/gi)) nums.push({ op: "lte", value: Number(x[1]), explicit: true });
  for (const x of s.matchAll(/\b(?<!no )more than (-?\d+)/gi)) nums.push({ op: "gt", value: Number(x[1]), explicit: true });
  for (const x of s.matchAll(/\b(?:less|fewer) than (-?\d+)/gi)) nums.push({ op: "lt", value: Number(x[1]), explicit: true });
  if (nums.length > 1) fail("several numeric comparisons in one leaf");
  if (nums.length === 1) return nums[0];

  m = /\b(?:is|are|was|were|equals|is equal to|equal to|is exactly|reads|says)\s+((?:the number\s+|the string\s+)?(?:-?\d+|§Q\d+§|true|false|null|[A-Z][A-Z0-9_+\-]*))(?:\s+(?:taka|minutes?|days?))?\s*$/.exec(s);
  if (!m) m = /\b(?:is|are|was|were|equals|is equal to|equal to|is exactly|reads|says)\s+((?:the number\s+|the string\s+)?(?:-?\d+|§Q\d+§|true|false|null|[A-Z][A-Z0-9_+\-]*))(?:\s+(?:taka|minutes?|days?))?\b/i.exec(s);
  if (m) {
    const v = parseValueText(m[1], ctx);
    if (v !== undefined) return { op: "eq", value: v, explicit: true };
  }
  return null;
}

// ---- feature signature
function eventTypes(t: string): string[] {
  const types = new Set<string>();
  const low = t.toLowerCase();
  if (/outgoing payments?/.test(low) || (/transfer/.test(low) && /cash-?outs?/.test(low) && /card payment/.test(low) && /bill payment/.test(low))) {
    ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"].forEach((x) => types.add(x));
    return [...types].sort();
  }
  if (/\btransfer/.test(low)) types.add("TRANSFER");
  if (/cash-?outs?|cashouts?|cashed out|cash out/.test(low)) types.add("MFS_CASHOUT");
  if (/card (?:payment|transaction|charge|purchase)s?|\bcharges?\b|card was used|used the card|paid with the card/.test(low)) types.add("CARD_TXN");
  if (/bill payments?|paid (?:a )?bills?|bills? paid/.test(low)) types.add("BILL_PAY");
  if (/\blog(?:ged)? ?-?in|\blogins?\b|log in/.test(low)) types.add("LOGIN");
  if (/password (?:was )?reset|password resets?|reset (?:of )?(?:the|their) password/.test(low)) types.add("PASSWORD_RESET");
  if (/device changes?|changed (?:the |their )?device|moved (?:the account )?to a new device|switched devices?|new device/.test(low)) types.add("DEVICE_CHANGE");
  if (/\bsim\b/.test(low)) types.add("SIM_SWAP");
  return [...types].sort();
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

function featureSignature(t: string, filterHint: string | undefined) {
  const low = t.toLowerCase();
  const windowM = /(\d+) minutes? before|(?:last|past|previous|preceding) (\d+) minutes/.exec(low);
  const window = windowM ? Number(windowM[1] || windowM[2]) : undefined;
  let measure: string;
  if (/\b(different|distinct|unique|separate)\b/.test(low)) measure = "distinct";
  else if (/\b(largest|biggest|highest|maximum|max|single largest)\b/.test(low)) measure = "max";
  else if (/\b(total|sum|combined|in all|add(?:s|ed)? up|altogether|summed)\b/.test(low)) measure = "sum";
  else if (/minutes? (?:ago|since|have passed|had passed|passed)|\bsince (?:the|their|its) (?:latest|last|most recent)|minutes? (?:after|from)/.test(low) && !window) measure = "minsSince";
  else if (/\b(latest|last|most recent|previous)\b/.test(low) && /(memo|note|method|new device|device id|device it moved to)/.test(low) && !window) measure = "latest";
  else measure = "count";
  let filter = filterHint;
  if (!filter) {
    if (/\bfail|unsuccessful|did not work|didn't work|wrong password/.test(low)) filter = "failed";
    else if (/\bsuccessful|succeeded|worked\b/.test(low) && /log/.test(low)) filter = "success";
    else if (/never paid|never been paid|not paid .*before|new payees?|first-time payee|first time/.test(low) && measure === "sum") filter = "newPayee";
  }
  let key: string | undefined;
  if (/same card|this card|that card|the card\b/.test(low)) key = "card_id";
  else if (/same device|this device|that device|the device\b/.test(low) && measure !== "latest") key = "device_id";
  else if (/same payee|this payee|that payee|the payee|payee account|to the same account|same recipient/.test(low)) key = "counterparty.account_id";
  else if (/same account|this account|that account|the account\b|their account|from the account/.test(low)) key = "account_id";
  else if (/same customer|this customer|the customer|they\b|their\b|them\b/.test(low)) key = "customer.id";
  const includeCurrent = /§inc§|including this one|this one included|counting this one|this one counts|this one too/.test(low);
  return { window, measure, filter, key, includeCurrent, types: eventTypes(t) };
}

function matchFeature(sig: ReturnType<typeof featureSignature>): string | "UNDEFINED" {
  let c = Object.entries(FEATURES).filter(([, f]) => f.measure === sig.measure && sameSet(f.types, sig.types) && (f.sig.filter ?? undefined) === sig.filter);
  if (c.length === 0) fail(`no feature for ${JSON.stringify(sig)}`);
  const sameWindow = c.filter(([, f]) => f.window === sig.window);
  if (sameWindow.length === 0) {
    // The kind of feature exists, but not with this window -> the desk mentioned something undefined.
    if (sig.window !== undefined) return "UNDEFINED";
    fail("window missing");
  }
  c = sameWindow;
  if (c.length > 1) {
    const byInc = c.filter(([, f]) => f.includeCurrent === sig.includeCurrent);
    if (byInc.length >= 1) c = byInc;
  }
  if (c.length > 1 && sig.key) {
    const byKey = c.filter(([, f]) => f.key === sig.key);
    if (byKey.length >= 1) c = byKey;
  }
  if (c.length !== 1) fail(`ambiguous feature: ${c.map(([n]) => n).join(",")}`);
  const [name, f] = c[0];
  if (f.includeCurrent !== sig.includeCurrent && Object.values(FEATURES).some((g) => g !== f && g.measure === f.measure && sameSet(g.types, f.types) && g.window === f.window))
    fail("current-event inclusion unclear");
  return name;
}

// ---- built-ins and event fields
function detectFact(t: string, ov: OpVal | null, ctx: Ctx): { fact: string; ov: OpVal } {
  const low = t.toLowerCase();
  const val = ov?.value;
  const isStrVal = typeof val === "string" || (Array.isArray(val) && val.every((x) => typeof x === "string"));
  const implied = (fact: string): { fact: string; ov: OpVal } => ({ fact, ov: ov ?? { op: "eq", value: true, explicit: false } });
  const need = (fact: string): { fact: string; ov: OpVal } => {
    if (!ov) fail(`no comparison for ${fact}`);
    return { fact, ov: ov! };
  };

  // Strip feature amount filters before anything else looked at the numbers.
  if (/beneficiar|saved (?:\w+ )*as a payee|added (?:\w+ )*as a payee|payee was (?:added|saved)/.test(low) && /minute/.test(low))
    return need("counterparty.mins_since_beneficiary_add");
  if (/confirmed/.test(low) && /fraud/.test(low)) return implied("counterparty.confirmed_fraud");
  if (/first (?:paid|sent|payment)/.test(low) && /days?/.test(low)) return need("counterparty.first_seen_days");
  if (/never (?:paid|sent|been paid)|not paid .*before|new payee|first[- ]time payee|paying for the first time/.test(low) && !/\b(sum|total|number|times)\b/.test(low))
    return implied("counterparty.is_new");
  if (/percent|percentage|% of/.test(low)) return need("txn.amount_pct_of_monthly_avg");
  if (/\bbalance\b|could still spend|available (?:money|funds)/.test(low)) return need("account.balance");
  if (/\bhour\b|o'clock|clock in dhaka/.test(low)) return need("txn.hour");
  if (/\bhome\b|\busual (?:city|district|place)/.test(low)) {
    if (isStrVal && !/made|happened|is made|was made|from/.test(low.replace(/§q\d+§/g, ""))) return need("event.customer.home_geo");
    if (!isStrVal) return implied("txn.geo_is_home");
  }

  // feature-shaped phrases
  const featureish =
    /minutes? before|(?:last|past|previous|preceding) \d+ minutes|\bnumber of\b|\btimes\b|\bdifferent\b|\bdistinct\b|\blargest\b|\bbiggest\b|\bhighest\b|\btotal\b|\bsum\b|\bcombined\b|minutes? (?:ago|since|have passed|had passed)|\b(latest|most recent|previous|last)\b/.test(low) ||
    /(?:§gte§|or more|at least)\s+(?:\w+ )*?(?:outgoing payments?|transfers?|cash-?outs?|card payments?|bill payments?|logins?)/.test(low);
  if (featureish) {
    const fh = (t as any).__filter as string | undefined;
    const name = matchFeature(featureSignature(t, fh));
    return need(name === "UNDEFINED" ? "undefined.feature" : name);
  }

  // customer profile
  const age = /\baged? (\d+)(?:\s*(?:-|to|and)\s*(\d+)|\s*§GTE§|\+| or older)/i.exec(t);
  if (age) {
    const band = age[2] ? `${age[1]}-${age[2]}` : `${age[1]}+`;
    return { fact: "event.customer.age_band", ov: { op: ov?.op === "neq" ? "neq" : "eq", value: band, explicit: true } };
  }
  if (/age band/.test(low)) return need("event.customer.age_band");
  if (/segment/.test(low)) return need("event.customer.segment");
  for (const [re, seg] of SEGMENTS)
    if (re.test(t) && /customer|account holder|segment/.test(low) && !ov) return { fact: "event.customer.segment", ov: { op: "eq", value: seg, explicit: true } };
  if (/account (?:was )?opened|account age|old is the account|account is \d+|days since the account/.test(low)) return need("event.customer.account_age_days");
  if (/last active|inactive|since .*last activ|dormant for|silent for/.test(low)) return need("event.customer.last_active_days");
  if (/average monthly|monthly average/.test(low)) return need("event.customer.avg_monthly_out");
  if (/customer(?:'s)? id|customer identifier/.test(low)) return need("event.customer.id");

  // transaction fields
  if (/\bamount\b|sum of money|how much/.test(low)) return need("event.amount");
  const rail = /\b(NPSB|BEFTN|RTGS|INTERNAL)\b/.exec(t);
  if (/\brail\b/.test(low)) return need("event.rail");
  if (rail && !ov) return { fact: "event.rail", ov: { op: "eq", value: rail[1], explicit: true } };
  if (/entry mode|how the card was used/.test(low)) return need("event.entry_mode");
  if (/\bonline\b/.test(low) && !ov) return { fact: "event.entry_mode", ov: { op: "eq", value: "ONLINE", explicit: true } };
  if (/point of sale|\bpos\b|in person|in-store/.test(low) && !ov) return { fact: "event.entry_mode", ov: { op: "eq", value: "POS", explicit: true } };
  if (/merchant/.test(low)) {
    if (/categor|sells|kind of (?:shop|merchant|business)/.test(low)) return need("event.merchant.category");
    if (/country/.test(low)) return need("event.merchant.country");
    return need("event.merchant.id");
  }
  if (/biller|kind of bill|bill categor|type of bill/.test(low)) return need("event.biller_category");
  if (/remittance came from|source country|sent from abroad from|country the remittance/.test(low)) return need("event.source_country");
  if (/salary|employer|who paid/.test(low)) return need("event.source");
  if (/\bmemo\b|\bnote\b|wrote/.test(low)) return need("event.memo");
  if (/payee(?:'s)? name|name of the payee/.test(low)) return need("event.counterparty.name");
  if (/payee(?:'s)? bank|bank of the payee/.test(low)) return need("event.counterparty.bank");
  if (/payee(?:'s)? account|payee account/.test(low)) return need("event.counterparty.account_id");
  if (/first seen/.test(low)) return need("event.counterparty.first_seen");
  if (/\bagent\b/.test(low)) return need("event.agent_id");
  if (/card id|card used|which card/.test(low)) return need("event.card_id");
  if (/\bdevice\b/.test(low)) return need("event.device_id");
  if (/\b(?:city|district|place|location|geo)\b|made (?:from|in)|happened in/.test(low)) return need("event.geo");
  if (/verdict/.test(low)) return need("event.verdict");
  if (/reset method|method/.test(low)) return need("event.method");

  // "it's a transfer" / "it is a card payment"
  const types = eventTypes(t);
  if (types.length === 1 && /\b(it(?:'s| is)|the event is|this is|event type)\b/.test(low) && !ov) return { fact: "event.type", ov: { op: "eq", value: types[0], explicit: true } };
  if (/event type|type of event/.test(low)) return need("event.type");

  if (LENIENT.on && ov) return { fact: "undefined.fact", ov };
  fail(`unknown fact: ${t}`);
  throw new ParseError("unreachable");
}

function parseLeaf(s: string, ctx: Ctx): Leaf {
  let t = expand(s, ctx);
  // feature amount filters ("of at least 10000 Taka each", "of 100 Taka or less")
  let filterHint: string | undefined;
  t = t.replace(/\b(?:of|worth|for)\s+(?:at least\s+)?(\d+)\s*(?:taka)?\s*(?:§GTE§)?(?:\s+each)?(?=\W|$)/gi, (m0, n) => {
    if (!/taka|each/i.test(m0)) return m0;
    filterHint = Number(n) === 10000 ? "big" : "bigOther";
    return " ";
  });
  t = t.replace(/\b(?:of|worth|for)\s+(?:no more than\s+)?(\d+)\s*(?:taka)?\s*(?:§LTE§)?(?:\s+each)?(?=\W|$)/gi, (m0, n) => {
    if (!/taka|each/i.test(m0)) return m0;
    filterHint = Number(n) === 100 ? "small" : "smallOther";
    return " ";
  });
  if (filterHint === "bigOther" || filterHint === "smallOther") return { fact: "undefined.feature", op: "eq", value: true };
  const ov = findOpVal(t, ctx);
  const tt: any = new String(t);
  tt.__filter = filterHint;
  const { fact, ov: final } = detectFact(tt as string, ov, ctx);
  // "the payee is new is false" style
  const leaf: Leaf = { fact, op: final.op };
  if (final.op !== "is_missing") leaf.value = final.value as Json;
  return leaf;
}

// ---------------------------------------------------------------- entry
const LENIENT = { on: false };

/**
 * lenient=true: a leaf whose subject matches no keyword reads a missing fact
 * (Rule Language §1.6 item 5) instead of failing. Used only when no LLM is available.
 */
export function parseRuleText(text: string, lenient = false): ParsedRule {
  LENIENT.on = lenient;
  const ctx: Ctx = { quotes: [], parens: [], lists: [] };
  const s = protect(text, ctx);
  const { then, stop } = parseOutcome(s);
  const cond = conditionText(s);
  const when = parseCond(cond, ctx, 0);
  return { when, then, stop };
}
