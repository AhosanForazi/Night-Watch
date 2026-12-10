// Built-in facts and historical features (Rule Language §1.5, §1.6, §2).
// Every feature is ONE row of FEATURES: types, key, filter, window, measure.
import { Json, MONEY_OUT, NWEvent } from "../types";
import { dhakaDaysBetween, dhakaHour } from "./time";

const OUT = ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"];

/** Read a dotted path from an object. Arrays are never addressable. */
export function getPath(obj: any, path: string): unknown {
  let cur: any = obj;
  for (const k of path.split(".")) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

const present = (v: unknown) => v !== undefined && v !== null;

type Measure = "count" | "sum" | "max" | "distinct" | "latest" | "minsSince";
export interface FeatureSpec {
  types: string[];
  key: string; // path in the event shared with the current event
  measure: Measure;
  field?: string; // distinct / latest: which field
  filter?: (e: Record<string, any>) => boolean;
  window?: number; // minutes; undefined = whole night (latest / minsSince)
  includeCurrent: boolean;
  empty: 0 | null; // value when nothing qualifies
  // descriptors used by the rule parser to recognise the feature
  sig: { filter?: string };
}

const ACC = "account_id", CUST = "customer.id", CARD = "card_id", DEV = "device_id", PAYEE = "counterparty.account_id";
const failed = (e: any) => e.success === false;
const succeeded = (e: any) => e.success === true;
const big = (e: any) => typeof e.amount === "number" && e.amount >= 10000;
const small = (e: any) => typeof e.amount === "number" && e.amount <= 100;
const newPayee = (e: any) => !present(getPath(e, "counterparty.first_seen"));

function f(spec: Omit<FeatureSpec, "sig"> & { sig?: FeatureSpec["sig"] }): FeatureSpec {
  return { sig: {}, ...spec };
}

export const FEATURES: Record<string, FeatureSpec> = {
  "f.agents_90m": f({ types: ["MFS_CASHOUT"], key: ACC, measure: "distinct", field: "agent_id", window: 90, includeCurrent: true, empty: 0 }),
  "f.bills_20m": f({ types: ["BILL_PAY"], key: ACC, measure: "count", window: 20, includeCurrent: false, empty: 0 }),
  "f.card_30m": f({ types: ["CARD_TXN"], key: CARD, measure: "count", window: 30, includeCurrent: false, empty: 0 }),
  "f.card_cnt_5m": f({ types: ["CARD_TXN"], key: CARD, measure: "count", window: 5, includeCurrent: false, empty: 0 }),
  "f.card_count_10m": f({ types: ["CARD_TXN"], key: CARD, measure: "count", window: 10, includeCurrent: false, empty: 0 }),
  "f.card_max_120m": f({ types: ["CARD_TXN"], key: CARD, measure: "max", window: 120, includeCurrent: true, empty: null }),
  "f.card_max_30m": f({ types: ["CARD_TXN"], key: CARD, measure: "max", window: 30, includeCurrent: false, empty: null }),
  "f.card_txn_15m": f({ types: ["CARD_TXN"], key: CARD, measure: "count", window: 15, includeCurrent: false, empty: 0 }),
  "f.cash_count_60m": f({ types: ["MFS_CASHOUT"], key: CUST, measure: "count", window: 60, includeCurrent: false, empty: 0 }),
  "f.cash_max_45m": f({ types: ["MFS_CASHOUT"], key: ACC, measure: "max", window: 45, includeCurrent: false, empty: null }),
  "f.cashouts_10m": f({ types: ["MFS_CASHOUT"], key: ACC, measure: "count", window: 10, includeCurrent: false, empty: 0 }),
  "f.cp_senders_30m": f({ types: ["TRANSFER"], key: PAYEE, measure: "distinct", field: "account_id", window: 30, includeCurrent: true, empty: 0 }),
  "f.cust_amt_60m": f({ types: ["TRANSFER", "LOGIN"], key: CUST, measure: "sum", window: 60, includeCurrent: false, empty: 0 }),
  "f.dev_big_60m": f({ types: ["TRANSFER", "MFS_CASHOUT"], key: DEV, measure: "count", filter: big, window: 60, includeCurrent: false, empty: 0, sig: { filter: "big" } }),
  "f.dev_fail_30m": f({ types: ["LOGIN"], key: DEV, measure: "count", filter: failed, window: 30, includeCurrent: false, empty: 0, sig: { filter: "failed" } }),
  "f.dev_people_60m": f({ types: ["LOGIN", "TRANSFER"], key: DEV, measure: "distinct", field: "customer.id", window: 60, includeCurrent: false, empty: 0 }),
  "f.devices_60m": f({ types: ["LOGIN"], key: CUST, measure: "distinct", field: "device_id", window: 60, includeCurrent: false, empty: 0 }),
  "f.failed_25m": f({ types: ["LOGIN"], key: CUST, measure: "count", filter: failed, window: 25, includeCurrent: false, empty: 0, sig: { filter: "failed" } }),
  "f.failed_logins_20m": f({ types: ["LOGIN"], key: CUST, measure: "count", filter: failed, window: 20, includeCurrent: false, empty: 0, sig: { filter: "failed" } }),
  "f.failed_logins_30m": f({ types: ["LOGIN"], key: CUST, measure: "count", filter: failed, window: 30, includeCurrent: false, empty: 0, sig: { filter: "failed" } }),
  "f.failed_logins_45m": f({ types: ["LOGIN"], key: CUST, measure: "count", filter: failed, window: 45, includeCurrent: false, empty: 0, sig: { filter: "failed" } }),
  "f.failed_logins_60m": f({ types: ["LOGIN"], key: CUST, measure: "count", filter: failed, window: 60, includeCurrent: false, empty: 0, sig: { filter: "failed" } }),
  "f.last_memo": f({ types: ["TRANSFER"], key: ACC, measure: "latest", field: "memo", includeCurrent: false, empty: null }),
  "f.last_out_memo": f({ types: ["TRANSFER", "MFS_CASHOUT"], key: ACC, measure: "latest", field: "memo", includeCurrent: false, empty: null }),
  "f.last_reset_method": f({ types: ["PASSWORD_RESET"], key: CUST, measure: "latest", field: "method", includeCurrent: false, empty: null }),
  "f.mins_since_device_change": f({ types: ["DEVICE_CHANGE"], key: CUST, measure: "minsSince", includeCurrent: false, empty: null }),
  "f.mins_since_fail": f({ types: ["LOGIN"], key: CUST, measure: "minsSince", filter: failed, includeCurrent: false, empty: null, sig: { filter: "failed" } }),
  "f.mins_since_login": f({ types: ["LOGIN"], key: CUST, measure: "minsSince", filter: succeeded, includeCurrent: false, empty: null, sig: { filter: "success" } }),
  "f.mins_since_out": f({ types: OUT, key: ACC, measure: "minsSince", includeCurrent: false, empty: null }),
  "f.mins_since_reset": f({ types: ["PASSWORD_RESET"], key: CUST, measure: "minsSince", includeCurrent: false, empty: null }),
  "f.mins_since_sim_swap": f({ types: ["SIM_SWAP"], key: CUST, measure: "minsSince", includeCurrent: false, empty: null }),
  "f.new_device": f({ types: ["DEVICE_CHANGE"], key: CUST, measure: "latest", field: "new_device_id", includeCurrent: false, empty: null }),
  "f.out_cnt_60m": f({ types: OUT, key: ACC, measure: "count", window: 60, includeCurrent: false, empty: 0 }),
  "f.out_new_sum_90m": f({ types: ["TRANSFER"], key: ACC, measure: "sum", filter: newPayee, window: 90, includeCurrent: false, empty: 0, sig: { filter: "newPayee" } }),
  "f.out_sum_30m_inc": f({ types: OUT, key: ACC, measure: "sum", window: 30, includeCurrent: true, empty: 0 }),
  "f.payers_60m": f({ types: ["TRANSFER"], key: PAYEE, measure: "distinct", field: "account_id", window: 60, includeCurrent: false, empty: 0 }),
  "f.senders_15m": f({ types: ["TRANSFER"], key: PAYEE, measure: "distinct", field: "account_id", window: 15, includeCurrent: true, empty: 0 }),
  "f.senders_to_cp_60m": f({ types: ["TRANSFER"], key: PAYEE, measure: "distinct", field: "account_id", window: 60, includeCurrent: true, empty: 0 }),
  "f.small_card_10m": f({ types: ["CARD_TXN"], key: CARD, measure: "count", filter: small, window: 10, includeCurrent: false, empty: 0, sig: { filter: "small" } }),
  "f.tr_max_60m": f({ types: ["TRANSFER"], key: ACC, measure: "max", window: 60, includeCurrent: false, empty: null }),
};
for (const n of [10, 15, 20, 25, 30])
  FEATURES[`f.out_count_${n}m`] = f({ types: OUT, key: ACC, measure: "count", window: n, includeCurrent: false, empty: 0 });
for (const n of [15, 30, 60, 90])
  FEATURES[`f.out_sum_${n}m`] = f({ types: OUT, key: ACC, measure: "sum", window: n, includeCurrent: false, empty: 0 });

export const BUILTINS = [
  "account.balance",
  "txn.hour",
  "txn.geo_is_home",
  "txn.amount_pct_of_monthly_avg",
  "counterparty.is_new",
  "counterparty.first_seen_days",
  "counterparty.confirmed_fraud",
  "counterparty.mins_since_beneficiary_add",
];

/** True if the name is a built-in fact or feature of the keyword table (these are echoed in `facts`). */
export function isTableFact(name: string): boolean {
  return BUILTINS.includes(name) || name in FEATURES;
}

/** Distinct-value identity: values of different JSON types differ. */
const distinctKey = (v: unknown) => typeof v + ":" + JSON.stringify(v);

export function computeFeature(name: string, cur: NWEvent, history: NWEvent[]): Json {
  const spec = FEATURES[name];
  const keyVal = getPath(cur.raw, spec.key);
  if (!present(keyVal)) return null; // current event has no value at the key -> missing
  const t = cur.tsSec;
  const lo = spec.window === undefined ? -Infinity : t - spec.window * 60;

  const qualifies = (e: NWEvent) =>
    spec.types.includes(e.type) &&
    getPath(e.raw, spec.key) === keyVal &&
    (!spec.filter || spec.filter(e.raw)) &&
    e.tsSec >= lo &&
    e.tsSec <= t;

  const rows = history.filter(qualifies);
  if (spec.includeCurrent && qualifies(cur)) rows.push(cur);

  switch (spec.measure) {
    case "count":
      return rows.length;
    case "sum": {
      let s = 0;
      for (const e of rows) if (typeof e.raw.amount === "number") s += e.raw.amount;
      return s;
    }
    case "max": {
      let m: number | null = null;
      for (const e of rows) if (typeof e.raw.amount === "number" && (m === null || e.raw.amount > m)) m = e.raw.amount;
      return m;
    }
    case "distinct": {
      const s = new Set<string>();
      for (const e of rows) {
        const v = getPath(e.raw, spec.field!);
        if (present(v)) s.add(distinctKey(v));
      }
      return s.size;
    }
    case "latest": {
      if (rows.length === 0) return null;
      const v = getPath(rows[rows.length - 1].raw, spec.field!);
      return present(v) ? (v as Json) : null;
    }
    case "minsSince": {
      if (rows.length === 0) return null;
      return Math.floor((t - rows[rows.length - 1].tsSec) / 60);
    }
  }
}

export interface FactContext {
  event: NWEvent;
  history: NWEvent[]; // processed events before this one, in seq order
  availableBefore: number | null; // available balance of account_id before this event
  confirmedFraud: Set<string>;
}

export function computeBuiltin(name: string, ctx: FactContext): Json {
  const e = ctx.event.raw;
  const isOut = MONEY_OUT.has(ctx.event.type);
  const isTransfer = ctx.event.type === "TRANSFER";
  switch (name) {
    case "account.balance":
      return isOut ? ctx.availableBefore : null;
    case "txn.hour":
      return isOut ? dhakaHour(ctx.event.ts) : null;
    case "txn.geo_is_home":
      return isOut && present(e.geo) ? e.geo === e.customer?.home_geo : null;
    case "txn.amount_pct_of_monthly_avg": {
      if (!isOut) return null;
      const avg = typeof e.customer?.avg_monthly_out === "number" ? e.customer.avg_monthly_out : 0;
      return Math.floor((e.amount * 100) / Math.max(1, avg));
    }
    case "counterparty.is_new":
      return isTransfer ? !present(e.counterparty?.first_seen) : null;
    case "counterparty.first_seen_days":
      return isTransfer && present(e.counterparty?.first_seen) ? dhakaDaysBetween(e.counterparty.first_seen, ctx.event.ts) : null;
    case "counterparty.confirmed_fraud":
      return isTransfer ? ctx.confirmedFraud.has(e.counterparty?.account_id) : null;
    case "counterparty.mins_since_beneficiary_add": {
      if (!isTransfer) return null;
      const cust = e.customer?.id;
      const payee = e.counterparty?.account_id;
      for (let i = ctx.history.length - 1; i >= 0; i--) {
        const h = ctx.history[i];
        if (h.type === "BENEFICIARY_ADD" && h.raw.customer?.id === cust && h.raw.beneficiary?.account_id === payee)
          return Math.floor((ctx.event.tsSec - h.tsSec) / 60);
      }
      return null;
    }
  }
  return null;
}

/** Value of any fact name: event.*, built-in, feature. Unknown names are missing (null). */
export function computeFact(name: string, ctx: FactContext): Json {
  if (name.startsWith("event.")) {
    const v = getPath(ctx.event.raw, name.slice(6));
    return present(v) ? (v as Json) : null;
  }
  if (name in FEATURES) return computeFeature(name, ctx.event, ctx.history);
  if (BUILTINS.includes(name)) return computeBuiltin(name, ctx);
  return null;
}
