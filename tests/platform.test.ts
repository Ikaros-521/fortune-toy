import { describe, expect, it } from 'vitest';
import { LOCAL_KEY } from '../src/core/progress';
import {
  BOARD_MONTH,
  BOARD_STREAK,
  CLOUD_KEY_PATTERN,
  SDK_URL,
  ToyPlatform,
  classify,
  loadSdk,
  shouldLoadSdk,
} from '../src/platform/toy';
import type { ToySdk } from '../src/platform/types';
import { manualTimers, settle, through } from './timers';

interface FakeScript {
  src: string;
  async: boolean;
  fire(type: string): void;
}

function fakeDocument(): { doc: Document; scripts: FakeScript[] } {
  const scripts: FakeScript[] = [];
  const doc = {
    createElement: (tag: string): FakeScript => {
      expect(tag).toBe('script');
      const listeners = new Map<string, () => void>();
      const script: FakeScript = {
        src: '',
        async: false,
        fire: (type) => {
          listeners.get(type)?.();
        },
      };
      // The real element registers listeners; the fake records them for `fire`.
      Object.assign(script, {
        addEventListener: (type: string, fn: () => void): void => {
          listeners.set(type, fn);
        },
      });
      scripts.push(script);
      return script;
    },
    head: { appendChild: (): void => undefined },
  };
  return { doc: doc as unknown as Document, scripts };
}

/** A scriptable SDK: every call is logged, and any method can be overridden to fail or hang. */
function fakeSdk() {
  const log: string[] = [];
  const overrides = new Map<string, () => unknown>();
  let active = 0;
  let peak = 0;
  const respond = (name: string, fallback: () => unknown): Promise<unknown> => {
    log.push(name);
    const run = (): unknown => (overrides.has(name) ? overrides.get(name)!() : fallback());
    let out: unknown;
    try {
      out = run();
    } catch (error) {
      return Promise.reject(error);
    }
    if (out === null) {
      // Hangs until the wrapper times out, and stays counted as in flight.
      active += 1;
      peak = Math.max(peak, active);
      return new Promise(() => undefined);
    }
    // Every call takes at least one macrotask, so two overlapping calls would show as peak 2.
    const pending =
      out instanceof Promise ? out : new Promise((resolve) => setTimeout(() => resolve(out), 0));
    active += 1;
    peak = Math.max(peak, active);
    const release = (): void => {
      active -= 1;
    };
    return pending.then(
      (value) => {
        release();
        return value;
      },
      (error) => {
        release();
        throw error;
      },
    );
  };
  const sdk = {
    isSupport: (ability: string): Promise<boolean> =>
      respond(`isSupport:${ability}`, () => true) as Promise<boolean>,
    getCloudStorage: (): Promise<Record<string, string>> =>
      respond('getCloudStorage', () => ({ [LOCAL_KEY]: '{"seed":"aaaaaaaa"}' })) as Promise<
        Record<string, string>
      >,
    setCloudStorage: (): Promise<void> => respond('setCloudStorage', () => undefined) as Promise<void>,
    submitScore: (): Promise<unknown> => respond('submitScore', () => ({ score: 1 })),
    getRankInfo: (): Promise<unknown> =>
      respond('getRankInfo', () => ({
        total: 37,
        list: [{ rank: 1, score: 900, nickname: 'A', avatar: '', scoreNote: '' }],
      })),
    getRankList: (): Promise<unknown> =>
      respond('getRankList', () => [{ rank: 2, score: 700, nickname: 'B', avatar: '', scoreNote: '' }]),
    getMyRank: (): Promise<unknown> => respond('getMyRank', () => ({ ranked: true, rank: 3, score: 500 })),
    saveImageToAlbum: (): Promise<unknown> => respond('saveImageToAlbum', () => ({ localPath: 'x.jpg' })),
    share: (): Promise<void> => respond('share', () => undefined) as Promise<void>,
    sharePicture: (): Promise<void> => respond('sharePicture', () => undefined) as Promise<void>,
    getQrCode: (): Promise<unknown> =>
      respond('getQrCode', () => ({ base64: 'data:image/png;base64,AAA', url: 'https://example.test/x' })),
    onContainerChange: (): (() => void) => {
      log.push('onContainerChange');
      return (): void => undefined;
    },
    getContainerState: (): Promise<unknown> =>
      respond('getContainerState', () => ({ safeArea: { top: 44, right: 0, bottom: 34, left: 0 } })),
  };
  return { sdk: sdk as unknown as ToySdk, log, overrides, peak: (): number => peak };
}

const rejected =
  (error: unknown): (() => Promise<never>) =>
  (): Promise<never> =>
    Promise.reject(error);

