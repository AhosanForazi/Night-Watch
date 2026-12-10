// Ledger operations (Problem Statement §10.1, §10.4, §10.5). All synchronous.
import { SessionState } from "../state/session-store";
import { NWEvent } from "../types";

export function credit(s: SessionState, accountId: string, amount: number) {
  const a = s.accounts.get(accountId);
  if (a) a.available += amount; // money coming in is credited even into a frozen account
}

export function debit(s: SessionState, accountId: string, amount: number) {
  s.accounts.get(accountId)!.available -= amount;
}

/** HOLD: reserve the amount until an analyst decides. */
export function reserve(s: SessionState, ev: NWEvent) {
  const r = ev.raw;
  s.accounts.get(r.account_id)!.available -= r.amount;
  s.holds.set(ev.seq, {
    seq: ev.seq,
    accountId: r.account_id,
    amount: r.amount,
    internalTo: ev.type === "TRANSFER" && r.rail === "INTERNAL" ? r.counterparty.account_id : undefined,
    open: true,
  });
}

/** ANALYST_VERDICT effects. ref_seq must already be processed (it always is: we process in seq order). */
export function applyVerdict(s: SessionState, refSeq: number, verdict: "FRAUD" | "LEGIT") {
  const ref = s.processed.get(refSeq);
  if (!ref) return; // never processed, given up, or still in the future
  if (verdict === "FRAUD" && ref.event.type === "TRANSFER") s.confirmedFraud.add(ref.event.raw.counterparty.account_id);
  const body: any = ref.result.body;
  if (ref.result.status !== 200 || body.decision !== "HOLD") return;
  const hold = s.holds.get(refSeq);
  if (!hold || !hold.open) return; // already resolved
  hold.open = false;
  if (verdict === "FRAUD") {
    credit(s, hold.accountId, hold.amount); // release the reservation
  } else if (hold.internalTo) {
    credit(s, hold.internalTo, hold.amount); // captured; INTERNAL payee now receives it
  }
}
