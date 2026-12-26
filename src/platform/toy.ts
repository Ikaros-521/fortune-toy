/**
 * The platform layer: everything that talks to the Toy SDK, plus the plain-web fallbacks used
 * outside it. Two rules govern this file.
 *
 * Nothing here may throw at the caller. The game must play the same with no SDK, a half-loaded
 * SDK, a guest, an exhausted quota or a host that rejects a call.
 *
 * Every call is deliberate. The platform meters storage and rank requests per Toy and per player,
 * so the game makes exactly one cloud read at startup, and one cloud write plus at most two rank
 * submissions per daily reveal — never anything per tap. Boards are read only when the player
 * opens them, and again only when the player asks for a refresh.
 */

import { LOCAL_KEY, type RemoteKv } from '../core/progress';
import type { ContainerState, RankPeriod, RankRow, ToySdk } from './types';

/** The official SDK script. It is the only external URL in the package. */
export const SDK_URL = 'https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js';

/** The publish console's preview pages: the SDK refuses almost every ability there. */
const PREVIEW_PATH = /^\/toy\/preview(?:\/|$)/;
/** A published package lives under `/toy/<slug>/`. */
const TOY_PATH = /^\/toy(?:\/|$)/;

/** Cloud storage keys, as the SDK validates them. Kept in sync by a test against `LOCAL_KEY`. */
export const CLOUD_KEY_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export interface PageContext {
  pathname: string;
  /** Whether the page is running inside any iframe. */
  framed: boolean;
}

export function isPreviewPage(pathname: string): boolean {
  return PREVIEW_PATH.test(pathname);
}

/**
 * Whether to pull the SDK in at all. A published package is always framed by the host page, so
 * "framed" alone is the honest signal; the `/toy/` path covers the unframed dev harness. Preview
 * pages are excluded because the platform rejects writes there and the web fallbacks behave better.
 */
export function shouldLoadSdk(page: PageContext): boolean {
  if (isPreviewPage(page.pathname)) return false;
  return page.framed || TOY_PATH.test(page.pathname);
}

/**
 * Injects the SDK script and resolves with `window.toy` once it is there, or `null` if it never
 * arrives. Never rejects.
 */
export function loadSdk(
  doc: Document,
  win: { toy?: ToySdk },
  timeoutMs = 4000,
  pollMs = 50,
): Promise<ToySdk | null> {
  if (win.toy) return Promise.resolve(win.toy);
  return new Promise((resolve) => {
    // Both timers only ever fire after the current script has finished, by which time `finish`
    // below exists; a script that fails to inject at all settles synchronously and clears them.
    const poll = setInterval(() => {
      if (win.toy) finish(win.toy);
    }, pollMs);
    const guard = setTimeout(() => finish(win.toy ?? null), timeoutMs);
    let settled = false;
    const finish = (sdk: ToySdk | null): void => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(guard);
      resolve(sdk);
    };
    try {
      const script = doc.createElement('script');
      script.src = SDK_URL;
      script.async = true;
      script.addEventListener('error', () => finish(null));
      (doc.head ?? doc.documentElement).appendChild(script);
    } catch {
      finish(null);
    }
  });
}

export type Failure =
  'timeout' | 'unsupported' | 'denied' | 'not_logged_in' | 'rate_limited' | 'invalid' | 'network' | 'unknown';

export type Outcome<T> = { ok: true; value: T } | { ok: false; reason: Failure };

/** The platform's rate-limit code, reported on the error object by the SDK. */
export const RATE_LIMITED_CODE = 307044;

