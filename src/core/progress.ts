/**
 * Where the save lives: local storage first, mirrored to the cloud copy when there is one.
 *
 * The platform rate-limits cloud storage and ranks together, so the write path is deliberately
 * lazy: every mutation is written locally at once, and a single coalesced cloud write follows a
 * short delay later — many taps in a row still cost one request. A failed cloud write backs off
 * and retries a few times, then gives up until the next change. Nothing in here ever throws at
 * the caller; a broken or missing backend just leaves the local copy in charge.
 */

import {
  applyDaily,
  applyFree,
  canDaily,
  createSave,
  mergeSaves,
  parseSaveText,
  rollMonth,
  SAVE_BYTE_BUDGET,
  serialiseSave,
  todaysDaily,
  utf8Length,
  type ReadingSummary,
  type SaveState,
} from './save';

export interface LocalKv {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** A thin cloud KV: `load` resolves to the stored text or `null`; `store` rejects on failure. */
export interface RemoteKv {
  load(): Promise<string | null>;
  store(value: string): Promise<void>;
}

/**
 * Storage key, shared by the local copy and the cloud copy. The platform only accepts
 * `[a-zA-Z0-9_-]{1,128}` for cloud keys, so no dots.
 */
export const LOCAL_KEY = 'pf_save_v1';
/** Coalescing window before the cloud copy is written. */
export const REMOTE_DELAY_MS = 400;
/** Backoff after a failed cloud write: 1 s, 2 s, 4 s. */
const REMOTE_RETRY_BASE_MS = 1000;
const REMOTE_RETRY_LIMIT = 3;

export type CryptoLike = Pick<Crypto, 'getRandomValues'>;

/** Eight hex characters from the platform CSPRNG — the anonymous per-device seed. */
export function randomSeed(crypto: CryptoLike = globalThis.crypto): string {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return (buffer[0] ?? 0).toString(16).padStart(8, '0');
}

export type HydrateSource = 'local' | 'cloud' | 'fresh' | 'merged' | 'unavailable';

export interface ProgressOptions {
  local: LocalKv | null;
  remote: RemoteKv | null;
  /** Today as `YYYY-MM-DD` in the device's zone. */
  now: () => string;
  seed?: () => string;
  /** Injectable for tests; defaults to the platform timers. */
  timers?: { setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (handle: unknown) => void };
}

export class Progress {
  private state: SaveState;
  private hadLocal: boolean;
  private remote: RemoteKv | null;
  /**
   * A cloud read has succeeded this session. Until then nothing is written: a copy that could
   * not be read might be the newer one, and overwriting it blind would lose another device's day.
   */
  private remoteReady = false;
  /** Something changed in this session, so the record may be ahead of whatever the cloud holds. */
  private touched = false;
  private timer: unknown = null;
  private pending = false;
  private flushing = false;
  private retries = 0;
  /** Diagnostics: how many cloud calls failed. Never surfaced to the player. */
  remoteFailures = 0;
  remoteWrites = 0;

  private readonly timers: NonNullable<ProgressOptions['timers']>;

  constructor(private readonly options: ProgressOptions) {
    this.timers = options.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    this.remote = options.remote;
    const text = options.local ? safeGet(options.local, LOCAL_KEY) : null;
    const parsed = parseSaveText(text);
    this.hadLocal = parsed !== null;
    const today = options.now();
    // A save last touched in an earlier month starts the new one at zero points.
    this.state = rollMonth(parsed ?? createSave(options.seed ? options.seed() : randomSeed(), today), today);
  }

  get current(): SaveState {
    return this.state;
  }

  get today(): string {
    return this.options.now();
  }

  canDaily(): boolean {
    return canDaily(this.state, this.today);
  }

  todaysDaily(): SaveState['daily'] {
    return todaysDaily(this.state, this.today);
  }

  /**
   * Adds a cloud backend. The SDK loads a moment after first paint, so this can arrive late;
   * a backend that is already set is never replaced.
   */
  attachRemote(remote: RemoteKv | null): void {
    if (this.remote === null) this.remote = remote;
  }

