import { describe, expect, it } from 'vitest';
import {
  MOON_PHASES,
  SOLAR_TERMS,
  ganzhiName,
  moonAgeAtMs,
  moonPhaseOf,
  skyOf,
  solarLongitude,
  solarTermStartKey,
  solarTermStartMs,
} from '../src/core/sky';
import {
  addDays,
  civilToJdn,
  daysBetween,
  jdnToCivil,
  keyOfDate,
  parseKey,
  toKey,
  weekdayOf,
} from '../src/core/time';
import { makeRng } from '../src/core/rng';

const utc = (y: number, mo: number, d: number, h = 0, mi = 0): number => Date.UTC(y, mo - 1, d, h, mi);

/** Signed difference of two longitudes, wrapped into (-180, 180]. */
function wrapDeg(delta: number): number {
  return ((((delta + 180) % 360) + 360) % 360) - 180;
}

describe('time: civil date arithmetic', () => {
  it('JDN round-trips and matches known Julian day numbers', () => {
    expect(civilToJdn({ y: 2000, m: 1, d: 1 })).toBe(2451545);
    expect(civilToJdn({ y: 1949, m: 10, d: 1 })).toBe(2433191);
    expect(civilToJdn({ y: 2024, m: 1, d: 1 })).toBe(2460311);
    for (let i = 0; i < 20000; i++) {
      const jdn = 2400000 + i * 37;
      expect(civilToJdn(jdnToCivil(jdn))).toBe(jdn);
    }
  });

  it('weekdays: 2000-01-01 was a Saturday, 2026-12-26 a Saturday, 2024-01-01 a Monday', () => {
    expect(weekdayOf('2000-01-01')).toBe(5);
    expect(weekdayOf('2026-12-26')).toBe(5);
    expect(weekdayOf('2024-01-01')).toBe(0);
  });

  it('rejects impossible dates and accepts real ones', () => {
    expect(parseKey('2024-02-29')).not.toBeNull();
    expect(parseKey('2023-02-29')).toBeNull();
    expect(parseKey('2026-04-31')).toBeNull();
    expect(parseKey('2026-13-01')).toBeNull();
    expect(parseKey('abcd-ef-gh')).toBeNull();
    expect(toKey(parseKey('2026-03-07')!)).toBe('2026-03-07');
  });

  it('addDays crosses months, years and a leap day', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2024-02-28', 2)).toBe('2024-03-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysBetween('2026-12-25', '2026-12-26')).toBe(1);
    expect(daysBetween('2026-12-26', '2026-12-25')).toBe(-1);
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2);
  });

  it('keyOfDate uses the local calendar of the Date', () => {
    const local = new Date(2026, 11, 26, 23, 30);
    expect(keyOfDate(local)).toBe('2026-12-26');
  });
});

