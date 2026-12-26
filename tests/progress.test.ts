import { describe, expect, it } from 'vitest';
import {
  createSave,
  LOCAL_KEY,
  Progress,
  makeDeal,
  randomSeed,
  readFortune,
  serialiseSave,
  summaryOf,
  type LocalKv,
  type RemoteKv,
} from '../src/core/index';
import { manualTimers } from './timers';

function memoryLocal(): LocalKv & { dump(): Map<string, string> } {
  const map = new Map<string, string>();
  return {
    get: (key) => map.get(key) ?? null,
    set: (key, value) => void map.set(key, value),
    dump: () => map,
  };
}

function fakeRemote(initial: string | null = null) {
  let stored = initial;
  const calls: string[] = [];
  let failNext = 0;
  let failNextRead = 0;
  return {
    remote: {
      load: async () => {
        calls.push('load');
        if (failNextRead > 0) {
          failNextRead -= 1;
          throw new Error('offline');
        }
        return stored;
      },
      store: async (value: string) => {
        calls.push('store');
        if (failNext > 0) {
          failNext -= 1;
          throw new Error('rate limited');
        }
        stored = value;
      },
    } satisfies RemoteKv,
    calls,
    failTimes: (n: number): void => {
      failNext = n;
    },
    failReads: (n: number): void => {
      failNextRead = n;
    },
    stored: (): string | null => stored,
  };
}

const SEED_A = '11111111';
const SEED_B = '22222222';

describe('progress: local-first persistence', () => {
  it('starts fresh, persists locally and survives a restart', async () => {
    const local = memoryLocal();
    const t = manualTimers();
    const progress = new Progress({
      local,
      remote: null,
      now: () => '2026-12-26',
      seed: () => SEED_A,
      timers: t.timers,
    });
    expect(await progress.hydrate()).toBe('fresh');
    progress.setMuted(true);
    const again = new Progress({ local, remote: null, now: () => '2026-12-26', timers: t.timers });
    expect(await again.hydrate()).toBe('local');
    expect(again.current.seed).toBe(SEED_A);
    expect(again.current.muted).toBe(true);
    expect(t.delays).toEqual([]);
  });

  it('works with no storage at all (private mode) without throwing', async () => {
    const progress = new Progress({ local: null, remote: null, now: () => '2026-12-26', seed: () => SEED_A });
    expect(await progress.hydrate()).toBe('fresh');
    expect(() => progress.setMuted(true)).not.toThrow();
    expect(progress.current.muted).toBe(true);
  });

  it('a throwing local store does not break updates', () => {
    const local: LocalKv = {
      get: () => {
        throw new Error('denied');
      },
      set: () => {
        throw new Error('quota');
      },
    };
    const progress = new Progress({ local, remote: null, now: () => '2026-12-26', seed: () => SEED_A });
    expect(progress.current.seed).toBe(SEED_A);
    expect(() => progress.setMuted(true)).not.toThrow();
  });

  it('randomSeed yields eight hex characters and varies', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const seed = randomSeed();
      expect(seed).toMatch(/^[0-9a-f]{8}$/);
      seen.add(seed);
    }
    expect(seen.size).toBe(200);
  });
});