describe('platform: where the SDK belongs', () => {
  it('loads the SDK inside a package or any frame, but never on a preview page', () => {
    expect(shouldLoadSdk({ pathname: '/toy/pick-fortune/index.html', framed: true })).toBe(true);
    expect(shouldLoadSdk({ pathname: '/toy/pick-fortune/index.html', framed: false })).toBe(true);
    expect(shouldLoadSdk({ pathname: '/some/page.html', framed: true })).toBe(true);
    expect(shouldLoadSdk({ pathname: '/some/page.html', framed: false })).toBe(false);
    expect(shouldLoadSdk({ pathname: '/toy/preview/index.html', framed: true })).toBe(false);
    expect(shouldLoadSdk({ pathname: '/toy/preview/123/index.html', framed: true })).toBe(false);
  });

  it('the save key is a legal cloud key: the SDK rejects anything but letters, digits, _ and -', () => {
    expect(CLOUD_KEY_PATTERN.test(LOCAL_KEY)).toBe(true);
    expect(CLOUD_KEY_PATTERN.test('pf.save.v1')).toBe(false);
    expect(LOCAL_KEY.startsWith('__')).toBe(false);
  });

  it('injects the script once and resolves with window.toy when it appears', async () => {
    const { doc, scripts } = fakeDocument();
    const win: { toy?: ToySdk } = {};
    const sdk = fakeSdk().sdk;
    const pending = loadSdk(doc, win, 2000, 5);
    expect(scripts).toHaveLength(1);
    expect(scripts[0]!.src).toBe(SDK_URL);
    expect(scripts[0]!.async).toBe(true);
    win.toy = sdk;
    expect(await pending).toBe(sdk);
  });

  it('resolves null when the script fails or never shows up, and skips work when the SDK is already there', async () => {
    const failing = fakeDocument();
    const a = loadSdk(failing.doc, {}, 2000, 5);
    failing.scripts[0]!.fire('error');
    expect(await a).toBeNull();
    expect(await loadSdk(fakeDocument().doc, {}, 40, 5)).toBeNull();
    const { doc, scripts } = fakeDocument();
    const sdk = fakeSdk().sdk;
    expect(await loadSdk(doc, { toy: sdk }, 2000, 5)).toBe(sdk);
    expect(scripts).toHaveLength(0);
  });
});

describe('platform: failure classification', () => {
  it('maps SDK errors to the kinds the UI acts on', () => {
    expect(classify({ type: 'timeout' })).toBe('timeout');
    expect(classify({ type: 'unsupported' })).toBe('unsupported');
    expect(classify({ type: 'user_denied' })).toBe('denied');
    expect(classify({ type: 'not_logged_in' })).toBe('not_logged_in');
    expect(classify({ type: 'invalid_param' })).toBe('invalid');
    expect(classify({ type: 'http_error' })).toBe('network');
    expect(classify({ type: 'http_error', code: 307044 })).toBe('rate_limited');
    expect(classify(new Error('[ToySDK] 307044 请求过于频繁'))).toBe('rate_limited');
    expect(classify({ type: 'unknown' })).toBe('unknown');
    expect(classify(null)).toBe('unknown');
    expect(classify('nope')).toBe('unknown');
  });
});