/** Maps anything a call threw to one of the failure kinds the UI cares about. */
export function classify(error: unknown): Failure {
  const e = (error ?? {}) as { type?: unknown; code?: unknown; message?: unknown };
  const type = typeof e.type === 'string' ? e.type : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (type === 'timeout') return 'timeout';
  if (type === 'unsupported') return 'unsupported';
  if (type === 'user_denied') return 'denied';
  if (type === 'not_logged_in') return 'not_logged_in';
  if (type === 'invalid_param') return 'invalid';
  if (e.code === RATE_LIMITED_CODE || message.includes(String(RATE_LIMITED_CODE))) return 'rate_limited';
  if (type === 'http_error' || type === 'network_error') return 'network';
  return 'unknown';
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface PlatformOptions {
  timers?: Timers;
  readMs?: number;
  writeMs?: number;
  actionMs?: number;
  submitMs?: number;
  gapMs?: number;
}

/**
 * How long each kind of call may take before the game stops waiting. Reads are short — a stalled
 * read must not hold the first screen. Saving and submitting involve dialogs the player may look at
 * for a while, so they get much longer leashes.
 */
export const LIMITS = { readMs: 6000, writeMs: 8000, actionMs: 30000, submitMs: 30000, gapMs: 300 } as const;

export type BoardId = 1 | 2;

export const BOARD_MONTH: BoardId = 1;
export const BOARD_STREAK: BoardId = 2;
export const RANK_LIMIT = 20;

export interface BoardSnapshot {
  rows: RankRow[];
  /** Participants, or `null` when the host could only return the list. */
  total: number | null;
}

export interface MyRank {
  ranked: boolean;
  rank: number;
  score: number;
}

const defaultTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
const fail = <T>(reason: Failure): Outcome<T> => ({ ok: false, reason });

/** Rank rows come from the host; keep only well-formed entries so a bad row cannot break layout. */
function normaliseRows(value: unknown): RankRow[] {
  if (!Array.isArray(value)) return [];
  const rows: RankRow[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.rank !== 'number' || typeof r.score !== 'number') continue;
    rows.push({
      rank: r.rank,
      score: r.score,
      nickname: typeof r.nickname === 'string' ? r.nickname : '',
      avatar: typeof r.avatar === 'string' ? r.avatar : '',
      scoreNote: typeof r.scoreNote === 'string' ? r.scoreNote : '',
    });
  }
  return rows;
}

export class ToyPlatform {
  private sdk: ToySdk | null;
  private readonly timers: Timers;
  private readonly limits: Required<PlatformOptions>;
  private appKind: boolean | null = null;
  /** Serialises rate-limited calls and spaces them out. */
  private lane: Promise<unknown> = Promise.resolve();
  /** True while a metered call is queued or in flight. */
  private laneBusy = false;
  private streakSent: number | null = null;
  /** The front-page QR code, once it has been fetched. */
  private qrCache: string | null = null;
  /** Call counters per method name — for tests and diagnostics. */
  readonly calls: Partial<Record<string, number>> = {};
  readonly failures: Partial<Record<Failure, number>> = {};

  constructor(sdk: ToySdk | null, options: PlatformOptions = {}) {
    this.sdk = sdk;
    this.timers = options.timers ?? defaultTimers;
    this.limits = {
      timers: this.timers,
      readMs: options.readMs ?? LIMITS.readMs,
      writeMs: options.writeMs ?? LIMITS.writeMs,
      actionMs: options.actionMs ?? LIMITS.actionMs,
      submitMs: options.submitMs ?? LIMITS.submitMs,
      gapMs: options.gapMs ?? LIMITS.gapMs,
    };
  }

  /** Whether the game is running inside the platform (an SDK is present). */
  get inside(): boolean {
    return this.sdk !== null;
  }

  /** Adds the SDK when it finishes loading after first paint; an existing one is never replaced. */
  attach(sdk: ToySdk | null): void {
    if (this.sdk === null) this.sdk = sdk;
  }

  /**
   * True where the link-share card exists — in the app, as the SDK's ability list reports it.
   * Resolved once per session; the share button is only shown when this is true.
   */
  async canShare(): Promise<boolean> {
    if (this.appKind === null) this.appKind = await this.support('share');
    return this.appKind;
  }

