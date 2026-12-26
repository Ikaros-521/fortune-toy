/**
 * Real calendar and sky facts for a day: weekday, moon phase, the current solar term and the
 * sexagenary (ganzhi) day. These are computed, not looked up — and each one is pinned to known
 * reference dates in `tests/sky.test.ts`. They feed the "today's sky" line on a reading and a
 * small shared bias, so every player the same day starts from the same weather.
 *
 * Accuracy, stated plainly: the moon phase uses the mean synodic month, so the quoted phase age
 * can be up to about a day off the true instant; the solar term instants use a low-order solar
 * longitude good to ~0.01°, i.e. the instant to within about a quarter of an hour. (The solver in
 * `solarTermStartMs` converges far tighter than that, which says nothing about the formula's own
 * accuracy.) Both are far more precision than "which of eight phases is the moon in" needs.
 */

import { civilToJdn, jdnToCivil, parseKey, toKey, type Civil } from './time';

export const MOON_PHASES = [
  '新月',
  '娥眉月',
  '上弦月',
  '盈凸月',
  '满月',
  '亏凸月',
  '下弦月',
  '残月',
] as const;
/** Index into {@link MOON_PHASES}: 0 新月 … 7 残月. */
export type MoonPhase = number;

/** Mean length of one lunation, in days. */
export const SYNODIC_MONTH = 29.530588853;
/** Julian day of a reference new moon: 2000-01-06 18:14 UTC. */
const REFERENCE_NEW_MOON_JD = 2451550.26;

/** Indexed by solar longitude / 15°: 0° is the March equinox. */
export const SOLAR_TERMS = [
  '春分',
  '清明',
  '谷雨',
  '立夏',
  '小满',
  '芒种',
  '夏至',
  '小暑',
  '大暑',
  '立秋',
  '处暑',
  '白露',
  '秋分',
  '寒露',
  '霜降',
  '立冬',
  '小雪',
  '大雪',
  '冬至',
  '小寒',
  '大寒',
  '立春',
  '雨水',
  '惊蛰',
] as const;
export type SolarTerm = (typeof SOLAR_TERMS)[number];

export const STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'] as const;
export const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'] as const;

const MS_PER_DAY = 86400000;
const MS_PER_MINUTE = 60000;
const rad = Math.PI / 180;

export interface Sky {
  /** Monday = 0 … Sunday = 6. */
  weekday: number;
  /** Days since the mean new moon, in `[0, SYNODIC_MONTH)`. */
  moonAge: number;
  moonPhase: MoonPhase;
  solarTerm: SolarTerm;
  /** 0–59, 0 = 甲子. */
  ganzhi: number;
}

/** Milliseconds → Julian day. */
export function jdOfMs(ms: number): number {
  return ms / MS_PER_DAY + 2440587.5;
}

/** Days elapsed since the mean new moon, wrapped into one lunation. */
export function moonAgeAtMs(ms: number): number {
  const t = jdOfMs(ms) - REFERENCE_NEW_MOON_JD;
  return ((t % SYNODIC_MONTH) + SYNODIC_MONTH) % SYNODIC_MONTH;
}

/** Which of the eight named phases an age in days falls in (nearest octant), as an index. */
export function moonPhaseOf(age: number): MoonPhase {
  return Math.round((age / SYNODIC_MONTH) * 8) % 8;
}

/** The name of a phase index: 新月, 娥眉月, … 残月. */
export function moonPhaseName(phase: MoonPhase): string {
  return MOON_PHASES[((phase % 8) + 8) % 8] as string;
}

/**
 * Apparent geocentric longitude of the Sun, in degrees `[0, 360)`.
 * Meeus' low-order series: mean longitude, equation of centre, nutation and aberration.
 */
export function solarLongitude(jd: number): number {
  const T = (jd - 2451545.0) / 36525;
  const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(M * rad) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * M * rad) +
    0.000289 * Math.sin(3 * M * rad);
  const omega = 125.04 - 1934.136 * T;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * rad);
  return ((lambda % 360) + 360) % 360;
}

/** Signed shortest angular difference `a - b`, wrapped into `(-180, 180]`. */
function angleDiff(a: number, b: number): number {
  return ((((a - b) % 360) + 540) % 360) - 180;
}

/**
 * Instant (UTC milliseconds) at which the Sun reaches the start of solar term `index` in the
 * term year that begins with the March equinox of `year` — so indices 21–23 (立春, 雨水, 惊蛰)
 * land in `year + 1`. Newton steps against the mean ~0.9856°/day; it converges in a few rounds.
 */
export function solarTermStartMs(year: number, index: number): number {
  const equinoxGuess = Date.UTC(year, 2, 20, 12);
  let jd = jdOfMs(equinoxGuess) + 15.2184 * index;
  const target = index * 15;
  for (let i = 0; i < 8; i++) {
    const step = angleDiff(solarLongitude(jd), target) / 0.9856;
    jd -= step;
    if (Math.abs(step) < 1e-7) break;
  }
  return (jd - 2440587.5) * MS_PER_DAY;
}

/** Civil date (in the given UTC offset, minutes) of a term start — for tests and almanacs. */
export function solarTermStartKey(year: number, index: number, utcOffsetMin = 480): string {
  const jd = jdOfMs(solarTermStartMs(year, index) + utcOffsetMin * MS_PER_MINUTE);
  return toKey(jdnToCivil(Math.floor(jd + 0.5)));
}

/** The term the Sun is in at an instant, as an index into {@link SOLAR_TERMS}. */
export function solarTermAtMs(ms: number): SolarTerm {
  return SOLAR_TERMS[Math.floor(solarLongitude(jdOfMs(ms)) / 15) % 24] as SolarTerm;
}

/** Sexagenary day index 0–59 of a JDN; 1949-10-01 and 2024-01-01 are both 甲子 (index 0). */
export function ganzhiOfDay(jdn: number): number {
  return (((jdn + 49) % 60) + 60) % 60;
}

export function ganzhiName(index: number): string {
  return (STEMS[index % 10] as string) + (BRANCHES[index % 12] as string);
}

/**
 * The sky for a calendar day, evaluated at that day's local noon. `utcOffsetMin` is the zone the
 * day is reckoned in (Beijing is 480); tests pass it explicitly, the app passes the device's.
 */
export function skyOf(dateKey: string, utcOffsetMin = 480): Sky {
  const c: Civil = parseKey(dateKey) ?? { y: 2000, m: 1, d: 1 };
  const jdn = civilToJdn(c);
  const noonMs = Date.UTC(c.y, c.m - 1, c.d, 12) - utcOffsetMin * MS_PER_MINUTE;
  const age = moonAgeAtMs(noonMs);
  return {
    weekday: jdn % 7,
    moonAge: age,
    moonPhase: moonPhaseOf(age),
    solarTerm: solarTermAtMs(noonMs),
    ganzhi: ganzhiOfDay(jdn),
  };
}
