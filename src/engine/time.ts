// Timestamps are always "YYYY-MM-DDTHH:MM:SS+06:00" (Problem Statement §7.2),
// so the Dhaka clock values can be read straight from the string.

export const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
export const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True if the string has the exact format AND is a real calendar time. */
export function isValidTs(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const m = TS_RE.exec(s);
  if (!m) return false;
  const [, y, mo, d, h, mi, se] = m.map(Number);
  if (h > 23 || mi > 59 || se > 59) return false;
  return isRealDate(y, mo, d);
}

export function isValidDate(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  return isRealDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

function isRealDate(y: number, mo: number, d: number): boolean {
  if (mo < 1 || mo > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Epoch seconds of a valid timestamp. */
export function tsToSec(ts: string): number {
  return Math.floor(Date.parse(ts) / 1000);
}

/** Hour (0-23) shown by a clock in Dhaka. */
export function dhakaHour(ts: string): number {
  return Number(ts.slice(11, 13));
}

/** "YYYY-MM-DDTHH" bucket used for hold capacity. */
export function dhakaHourKey(ts: string): string {
  return ts.slice(0, 13);
}

/** Calendar days in Dhaka from `date` (YYYY-MM-DD) to the date of `ts`. */
export function dhakaDaysBetween(date: string, ts: string): number {
  const a = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
  const b = Date.UTC(Number(ts.slice(0, 4)), Number(ts.slice(5, 7)) - 1, Number(ts.slice(8, 10)));
  return Math.round((b - a) / 86400000);
}
