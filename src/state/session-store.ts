// One SessionState per session_id. Nothing is shared between sessions.
import { CompiledRuleset, HttpResult, NWEvent } from "../types";
import { Sequencer } from "./sequencer";

export interface Account {
  accountId: string;
  customerId: string;
  available: number;
  frozen: boolean;
}

export interface Hold {
  seq: number;
  accountId: string;
  amount: number;
  internalTo?: string; // receiving A- account of an INTERNAL transfer
  open: boolean;
}

export interface SessionState {
  id: string;
  holdCapacityPerHour: number;
  gapTimeoutMs: number;
  accounts: Map<string, Account>;
  ruleset: CompiledRuleset | null; // null = no rules (failed SESSION_START): defaults only
  defaultOutcome: CompiledRuleset["default"];
  history: NWEvent[]; // every processed valid event, seq order
  processed: Map<number, { event: NWEvent; result: HttpResult }>;
  holds: Map<number, Hold>;
  holdsPerHour: Map<string, number>;
  confirmedFraud: Set<string>;
  sequencer: Sequencer<NWEvent>;
}

export const sessions = new Map<string, SessionState>();

export function resetAllSessions() {
  for (const s of sessions.values()) s.sequencer.dispose();
  sessions.clear();
}