  /** The cloud copy of the save, or `null` outside the platform. */
  storage(): RemoteKv | null {
    if (this.sdk === null) return null;
    return {
      load: async () => {
        const out = await this.attempt('getCloudStorage', this.limits.readMs, () =>
          this.requireSdk().getCloudStorage([LOCAL_KEY]),
        );
        if (!out.ok) throw new Error(out.reason);
        return out.value[LOCAL_KEY] ?? null;
      },
      store: async (value: string) => {
        const out = await this.attempt('setCloudStorage', this.limits.writeMs, () =>
          this.requireSdk().setCloudStorage({ [LOCAL_KEY]: value }),
        );
        if (!out.ok) throw new Error(out.reason);
      },
    };
  }

  /** Publishes the monthly luck points (board 1, month period). */
  submitMonth(points: number, note: string): Promise<Outcome<void>> {
    return this.spaced(() =>
      this.attempt('submitScore:month', this.limits.submitMs, () =>
        this.requireSdk()
          .submitScore({ board: BOARD_MONTH, score: points, scoreNote: note })
          .then(() => undefined),
      ),
    );
  }

  /**
   * Publishes the longest streak (board 2, all-time period). The platform keeps the best score, so
   * resending an unchanged value costs quota for nothing: a value is sent once per session at most.
   */
  async submitStreak(best: number): Promise<Outcome<'sent' | 'skipped'>> {
    if (this.streakSent === best) return { ok: true, value: 'skipped' };
    this.streakSent = best;
    const out = await this.spaced(() =>
      this.attempt('submitScore:streak', this.limits.submitMs, () =>
        this.requireSdk()
          .submitScore({ board: BOARD_STREAK, score: best })
          .then(() => undefined),
      ),
    );
    return out.ok ? { ok: true, value: 'sent' } : out;
  }

  /** Top of one board with its participant count; falls back to the plain list on an old host. */
  board(board: BoardId, period: RankPeriod, limit = RANK_LIMIT): Promise<Outcome<BoardSnapshot>> {
    return this.spaced(async () => {
      if (this.sdk === null) return fail<BoardSnapshot>('unsupported');
      const info = await this.attempt('getRankInfo', this.limits.readMs, () =>
        this.requireSdk().getRankInfo({ board, period, limit }),
      );
      if (info.ok) return ok({ rows: normaliseRows(info.value?.list), total: info.value?.total ?? null });
      if (info.reason !== 'unsupported') return fail(info.reason);
      const list = await this.attempt('getRankList', this.limits.readMs, () =>
        this.requireSdk().getRankList({ board, period, limit }),
      );
      return list.ok ? ok({ rows: normaliseRows(list.value), total: null }) : fail(list.reason);
    });
  }

  myRank(board: BoardId, period: RankPeriod): Promise<Outcome<MyRank>> {
    return this.spaced(async () => {
      const out = await this.attempt('getMyRank', this.limits.readMs, () =>
        this.requireSdk().getMyRank({ board, period }),
      );
      if (!out.ok || !out.value || typeof out.value.ranked !== 'boolean') {
        return out.ok ? fail('unknown') : fail(out.reason);
      }
      return ok({
        ranked: out.value.ranked,
        rank: typeof out.value.rank === 'number' ? out.value.rank : 0,
        score: typeof out.value.score === 'number' ? out.value.score : 0,
      });
    });
  }

  /**
   * Writes the picture to the phone's album. Deliberately not probed in advance: outside the app
   * the SDK rejects `unsupported` by itself at no cost, while an app whose ability list is
   * incomplete still saves. The caller offers the image itself when the reason is `unsupported`.
   */
  saveImage(base64: string, hint: string): Promise<Outcome<void>> {
    if (this.sdk === null) return Promise.resolve(fail('unsupported'));
    return this.attempt('saveImageToAlbum', this.limits.actionMs, () =>
      this.requireSdk()
        .saveImageToAlbum({ base64Data: base64, hintMsg: hint })
        .then(() => undefined),
    );
  }

