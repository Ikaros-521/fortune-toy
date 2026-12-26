import { describe, expect, it } from 'vitest';
import {
  SAVE_BYTE_BUDGET,
  SAVE_VERSION,
  applyDaily,
  applyFree,
  canDaily,
  createSave,
  hitRate,
  mergeSaves,
  parseSave,
  parseSaveText,
  rollMonth,
  serialiseSave,
  streakState,
  todaysDaily,
  utf8Length,
  type ReadingSummary,
  type SaveState,
} from '../src/core/index';

const SEED = '0f0f0f0f';

function readingOn(dateKey: string, score: number, hits = 1, pick = 0): ReadingSummary {
  return {
    dateKey,
    mode: 'daily',
    wish: 'mood',
    picks: [pick, 5, 9],
    nonce: 0,
    score,
    tier: score >= 80 ? 'great' : score >= 68 ? 'good' : score >= 56 ? 'mid' : score >= 45 ? 'small' : 'even',
    hits,
    cards: ['sun', 'moon', 'star'],
  };
}

describe('save: record rules', () => {
  it('a new save is empty and well formed', () => {
    const save = createSave(SEED, '2026-12-26');
    expect(save.v).toBe(SAVE_VERSION);
    expect(save.seen).toHaveLength(12);
    expect(save.tiers).toHaveLength(5);
    expect(save.daily).toBeNull();
    expect(canDaily(save, '2026-12-26')).toBe(true);
    expect(save.month).toEqual({ key: '2026-12', points: 0 });
  });

  it('the daily reading locks the day and unlocks tomorrow', () => {
    const first = applyDaily(createSave(SEED, '2026-12-26'), '2026-12-26', readingOn('2026-12-26', 70));
    expect(canDaily(first, '2026-12-26')).toBe(false);
    expect(canDaily(first, '2026-12-27')).toBe(true);
    expect(todaysDaily(first, '2026-12-26')).toEqual({
      date: '2026-12-26',
      wish: 'mood',
      picks: [0, 5, 9],
      nonce: 0,
    });
    expect(todaysDaily(first, '2026-12-27')).toBeNull();
    expect(() => applyDaily(first, '2026-12-26', readingOn('2026-12-26', 80))).toThrow();
    expect(() => applyDaily(first, '2026-12-27', readingOn('2026-12-26', 80))).toThrow();
    expect(first.days).toBe(1);
    expect(first.month.points).toBe(70);
    expect(first.readings).toBe(1);
    expect(first.tiers.reduce((a, b) => a + b, 0)).toBe(1);
    expect(first.seen.reduce((a, b) => a + b, 0)).toBe(3);
    expect(first.hitPicks).toBe(3);
    expect(first.hitHits).toBe(1);
  });

  it('streak counts consecutive days and restarts after a gap', () => {
    let save = createSave(SEED, '2026-12-01');
    save = applyDaily(save, '2026-12-01', readingOn('2026-12-01', 60));
    expect(save.streak).toBe(1);
    save = applyDaily(save, '2026-12-02', readingOn('2026-12-02', 60));
    save = applyDaily(save, '2026-12-03', readingOn('2026-12-03', 60));
    expect(save.streak).toBe(3);
    expect(save.bestStreak).toBe(3);
    save = applyDaily(save, '2026-12-05', readingOn('2026-12-05', 60));
    expect(save.streak).toBe(1);
    expect(save.bestStreak).toBe(3);
    save = applyDaily(save, '2026-12-06', readingOn('2026-12-06', 60));
    save = applyDaily(save, '2026-12-07', readingOn('2026-12-07', 60));
    save = applyDaily(save, '2026-12-08', readingOn('2026-12-08', 60));
    expect(save.streak).toBe(4);
    expect(save.bestStreak).toBe(4);
    expect(save.days).toBe(7);
  });

  it('monthly points accumulate and roll over, keeping the best month', () => {
    let save = createSave(SEED, '2026-12-30');
    save = applyDaily(save, '2026-12-30', readingOn('2026-12-30', 60));
    save = applyDaily(save, '2026-12-31', readingOn('2026-12-31', 70));
    expect(save.month).toEqual({ key: '2026-12', points: 130 });
    save = applyDaily(save, '2027-01-01', readingOn('2027-01-01', 50));
    expect(save.month).toEqual({ key: '2027-01', points: 50 });
    expect(save.bestMonth).toBe(130);
    expect(save.streak).toBe(3);
  });

  it('a new month starts at zero points and banks the last one as the best', () => {
    const november = applyDaily(
      applyDaily(createSave(SEED, '2026-11-29'), '2026-11-29', readingOn('2026-11-29', 60)),
      '2026-11-30',
      readingOn('2026-11-30', 70),
    );
    expect(november.month).toEqual({ key: '2026-11', points: 130 });
    const rolled = rollMonth(november, '2026-12-26');
    expect(rolled.month).toEqual({ key: '2026-12', points: 0 });
    expect(rolled.bestMonth).toBe(130);
    expect(rolled.streak).toBe(2);
    // Inside the same month nothing moves.
    expect(rollMonth(november, '2026-11-30')).toBe(november);
    // The best month is never lowered by a weaker month.
    const weaker = rollMonth({ ...november, bestMonth: 500 }, '2026-12-26');
    expect(weaker.bestMonth).toBe(500);
  });

  it('free readings only feed the collection stats', () => {
    const base = createSave(SEED, '2026-12-26');
    const free = applyFree(base, { ...readingOn('2026-12-26', 90, 2), mode: 'free' });
    expect(free.daily).toBeNull();
    expect(canDaily(free, '2026-12-26')).toBe(true);
    expect(free.month.points).toBe(0);
    expect(free.streak).toBe(0);
    expect(free.readings).toBe(1);
    expect(free.hitHits).toBe(2);
    expect(free.tiers[0]).toBe(1);
    expect(hitRate(free)).toBeCloseTo(2 / 3, 10);
    expect(hitRate(base)).toBeNull();
  });

  it('merge keeps the newer day and the larger counters', () => {
    const a = applyDaily(createSave('aaaaaaaa', '2026-12-20'), '2026-12-20', readingOn('2026-12-20', 90, 3));
    let b = createSave('bbbbbbbb', '2026-12-10');
    b = applyFree(b, { ...readingOn('2026-12-21', 40, 0), mode: 'free' });
    b = applyDaily(b, '2026-12-22', readingOn('2026-12-22', 30, 0));
    const merged = mergeSaves(a, b);
    expect(merged.daily?.date).toBe('2026-12-22');
    expect(merged.streak).toBe(1);
    expect(merged.month.points).toBe(30);
    expect(merged.readings).toBe(2);
    expect(merged.days).toBe(1);
    expect(merged.bestStreak).toBe(1);
    expect(merged.hitPicks).toBe(6);
    expect(merged.hitHits).toBe(3);
    expect(merged.seen.reduce((x, y) => x + y, 0)).toBe(6);
    // Symmetric in the monotonic fields.
    const back = mergeSaves(b, a);
    expect(back.readings).toBe(merged.readings);
    expect(back.seen).toEqual(merged.seen);
    expect(back.daily).toEqual(merged.daily);
  });

  it('parses damaged data without throwing away what is intact', () => {
    expect(parseSave(null)).toBeNull();
    expect(parseSave([])).toBeNull();
    expect(parseSave('x')).toBeNull();
    expect(parseSave({ v: 1 })).toBeNull();
    expect(parseSaveText('{not json')).toBeNull();
    expect(parseSaveText('')).toBeNull();
    const repaired = parseSave({
      seed: SEED,
      streak: 'lots',
      days: -3,
      seen: [1, 'x', 2],
      tiers: null,
      daily: { date: 'nope' },
      muted: 1,
    });
    expect(repaired).not.toBeNull();
    expect(repaired!.streak).toBe(0);
    expect(repaired!.days).toBe(0);
    expect(repaired!.seen).toEqual([1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(repaired!.daily).toBeNull();
    expect(repaired!.muted).toBe(false);
    const good = applyDaily(createSave(SEED, '2026-12-26'), '2026-12-26', readingOn('2026-12-26', 70));
    expect(parseSaveText(serialiseSave(good))).toEqual(good);
  });

  it('the record stays well inside the cloud value limit even after years of play', () => {
    let save = createSave(SEED, '2026-01-01');
    for (let day = 0; day < 3000; day++) {
      const key = shift('2026-01-01', day);
      save = applyDaily(save, key, readingOn(key, 100, 3));
      for (let f = 0; f < 5; f++) save = applyFree(save, { ...readingOn(key, 50, 1), mode: 'free' });
    }
    save = { ...save, seed: 'ffffffff', created: '2026-01-01' };
    const text = serialiseSave(save);
    expect(save.readings).toBe(18000);
    expect(utf8Length(text)).toBeLessThan(SAVE_BYTE_BUDGET);
    expect(new TextEncoder().encode(text).length).toBe(utf8Length(text));
  });

  it('utf8Length counts multibyte characters correctly', () => {
    expect(utf8Length('abc')).toBe(3);
    expect(utf8Length('中')).toBe(3);
    expect(utf8Length('😀')).toBe(4);
    expect(utf8Length('')).toBe(0);
    expect(utf8Length('a中b')).toBe(5);
  });

  it('streakState classifies the day', () => {
    expect(streakState(null, '2026-12-26')).toBe('due');
    expect(streakState('2026-12-26', '2026-12-26')).toBe('played');
    expect(streakState('2026-12-25', '2026-12-26')).toBe('due');
    expect(streakState('2026-12-24', '2026-12-26')).toBe('broken');
  });
});

function shift(key: string, n: number): string {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d + n));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

export type { SaveState };