describe('progress: cloud mirror', () => {
  const OPEN = (remote: RemoteKv | null, local: LocalKv | null) => {
    const t = manualTimers();
    const progress = new Progress({
      local,
      remote,
      now: () => '2026-12-26',
      seed: () => SEED_A,
      timers: t.timers,
    });
    return { t, progress };
  };

  it('a brand-new player with an empty cloud spends no write on an empty save', async () => {
    const { remote, calls } = fakeRemote(null);
    const { t, progress } = OPEN(remote, memoryLocal());
    expect(await progress.hydrate()).toBe('fresh');
    expect(calls).toEqual(['load']);
    // The first real change is what goes up.
    await t.advance(5000);
    expect(calls).toEqual(['load']);
    progress.setMuted(true);
    await t.advance(400);
    expect(calls).toEqual(['load', 'store']);
  });

  it('an empty cloud receives a record that already exists on the device', async () => {
    const local = memoryLocal();
    const first = OPEN(null, local).progress;
    first.setMuted(true);
    expect(local.dump().size).toBe(1);

    const { remote, calls } = fakeRemote(null);
    const { t, progress } = OPEN(remote, local);
    expect(await progress.hydrate()).toBe('local');
    expect(calls).toEqual(['load']);
    expect(t.delays).toEqual([400]);
    await t.advance(400);
    expect(calls).toEqual(['load', 'store']);
    expect(progress.remoteWrites).toBe(1);
  });

  it('ten rapid changes cost one cloud write', async () => {
    const t = manualTimers();
    const { remote, calls } = fakeRemote(null);
    const progress = new Progress({
      local: memoryLocal(),
      remote,
      now: () => '2026-12-26',
      seed: () => SEED_A,
      timers: t.timers,
    });
    await progress.hydrate();
    for (let i = 0; i < 10; i++) progress.update((save) => ({ ...save, readings: i }));
    expect(t.pending).toBe(1);
    expect(calls.filter((c) => c === 'store')).toHaveLength(0);
    t.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.filter((c) => c === 'store')).toHaveLength(1);
    expect(progress.remoteWrites).toBe(1);
  });

  it('merges a newer cloud record and writes the merged copy back', async () => {
    const local = memoryLocal();
    // An existing local save, as after an earlier session on this device: one daily reading done.
    const earlier = new Progress({ local, remote: null, now: () => '2026-12-24', seed: () => SEED_A });
    earlier.recordDaily('2026-12-24', {
      ...summaryOf(readFortune(makeDeal('2026-12-24', SEED_A, 'daily'), 'mood', [3, 6, 8])),
    });
    const cloudSave = {
      v: 1,
      seed: SEED_B,
      created: '2026-01-01',
      daily: { date: '2026-12-25', wish: 'mood', picks: [0, 1, 2], nonce: 0 },
      streak: 7,
      bestStreak: 7,
      days: 20,
      month: { key: '2026-12', points: 900 },
      bestMonth: 0,
      seen: [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      tiers: [1, 2, 3, 4, 5],
      readings: 15,
      hitPicks: 45,
      hitHits: 11,
      muted: false,
    };
    const fake = fakeRemote(JSON.stringify(cloudSave));
    const { remote, calls } = fake;
    const progress = new Progress({
      local,
      remote,
      now: () => '2026-12-26',
      seed: () => SEED_A,
      timers: manualTimers().timers,
    });
    expect(await progress.hydrate()).toBe('merged');
    expect(progress.current.streak).toBe(7);
    expect(progress.current.seed).toBe(SEED_B);
    expect(progress.current.readings).toBe(15);
    expect(progress.current.days).toBe(20);
    expect(local.dump().get(LOCAL_KEY)).toContain(SEED_B);
    await progress.flushRemote();
    // Counters take the larger side, but the cloud lacked the cards this device had seen,
    // so the merged record is newer than the cloud copy and goes back up.
    expect(calls).toEqual(['load', 'store']);
    const stored = JSON.parse(fake.stored() ?? '{}');
    expect(stored.readings).toBe(15);
    expect(stored.seed).toBe(SEED_B);
    expect(stored.seen.reduce((a: number, b: number) => a + b, 0)).toBeGreaterThan(3);
  });

  it('a cloud-only record is adopted when there is nothing local', async () => {
    const local = memoryLocal();
    const { remote } = fakeRemote(JSON.stringify({ seed: SEED_B, created: '2026-01-01', days: 5 }));
    const progress = new Progress({
      local,
      remote,
      now: () => '2026-12-26',
      seed: () => SEED_A,
      timers: manualTimers().timers,
    });
    expect(await progress.hydrate()).toBe('cloud');
    expect(progress.current.days).toBe(5);
    expect(progress.current.seed).toBe(SEED_B);
    expect(local.dump().get(LOCAL_KEY)).toContain(SEED_B);
  });

  it('a cloud that cannot be read is not written to until a read succeeds', async () => {
    const t = manualTimers();
    const fake = fakeRemote(null);
    fake.failReads(1);
    const progress = new Progress({
      local: memoryLocal(),
      remote: fake.remote,
      now: () => '2026-12-26',
      seed: () => SEED_A,
      timers: t.timers,
    });
    expect(await progress.hydrate()).toBe('unavailable');
    progress.setMuted(true);
    expect(progress.hasPendingRemoteWrite).toBe(false);
    expect(t.pending).toBe(0);
    expect(fake.calls).toEqual(['load']);
    // The read goes through later: the local copy is now known to be the fuller one, and goes up once.
    // (Still reported as a fresh start: there was no save on this device when the session began.)
    expect(await progress.hydrate()).toBe('fresh');
    await progress.flushRemote();
    expect(fake.calls).toEqual(['load', 'load', 'store']);
    expect(JSON.parse(fake.stored() ?? '{}').muted).toBe(true);
  });

  it('adopts a backend that arrives after first paint, and keeps it', async () => {
    const t = manualTimers();
    const progress = new Progress({
      local: memoryLocal(),
      remote: null,
      now: () => '2026-12-26',
      seed: () => SEED_A,
      timers: t.timers,
    });
    expect(await progress.hydrate()).toBe('fresh');
    const fake = fakeRemote(JSON.stringify({ seed: SEED_B, created: '2026-01-01', days: 9 }));
    progress.attachRemote(fake.remote);
    expect(await progress.hydrate()).toBe('cloud');
    expect(progress.current.days).toBe(9);
    progress.attachRemote(fakeRemote(null).remote);
    progress.setMuted(true);
    await progress.flushRemote();
    expect(fake.calls).toEqual(['load', 'store']);
  });

  it('a save from an earlier month opens on the new month at zero points', () => {
    const local = memoryLocal();
    const november = serialiseSave({
      ...createSave(SEED_A, '2026-11-30'),
      month: { key: '2026-11', points: 900 },
    });
    local.set(LOCAL_KEY, november);
    const progress = new Progress({ local, remote: null, now: () => '2026-12-26' });
    expect(progress.current.month).toEqual({ key: '2026-12', points: 0 });
    expect(progress.current.bestMonth).toBe(900);
  });

  it('a failing cloud read is reported, not thrown', async () => {
    const remote: RemoteKv = {
      load: async () => {
        throw new Error('offline');
      },
      store: async () => void 0,
    };
    const progress = new Progress({
      local: memoryLocal(),
      remote,
      now: () => '2026-12-26',
      seed: () => SEED_A,
    });
    expect(await progress.hydrate()).toBe('unavailable');
    expect(progress.remoteFailures).toBe(1);
    expect(progress.current.seed).toBe(SEED_A);
  });

  it('a failing cloud write backs off 1s, 2s, 4s and then waits for the next change', async () => {
    const t = manualTimers();
    const fake = fakeRemote(null);
    const { remote, calls } = fake;
    const progress = new Progress({
      local: memoryLocal(),
      remote,
      now: () => '2026-12-26',
      seed: () => SEED_A,
      timers: t.timers,
    });
    await progress.hydrate();
    // The first write is a real change; an empty new record is not pushed on its own.
    progress.setMuted(true);
    fake.failTimes(4);
    for (let round = 0; round < 4; round++) {
      t.run();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    // First attempt (400 ms) plus three retries.
    expect(t.delays).toEqual([400, 1000, 2000, 4000]);
    expect(calls.filter((c) => c === 'store')).toHaveLength(4);
    expect(progress.remoteFailures).toBe(4);
    expect(progress.hasPendingRemoteWrite).toBe(true);
    expect(t.pending).toBe(0);
    // The next change starts a fresh cycle and this time it goes through.
    progress.setMuted(true);
    t.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.filter((c) => c === 'store')).toHaveLength(5);
    expect(progress.hasPendingRemoteWrite).toBe(false);
    expect(JSON.parse(fake.stored() ?? '{}').muted).toBe(true);
  });
});

describe('progress: the daily lock end to end', () => {
  it('locks, records the board points, and reopens the next day', async () => {
    const t = manualTimers();
    const local = memoryLocal();
    const { remote, calls } = fakeRemote(null);
    let today = '2026-12-26';
    const progress = new Progress({ local, remote, now: () => today, seed: () => SEED_A, timers: t.timers });
    await progress.hydrate();
    const deal = makeDeal(today, progress.current.seed, 'daily');
    const reading = readFortune(deal, 'travel', [1, 4, 9]);
    expect(progress.canDaily()).toBe(true);
    progress.recordDaily(today, summaryOf(reading));
    expect(progress.canDaily()).toBe(false);
    expect(progress.current.month.points).toBe(reading.score);
    expect(progress.current.streak).toBe(1);
    expect(progress.todaysDaily()).toEqual({ date: today, wish: 'travel', picks: [1, 4, 9], nonce: 0 });
    expect(() => progress.recordDaily(today, summaryOf(reading))).toThrow();
    today = '2026-12-27';
    expect(progress.canDaily()).toBe(true);
    // Across the whole flow: one read at startup, and exactly one coalesced write.
    t.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(['load', 'store']);
  });
});