  /**
   * Reads the cloud copy and merges it with the local record. Called once at startup — the only
   * unconditional remote read in the game — and again only if that first read failed. Calling it
   * after a success is harmless (the merge is idempotent) but costs a request.
   */
  async hydrate(): Promise<HydrateSource> {
    const remote = this.remote;
    if (!remote) return this.hadLocal ? 'local' : 'fresh';
    this.remoteReady = false;
    let text: string | null;
    try {
      text = await remote.load();
    } catch {
      this.remoteFailures += 1;
      return 'unavailable';
    }
    this.remoteReady = true;
    if (text === null) {
      // Nothing in the cloud yet. A record that was on this device, or one changed here since
      // (possibly while the read was failing), is the newer copy and goes up; a record created
      // this very moment waits for its first change rather than spending a request on an empty save.
      if (this.hadLocal || this.touched) this.schedule();
      return this.hadLocal ? 'local' : 'fresh';
    }
    const cloud = parseSaveText(text);
    if (cloud === null) {
      this.schedule();
      return 'local';
    }
    if (!this.hadLocal) {
      this.state = rollMonth(cloud, this.today);
      this.persistLocal();
      return 'cloud';
    }
    const merged = rollMonth(mergeSaves(this.state, cloud), this.today);
    const changed = serialiseSave(merged) !== serialiseSave(this.state);
    const cloudStale = serialiseSave(merged) !== text;
    this.state = merged;
    if (changed) this.persistLocal();
    if (cloudStale) this.schedule();
    return 'merged';
  }

  /** Applies a change, persists it locally at once and queues one coalesced cloud write. */
  update(mutator: (save: SaveState) => SaveState): SaveState {
    this.state = mutator(this.state);
    this.touched = true;
    this.persistLocal();
    this.schedule();
    return this.state;
  }

  recordDaily(today: string, reading: ReadingSummary): SaveState {
    return this.update((save) => applyDaily(save, today, reading));
  }

  recordFree(reading: ReadingSummary): SaveState {
    return this.update((save) => applyFree(save, reading));
  }

  setMuted(muted: boolean): void {
    this.update((save) => ({ ...save, muted }));
  }

  /** A write that is waiting on its coalescing delay. */
  get hasPendingRemoteWrite(): boolean {
    return this.pending;
  }

  /** Runs the queued cloud write now (also what the timer calls). Resolves when it settles. */
  async flushRemote(): Promise<boolean> {
    const remote = this.remote;
    if (!remote || this.flushing) return false;
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer);
      this.timer = null;
    }
    this.flushing = true;
    let ok = false;
    try {
      while (this.pending) {
        this.pending = false;
        const payload = serialiseSave(this.state);
        if (utf8Length(payload) > SAVE_BYTE_BUDGET) break;
        try {
          await remote.store(payload);
          this.remoteWrites += 1;
          this.retries = 0;
          ok = true;
        } catch {
          this.remoteFailures += 1;
          this.pending = true;
          break;
        }
      }
    } finally {
      this.flushing = false;
    }
    if (this.pending) this.scheduleBackoff();
    return ok;
  }

  private scheduleBackoff(): void {
    if (this.retries >= REMOTE_RETRY_LIMIT || this.timer !== null) return;
    const delay = REMOTE_RETRY_BASE_MS * 2 ** this.retries;
    this.retries += 1;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.flushRemote();
    }, delay);
  }

  private schedule(): void {
    if (!this.remote || !this.remoteReady) return;
    this.pending = true;
    if (this.timer !== null) return;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.flushRemote();
    }, REMOTE_DELAY_MS);
  }

  private persistLocal(): void {
    if (!this.options.local) return;
    try {
      this.options.local.set(LOCAL_KEY, serialiseSave(this.state));
    } catch {
      // Quota or privacy mode: the in-memory copy stays authoritative for this session.
    }
  }
}

function safeGet(local: LocalKv, key: string): string | null {
  try {
    return local.get(key);
  } catch {
    return null;
  }
}
