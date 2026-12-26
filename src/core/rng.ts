/**
 * Seeded randomness. Every fortune is a pure function of a few inputs, so the whole game rides on
 * one small deterministic generator: the same parts always fold into the same stream, on every
 * device, which is what lets a daily result be locked and a shared result be re-derived.
 */

export interface Rng {
  /** Next float in `[0, 1)` with 32 bits of resolution. */
  next(): number;
  /** Uniform integer in `[0, n)` — rejection sampled, so no modulo bias at any `n`. */
  int(n: number): number;
  /** Uniform member of a non-empty array. */
  pick<T>(items: readonly T[]): T;
  /** Fisher–Yates: a shuffled copy, the input is left alone. */
  shuffle<T>(items: readonly T[]): T[];
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const RANGE = 4294967296;

/** FNV-1a over the UTF-16 code units of `text`, starting from `seed`. Unsigned 32-bit. */
export function fnv1a(text: string, seed: number = FNV_OFFSET): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}

/**
 * Folds any number of seed parts into one 32-bit seed. Parts are separated by a NUL so that
 * `['ab', 'c']` and `['a', 'bc']` never collide, and order matters.
 */
export function mixSeed(...parts: (string | number)[]): number {
  let h = FNV_OFFSET;
  for (const part of parts) h = fnv1a(`${part}\u0000`, h);
  return h >>> 0;
}

/** mulberry32: small, fast, and good enough that a million draws look uniform (tested). */
export function mulberry32(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / RANGE;
  };
  return {
    next,
    int(n: number): number {
      if (!Number.isInteger(n) || n <= 0 || n > RANGE) throw new RangeError(`rng.int: bad bound ${n}`);
      const limit = Math.floor(RANGE / n) * n;
      // Rejection sampling: draws at or above the limit would favour the low remainders.
      for (;;) {
        const draw = Math.floor(next() * RANGE);
        if (draw < limit) return draw % n;
      }
    },
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) throw new RangeError('rng.pick: empty array');
      return items[this.int(items.length)] as T;
    },
    shuffle<T>(items: readonly T[]): T[] {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = this.int(i + 1);
        const a = out[i] as T;
        out[i] = out[j] as T;
        out[j] = a;
      }
      return out;
    },
  };
}

/** A stream seeded from the given parts (see {@link mixSeed}). */
export function makeRng(...parts: (string | number)[]): Rng {
  return mulberry32(mixSeed(...parts));
}