describe('platform: ToyPlatform never throws', () => {
  it('outside the platform everything degrades to unsupported, and a late SDK is adopted once', async () => {
    const t = manualTimers();
    const platform = new ToyPlatform(null, { timers: t.timers, gapMs: 0 });
    expect(platform.inside).toBe(false);
    expect(platform.storage()).toBeNull();
    expect(await platform.canShare()).toBe(false);
    expect(await platform.saveImage('AAA', 'hint')).toEqual({ ok: false, reason: 'unsupported' });
    expect(await platform.shareLink('index.html')).toEqual({ ok: false, reason: 'unsupported' });
    const off = platform.watchSafeArea(() => undefined);
    expect(() => off()).not.toThrow();
    const fake = fakeSdk();
    platform.attach(fake.sdk);
    platform.attach(fakeSdk().sdk);
    expect(platform.inside).toBe(true);
    expect(await (await platform.storage())!.load()).toContain('aaaaaaaa');
    expect(fake.log).toEqual(['getCloudStorage']);
  });

  it('the cloud copy is read with exactly the save key and written back under it', async () => {
    const t = manualTimers();
    const fake = fakeSdk();
    let written: Record<string, string> | null = null;
    fake.overrides.set('getCloudStorage', () => ({}));
    const sdk = fake.sdk as unknown as ToySdk & {
      setCloudStorage: (items: Record<string, string>) => Promise<void>;
    };
    sdk.setCloudStorage = async (items): Promise<void> => {
      written = items;
    };
    const platform = new ToyPlatform(sdk, { timers: t.timers });
    const remote = platform.storage()!;
    expect(await remote.load()).toBeNull();
    await remote.store('{"seed":"bbbbbbbb"}');
    expect(written).toEqual({ [LOCAL_KEY]: '{"seed":"bbbbbbbb"}' });
    expect(Object.keys(written!)).toEqual([LOCAL_KEY]);
    // A failed read surfaces as a rejection carrying the kind, for the save layer to count.
    fake.overrides.set('getCloudStorage', rejected({ type: 'not_logged_in' }));
    await expect(remote.load()).rejects.toThrow('not_logged_in');
  });

  it('reads a board through getRankInfo and falls back to getRankList only on an old host', async () => {
    const t = manualTimers();
    const fake = fakeSdk();
    const platform = new ToyPlatform(fake.sdk, { timers: t.timers });
    const board = platform.board(BOARD_MONTH, 'month');
    await through(t);
    const snapshot = await board;
    expect(snapshot).toEqual({
      ok: true,
      value: { total: 37, rows: [{ rank: 1, score: 900, nickname: 'A', avatar: '', scoreNote: '' }] },
    });
    expect(fake.log).toEqual(['getRankInfo']);

    fake.overrides.set('getRankInfo', rejected({ type: 'unsupported' }));
    const old = platform.board(BOARD_MONTH, 'month');
    await through(t);
    expect(await old).toEqual({
      ok: true,
      value: { total: null, rows: [{ rank: 2, score: 700, nickname: 'B', avatar: '', scoreNote: '' }] },
    });

    // Any other failure is reported as is, without a second request.
    fake.overrides.set('getRankInfo', rejected({ type: 'not_logged_in' }));
    const denied = platform.board(BOARD_STREAK, 'all');
    await through(t);
    expect(await denied).toEqual({ ok: false, reason: 'not_logged_in' });
    expect(fake.log.filter((name) => name === 'getRankList')).toHaveLength(1);

    // Malformed rows are dropped rather than rendered.
    fake.overrides.set('getRankInfo', () => ({
      total: 2,
      list: [{ rank: 'x', score: 1 }, null, { rank: 1, score: 5 }],
    }));
    const rough = platform.board(BOARD_MONTH, 'month');
    await through(t);
    expect(await rough).toEqual({
      ok: true,
      value: { total: 2, rows: [{ rank: 1, score: 5, nickname: '', avatar: '', scoreNote: '' }] },
    });
  });

  it('my rank comes back only in a usable shape', async () => {
    const t = manualTimers();
    const fake = fakeSdk();
    const platform = new ToyPlatform(fake.sdk, { timers: t.timers });
    const mine = platform.myRank(BOARD_MONTH, 'month');
    await through(t);
    expect(await mine).toEqual({ ok: true, value: { ranked: true, rank: 3, score: 500 } });
    fake.overrides.set('getMyRank', () => ({ rank: 3 }));
    const odd = platform.myRank(BOARD_MONTH, 'month');
    await through(t);
    expect(await odd).toEqual({ ok: false, reason: 'unknown' });
  });

  it('a daily reveal costs at most two submissions, and an unchanged streak is not resent', async () => {
    const t = manualTimers();
    const fake = fakeSdk();
    const platform = new ToyPlatform(fake.sdk, { timers: t.timers });
    const month = platform.submitMonth(240, '大吉 2 次');
    await through(t);
    expect(await month).toEqual({ ok: true, value: undefined });
    const first = platform.submitStreak(5);
    await through(t);
    expect(await first).toEqual({ ok: true, value: 'sent' });
    // Same streak the next day's reveal: nothing goes out.
    expect(await platform.submitStreak(5)).toEqual({ ok: true, value: 'skipped' });
    const longer = platform.submitStreak(6);
    await through(t);
    expect(await longer).toEqual({ ok: true, value: 'sent' });
    expect(fake.log).toEqual(['submitScore', 'submitScore', 'submitScore']);
  });

  it('album saving goes straight to the SDK, and sharing is gated by isSupport', async () => {
    const t = manualTimers();
    const fake = fakeSdk();
    const platform = new ToyPlatform(fake.sdk, { timers: t.timers });
    const saved = platform.saveImage('data:image/jpeg;base64,AAA', '保存运势图片');
    await settle();
    expect(await saved).toEqual({ ok: true, value: undefined });
    expect(await platform.canShare()).toBe(true);
    fake.overrides.set('share', rejected({ type: 'user_denied' }));
    const shared = platform.shareLink('index.html?r=1.x');
    await settle();
    expect(await shared).toEqual({ ok: false, reason: 'denied' });
    expect(platform.failures.denied).toBe(1);
    expect(fake.log).toEqual(['saveImageToAlbum', 'isSupport:share', 'share']);

    // Outside the app the SDK itself refuses to save (no probe needed) and reports no share ability.
    const web = fakeSdk();
    web.overrides.set('saveImageToAlbum', rejected({ type: 'unsupported' }));
    web.overrides.set('isSupport:share', () => false);
    const onWeb = new ToyPlatform(web.sdk, { timers: t.timers });
    expect(await onWeb.saveImage('AAA', 'hint')).toEqual({ ok: false, reason: 'unsupported' });
    expect(await onWeb.shareLink('index.html')).toEqual({ ok: false, reason: 'unsupported' });
    expect(web.log).toEqual(['saveImageToAlbum', 'isSupport:share']);
  });

  it('the QR code is a data URL on request', async () => {
    const t = manualTimers();
    const fake = fakeSdk();
    const platform = new ToyPlatform(fake.sdk, { timers: t.timers });
    const code = platform.qrCode('index.html?r=1.x');
    await settle();
    expect(await code).toEqual({ ok: true, value: 'data:image/png;base64,AAA' });
  });

  it('turns a throwing, rejecting or hanging SDK into a plain failure', async () => {
    const t = manualTimers();
    const fake = fakeSdk();
    fake.overrides.set('submitScore', (): never => {
      throw new Error('boom');
    });
    fake.overrides.set('getRankInfo', rejected({ type: 'http_error', code: 307044 }));
    fake.overrides.set('getMyRank', () => null);
    const platform = new ToyPlatform(fake.sdk, { timers: t.timers, readMs: 1000 });
    const month = platform.submitMonth(1, '');
    await through(t);
    expect(await month).toEqual({ ok: false, reason: 'unknown' });
    const board = platform.board(BOARD_MONTH, 'month');
    await through(t);
    expect(await board).toEqual({ ok: false, reason: 'rate_limited' });
    const mine = platform.myRank(BOARD_MONTH, 'month');
    await settle(); // the lane is idle again, so the call leaves at once and its 1 s deadline starts
    expect(platform.calls.getMyRank).toBe(1);
    // Nothing has resolved yet: the hang is still inside the read deadline.
    let resolved = false;
    void mine.then(() => {
      resolved = true;
    });
    t.advance(999);
    await settle();
    expect(resolved).toBe(false);
    t.advance(1); // the deadline passes
    expect(await mine).toEqual({ ok: false, reason: 'timeout' });
    expect(platform.failures).toEqual({ unknown: 1, rate_limited: 1, timeout: 1 });
  });

  it('metered calls go out one at a time: the first at once, the rest a gap apart', async () => {
    const t = manualTimers();
    const fake = fakeSdk();
    const platform = new ToyPlatform(fake.sdk, { timers: t.timers, gapMs: 300 });
    const first = platform.board(BOARD_MONTH, 'month');
    const second = platform.board(BOARD_STREAK, 'all');
    const third = platform.myRank(BOARD_MONTH, 'month');
    await settle();
    // The lane was idle, so the first call left without waiting; the others queue behind it.
    expect(fake.log).toEqual(['getRankInfo']);
    expect(t.delays.filter((ms) => ms === 300)).toHaveLength(1);
    for (let i = 0; i < 2; i++) await through(t);
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
    expect((await third).ok).toBe(true);
    expect(fake.log).toEqual(['getRankInfo', 'getRankInfo', 'getMyRank']);
    expect(fake.peak()).toBe(1);
    expect(t.delays.filter((ms) => ms === 300)).toEqual([300, 300]);
  });

  it('safe-area insets are applied on subscription and on every container change', async () => {
    const t = manualTimers();
    const hook: { listener: ((state: unknown) => void) | null } = { listener: null };
    const seen: number[] = [];
    const sdk = {
      onContainerChange: (fn: (state: unknown) => void): (() => void) => {
        hook.listener = fn;
        return (): void => undefined;
      },
      getContainerState: async (): Promise<unknown> => ({
        safeArea: { top: 44, right: 0, bottom: 34, left: 0 },
      }),
    } as unknown as ToySdk;
    const platform = new ToyPlatform(sdk, { timers: t.timers });
    platform.watchSafeArea((inset) => seen.push(inset.top));
    await settle();
    hook.listener?.({ safeArea: { top: 20, right: 0, bottom: 0, left: 0 } });
    hook.listener?.({ changedFields: ['orientation'] });
    expect(seen).toEqual([44, 20]);
  });
});
