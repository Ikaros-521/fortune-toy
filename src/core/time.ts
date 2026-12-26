/**
 * Civil-calendar arithmetic on `YYYY-MM-DD` keys, independent of the machine clock zone.
 *
 * A day is identified by its Julian Day Number (JDN), which every other day-based fact here —
 * weekday, the sexagenary day, "did the player come yesterday" — is derived from.
 */

export interface Civil {
  y: number;
  m: number;
  d: number;
}

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Gregorian civil date → JDN of that day (the number for noon of the day). */
export function civilToJdn(c: Civil): number {
  const a = Math.floor((14 - c.m) / 12);
  const y = c.y + 4800 - a;
  const m = c.m + 12 * a - 3;
  return (
    c.d +
    Math.floor((153 * m + 2) / 5) +
    365 * y +
    Math.floor(y / 4) -
    Math.floor(y / 100) +
    Math.floor(y / 400) -
    32045
  );
}

/** JDN → Gregorian civil date. Exact inverse of {@link civilToJdn}. */
export function jdnToCivil(jdn: number): Civil {
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  return {
    d: e - Math.floor((153 * m + 2) / 5) + 1,
    m: m + 3 - 12 * Math.floor(m / 10),
    y: 100 * b + d - 4800 + Math.floor(m / 10),
  };
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

export function toKey(c: Civil): string {
  return `${c.y}-${pad2(c.m)}-${pad2(c.d)}`;
}

/** Parses `YYYY-MM-DD`, or `null` when malformed or not a real calendar date. */
export function parseKey(key: string): Civil | null {
  const m = DATE_KEY.exec(key);
  if (!m) return null;
  const c = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  if (c.y < 1900 || c.y > 2199) return null;
  return toKey(jdnToCivil(civilToJdn(c))) === key ? c : null;
}

/** The civil date a `Date` falls on in the machine's local zone. */
export function keyOfDate(date: Date): string {
  return toKey({ y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() });
}

export function addDays(key: string, n: number): string {
  const c = parseKey(key);
  return c ? toKey(jdnToCivil(civilToJdn(c) + n)) : key;
}

/** `b - a` in whole days (negative when `b` is earlier). */
export function daysBetween(a: string, b: string): number {
  const ca = parseKey(a);
  const cb = parseKey(b);
  return ca && cb ? civilToJdn(cb) - civilToJdn(ca) : 0;
}

/** Day of week, Monday = 0 … Sunday = 6. JDN 0 was a Monday, so this is the remainder itself. */
export function weekdayOf(key: string): number {
  const c = parseKey(key);
  return c ? civilToJdn(c) % 7 : 0;
}

/** `YYYY-MM`, the bucket the monthly luck board resets on. */
export function monthKeyOf(key: string): string {
  return key.slice(0, 7);
}

export function isValidKey(key: string): boolean {
  return parseKey(key) !== null;
}
