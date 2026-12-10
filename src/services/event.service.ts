// Entry point for one POST /decide body: validation -> session -> sequencer -> processing.
import { compileRuleset } from "../engine/rule-compiler";
import { decideMoneyEvent } from "../engine/decision-engine";
import { tsToSec } from "../engine/time";
import { validateEvent } from "../validators/event.schema";
import { canonicalKey, Sequencer } from "../state/sequencer";
import { sessions, SessionState } from "../state/session-store";
import { applyVerdict } from "./banking.service";
import { ACK_BODY, HttpResult, MONEY_IN, MONEY_OUT, NWEvent, RawRuleset } from "../types";

const err = (status: number, error: string): HttpResult => ({ status, body: { error } });

function newSession(id: string, config: any): SessionState {
  const s: SessionState = {
    id,
    holdCapacityPerHour: config.hold_capacity_per_hour,
    gapTimeoutMs: config.gap_timeout_ms,
    accounts: new Map(),
    ruleset: null,
    defaultOutcome: { ...config.rules.default },
    history: [],
    processed: new Map(),
    holds: new Map(),
    holdsPerHour: new Map(),
    confirmedFraud: new Set(),
    sequencer: null as any,
  };
  for (const a of config.accounts) s.accounts.set(a.account_id, { accountId: a.account_id, customerId: a.customer_id, available: a.balance, frozen: false });
  s.sequencer = new Sequencer<NWEvent>(() => s.gapTimeoutMs, (ev) => processEvent(s, ev));
  return s;
}

/** Runs in seq order, one event at a time per session. */
async function processEvent(s: SessionState, ev: NWEvent): Promise<HttpResult> {
  let result: HttpResult;
  switch (ev.type) {
    case "SESSION_START":
    case "RULES_UPDATE": {
      const raw: RawRuleset = ev.type === "SESSION_START" ? ev.raw.config.rules : ev.raw.rules;
      try {
        s.ruleset = await compileRuleset(raw);
        s.defaultOutcome = { ...raw.default };
        result = { status: 200, body: ACK_BODY() };
      } catch (e) {
        console.error("[compile] ruleset failed", e);
        // failed SESSION_START: night exists with no rules (defaults only); failed update: keep previous
        result = err(422, "COMPILATION_FAILED");
      }
      break;
    }
    default:
      if (MONEY_IN.has(ev.type) || MONEY_OUT.has(ev.type)) {
        result = { status: 200, body: decideMoneyEvent(s, ev) };
      } else {
        if (ev.type === "ANALYST_VERDICT") applyVerdict(s, ev.raw.ref_seq, ev.raw.verdict);
        result = { status: 200, body: ACK_BODY() };
      }
  }
  s.history.push(ev); // after features were computed for this event
  s.processed.set(ev.seq, { event: ev, result });
  return result;
}

export async function handleDecide(raw: unknown): Promise<HttpResult> {
  const v = validateEvent(raw);
  if (!v.ok) return err(400, v.error);
  const r = raw as Record<string, any>;
  const event: NWEvent = { seq: r.seq, type: v.type, ts: r.ts, tsSec: tsToSec(r.ts), raw: r };

  let s = sessions.get(r.session_id);
  if (!s) {
    if (v.type !== "SESSION_START") return err(400, "UNKNOWN_SESSION");
    s = newSession(r.session_id, r.config);
    sessions.set(r.session_id, s);
  }
  if (MONEY_IN.has(v.type) || MONEY_OUT.has(v.type)) {
    if (!s.accounts.has(r.account_id)) return err(400, "UNKNOWN_ACCOUNT");
    if (v.type === "TRANSFER" && r.rail === "INTERNAL" && !s.accounts.has(r.counterparty.account_id)) return err(400, "UNKNOWN_ACCOUNT");
  }
  return s.sequencer.submit(event.seq, canonicalKey(r), event);
}
