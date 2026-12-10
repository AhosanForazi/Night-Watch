let n = 0;
export const sid = () => `T-${Date.now()}-${n++}`;
export const cust = (id = "C-1", extra: any = {}) => ({ id, segment: "SALARIED", age_band: "26-35", account_age_days: 1000, last_active_days: 1, avg_monthly_out: 30000, home_geo: "Rajshahi", ...extra });
export const t = (min: number) => {
  const d = new Date(Date.UTC(2026, 11, 10, 16, 30) + min * 60000); // 22:30 Dhaka + min
  const p = (x: number) => String(x).padStart(2, "0");
  const dh = new Date(d.getTime() + 6 * 3600000);
  return `${dh.getUTCFullYear()}-${p(dh.getUTCMonth() + 1)}-${p(dh.getUTCDate())}T${p(dh.getUTCHours())}:${p(dh.getUTCMinutes())}:${p(dh.getUTCSeconds())}+06:00`;
};
export const ruleset = (rules: { id: string; text: string; priority?: number; enabled?: boolean }[], def = { decision: "APPROVE", reason: "NONE" }) => ({
  version: "T", default: def, rules: rules.map((r, i) => ({ id: r.id, priority: r.priority ?? (i + 1) * 10, enabled: r.enabled ?? true, text: r.text })),
});
export function start(session: string, rules: any, accounts = [{ account_id: "A-1", customer_id: "C-1", balance: 100000 }], extra: any = {}) {
  return { session_id: session, seq: 1, type: "SESSION_START", ts: t(0), received_at: t(0), config: { night_start: t(0), night_end: t(300), hold_capacity_per_hour: 5, gap_timeout_ms: 300, accounts, rules, ...extra } };
}
export const ev = (session: string, seq: number, type: string, min: number, body: any = {}) => ({ session_id: session, seq, type, ts: t(min), received_at: t(min), ...body });
export const transfer = (session: string, seq: number, min: number, amount: number, extra: any = {}) =>
  ev(session, seq, "TRANSFER", min, { customer: cust(), account_id: "A-1", amount, rail: "NPSB", device_id: "D-1", geo: "Dhaka", counterparty: { account_id: "X-9", bank: "B", name: "N", first_seen: null }, memo: null, ...extra });