  /** Opens the platform's link-share card pointing at `path` inside this package. App only. */
  async shareLink(path: string): Promise<Outcome<void>> {
    if (!(await this.canShare())) return fail('unsupported');
    return this.attempt('share', this.limits.actionMs, () => this.requireSdk().share({ path }));
  }

  /** Shares the picture itself rather than a link. App only. */
  async sharePicture(base64: string): Promise<Outcome<void>> {
    if (!(await this.support('sharePicture'))) return fail('unsupported');
    return this.attempt('sharePicture', this.limits.actionMs, () =>
      this.requireSdk().sharePicture({ base64Data: base64 }),
    );
  }

  /**
   * A PNG data URL of the QR code for `path` (the Toy's front page by default). The front-page
   * code does not change while the game is open, so it is fetched once per session however many
   * result screens ask for it.
   */
  async qrCode(path?: string, size = 240): Promise<Outcome<string>> {
    const front = path === undefined && size === 240;
    if (front && this.qrCache !== null) return ok(this.qrCache);
    if (!(await this.support('getQrCode'))) return fail('unsupported');
    const out = await this.attempt('getQrCode', this.limits.readMs, () =>
      this.requireSdk().getQrCode({ path, size }),
    );
    if (out.ok && typeof out.value?.base64 === 'string') {
      if (front) this.qrCache = out.value.base64;
      return ok(out.value.base64);
    }
    return fail('unknown');
  }

  /**
   * Reports the container's safe-area insets through `apply`, now and on every change. Returns the
   * unsubscribe function. Where the container does not report, CSS `env()` insets remain in charge.
   */
  watchSafeArea(apply: (inset: ContainerState['safeArea']) => void): () => void {
    const sdk = this.sdk;
    if (sdk === null) return () => undefined;
    try {
      const off = sdk.onContainerChange((state) => {
        if (state && state.safeArea) apply(state.safeArea);
      });
      this.attempt('getContainerState', this.limits.readMs, () => sdk.getContainerState()).then((out) => {
        if (out.ok && out.value?.safeArea) apply(out.value.safeArea);
      });
      return () => {
        try {
          off();
        } catch {
          // Unsubscribing is best effort.
        }
      };
    } catch {
      return () => undefined;
    }
  }

  private requireSdk(): ToySdk {
    return this.sdk as ToySdk;
  }

  private async support(ability: string): Promise<boolean> {
    if (this.sdk === null) return false;
    const out = await this.attempt(`isSupport:${ability}`, this.limits.readMs, () =>
      this.requireSdk().isSupport(ability),
    );
    return out.ok && out.value === true;
  }

  /**
   * Runs metered calls one at a time, a gap apart, so a burst never hits the quota limit. The
   * first call on an idle lane leaves at once — it is what the player just tapped for.
   */
  private spaced<T>(task: () => Promise<T>): Promise<T> {
    const idle = !this.laneBusy;
    this.laneBusy = true;
    const run = this.lane
      .then(() =>
        idle
          ? undefined
          : new Promise<void>((resolve) => void this.timers.setTimeout(() => resolve(), this.limits.gapMs)),
      )
      .then(task);
    this.lane = run
      .catch(() => undefined)
      .then(() => {
        this.laneBusy = false;
      });
    return run;
  }

  private attempt<T>(name: string, ms: number, run: () => Promise<T>): Promise<Outcome<T>> {
    this.calls[name] = (this.calls[name] ?? 0) + 1;
    return new Promise<Outcome<T>>((resolve) => {
      let settled = false;
      const handle = this.timers.setTimeout(() => settle(fail('timeout')), ms);
      const settle = (out: Outcome<T>): void => {
        if (settled) return;
        settled = true;
        this.timers.clearTimeout(handle);
        if (!out.ok) this.failures[out.reason] = (this.failures[out.reason] ?? 0) + 1;
        resolve(out);
      };
      let pending: Promise<T>;
      try {
        pending = run();
      } catch (error) {
        settle(fail(classify(error)));
        return;
      }
      pending.then(
        (value) => settle(ok(value)),
        (error) => settle(fail(classify(error))),
      );
    });
  }
}