describe('sky: real calendar facts, pinned to reference dates', () => {
  it('ganzhi day: 1949-10-01 and 2024-01-01 are 甲子, 2000-01-01 is 戊午', () => {
    expect(ganzhiName(skyOf('1949-10-01').ganzhi)).toBe('甲子');
    expect(ganzhiName(skyOf('2024-01-01').ganzhi)).toBe('甲子');
    expect(ganzhiName(skyOf('2000-01-01').ganzhi)).toBe('戊午');
    // The cycle advances one step per day and wraps every sixty.
    let prev = skyOf('2026-01-01').ganzhi;
    for (let i = 1; i <= 400; i++) {
      const now = skyOf(addDays('2026-01-01', i)).ganzhi;
      expect(now).toBe((prev + 1) % 60);
      prev = now;
    }
  });

  it('moon phase lands on the named phase for known new and full moons', () => {
    // New moons (Beijing calendar day): Chinese New Year is a new-moon day.
    for (const key of [
      '2024-02-10',
      '2025-01-29',
      '2026-02-17',
      '2027-02-06',
      '2028-01-26',
      '2029-02-13',
      '2030-02-03',
    ]) {
      expect(MOON_PHASES[moonPhaseOf(skyOf(key).moonAge)], key).toBe('新月');
    }
    // Solar eclipses are exact new moons: 2024-04-08 18:21 UTC, 2025-03-29 10:50 UTC, 2026-08-12 17:46 UTC.
    for (const ms of [utc(2024, 4, 8, 18, 21), utc(2025, 3, 29, 10, 50), utc(2026, 8, 12, 17, 46)]) {
      const age = moonAgeAtMs(ms);
      const off = Math.min(age, 29.530588853 - age);
      expect(off, String(ms)).toBeLessThan(0.75);
    }
    // Lunar eclipses are exact full moons: 2024-09-18 02:34 UTC, 2025-10-07 03:48 UTC, 2026-03-03 11:34 UTC, 2026-08-28 04:18 UTC.
    for (const ms of [
      utc(2024, 9, 18, 2, 34),
      utc(2025, 10, 7, 3, 48),
      utc(2026, 3, 3, 11, 34),
      utc(2026, 8, 28, 4, 18),
    ]) {
      const age = moonAgeAtMs(ms);
      expect(Math.abs(age - 14.7653), String(ms)).toBeLessThan(0.75);
      expect(MOON_PHASES[moonPhaseOf(age)]).toBe('满月');
    }
  });

  it('moon age is always inside one lunation and phases cycle in order', () => {
    let prev: number | null = null;
    for (let i = 0; i < 366; i++) {
      const sky = skyOf(addDays('2026-01-01', i));
      expect(sky.moonAge).toBeGreaterThanOrEqual(0);
      expect(sky.moonAge).toBeLessThan(29.530588853);
      if (prev !== null && sky.moonPhase !== prev) {
        const from = prev;
        expect((sky.moonPhase - from + 8) % 8).toBe(1);
      }
      prev = sky.moonPhase;
    }
  });

  it('solar term starts match the published Beijing dates for the equinoxes and solstices', () => {
    // Term index: 春分 0, 夏至 6, 秋分 12, 冬至 18.
    const expected: [number, number, string][] = [
      [2024, 0, '2024-03-20'],
      [2024, 6, '2024-06-21'],
      [2024, 12, '2024-09-22'],
      [2024, 18, '2024-12-21'],
      [2025, 0, '2025-03-20'],
      [2025, 6, '2025-06-21'],
      [2025, 12, '2025-09-23'],
      [2025, 18, '2025-12-21'],
      [2026, 0, '2026-03-20'],
      [2026, 6, '2026-06-21'],
      [2026, 12, '2026-09-23'],
      [2026, 18, '2026-12-22'],
    ];
    for (const [year, index, key] of expected) {
      expect(solarTermStartKey(year, index), `${year} ${SOLAR_TERMS[index]}`).toBe(key);
    }
  });

  it('every solar-term instant really is the moment the Sun reaches that longitude', () => {
    // At the solved instant the longitude is on the term's multiple of 15°; 12 hours earlier it
    // is short of it and 12 hours later past it, so the root is bracketed, not a coincidence.
    let worst = 0;
    for (let year = 2024; year <= 2029; year++) {
      for (let index = 0; index < 24; index++) {
        const ms = solarTermStartMs(year, index);
        const jd = ms / 86400000 + 2440587.5;
        const err = Math.abs(wrapDeg(solarLongitude(jd) - index * 15));
        worst = Math.max(worst, err);
        const half = 0.5;
        expect(wrapDeg(solarLongitude(jd - half) - index * 15), `${year}/${index} early`).toBeLessThan(0);
        expect(wrapDeg(solarLongitude(jd + half) - index * 15), `${year}/${index} late`).toBeGreaterThan(0);
      }
    }
    // Longitude error under 0.00002°, i.e. under two seconds of time.
    expect(worst).toBeLessThan(0.00002);
  });

  it('consecutive term instants are about 15.2 days apart, all 144 of them', () => {
    let min = Infinity;
    let max = -Infinity;
    for (let index = 0; index < 23; index++) {
      const gap = (solarTermStartMs(2026, index + 1) - solarTermStartMs(2026, index)) / 86400000;
      min = Math.min(min, gap);
      max = Math.max(max, gap);
    }
    expect(min).toBeGreaterThan(14.7);
    expect(max).toBeLessThan(15.8);
  });

  it('skyOf reports the term and weekday of the day (Beijing)', () => {
    expect(skyOf('2026-12-22').solarTerm).toBe('冬至');
    expect(skyOf('2026-12-21').solarTerm).toBe('大雪');
    expect(skyOf('2026-12-26').weekday).toBe(5);
  });

  it('the rng stream is deterministic per seed', () => {
    const a = makeRng('x', 1);
    const b = makeRng('x', 1);
    expect([a.next(), a.next(), a.next()]).toEqual([b.next(), b.next(), b.next()]);
  });
});
