import { describe, expect, it } from 'vitest';
import { fnv1a, makeRng, mixSeed, mulberry32 } from '../src/core/rng';
import { chiSquare, chiSquareLimit } from './stats';

describe('rng: seeded generator', () => {
  it('is deterministic and seed-sensitive', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const c = mulberry32(43);
    const seqA = Array.from({ length: 8 }, () => a.next());
    const seqB = Array.from({ length: 8 }, () => b.next());
    const seqC = Array.from({ length: 8 }, () => c.next());
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('next() is uniform over 256 bins for several seeds (2^20 draws each)', () => {
    for (const seed of [1, 7, 0x9e3779b9, 0xffffffff]) {
      const rng = mulberry32(seed);
      const bins = new Array<number>(256).fill(0);
      for (let i = 0; i < 1 << 20; i++) bins[Math.floor(rng.next() * 256)]! += 1;
      expect(chiSquare(bins), `seed ${seed}`).toBeLessThan(chiSquareLimit(256));
    }
  });

  it('int(n) is in range and evenly spread for awkward bounds', () => {
    for (const n of [3, 7, 12]) {
      const rng = mulberry32(1234);
      const bins = new Array<number>(n).fill(0);
      const draws = 600000;
      const expected = draws / n;
      // Range is checked on every draw but asserted once after the loop: an `expect` per
      // iteration made this the slowest file in the suite without making the check any stronger.
      const outOfRange: number[] = [];
      for (let i = 0; i < draws; i++) {
        const v = rng.int(n);
        if (Number.isInteger(v) && v >= 0 && v < n) bins[v]! += 1;
        else outOfRange.push(v);
      }
      expect(outOfRange, `n=${n}`).toEqual([]);
      // A plain modulo at these bounds is biased by (2^32 mod n) / floor(2^32 / n) — about 1e-8 —
      // which 600k draws cannot see. So the 5-sigma line below checks range and gross shape;
      // the absence of bias is the rejection sampling's doing, not something this test could catch.
      expect((2 ** 32 % n) / Math.floor(2 ** 32 / n)).toBeLessThan(1e-7);
      for (const count of bins)
        expect(Math.abs(count - expected), `n=${n}`).toBeLessThan(5 * Math.sqrt(expected));
    }
    expect(() => mulberry32(5).int(0)).toThrow();
    expect(() => mulberry32(5).int(-1)).toThrow();
    expect(() => mulberry32(5).int(1.5)).toThrow();
  });

  it('shuffle is a permutation, leaves the input alone, and places items uniformly', () => {
    const rng = mulberry32(99);
    const input = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const position = Array.from({ length: 12 }, () => new Array<number>(12).fill(0));
    const runs = 240000;
    const notPermutations: number[][] = [];
    for (let r = 0; r < runs; r++) {
      const out = rng.shuffle(input);
      // Twelve distinct integers inside 0..11 are exactly a permutation of the input.
      if (
        out.length !== 12 ||
        new Set(out).size !== 12 ||
        out.some((item) => !Number.isInteger(item) || item < 0 || item > 11)
      )
        notPermutations.push(out);
      else out.forEach((item, at) => position[item]![at]!++);
    }
    // Checked on every run, asserted once here (see the test above for why).
    expect(notPermutations).toEqual([]);
    expect(input).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    for (const row of position) expect(chiSquare(row)).toBeLessThan(chiSquareLimit(12));
  });

  it('shuffle reaches every permutation of a small deck', () => {
    const rng = mulberry32(5);
    const seen = new Set<string>();
    for (let r = 0; r < 60000; r++) seen.add(rng.shuffle([0, 1, 2, 3, 4]).join(''));
    expect(seen.size).toBe(120);
  });

  it('pick returns a member and throws on empty', () => {
    const rng = mulberry32(3);
    for (let i = 0; i < 100; i++) expect(['a', 'b', 'c']).toContain(rng.pick(['a', 'b', 'c']));
    expect(() => rng.pick([])).toThrow();
  });

  it('seed folding separates parts and order', () => {
    expect(mixSeed('ab', 'c')).not.toBe(mixSeed('a', 'bc'));
    expect(mixSeed('x', 1)).not.toBe(mixSeed(1, 'x'));
    expect(mixSeed('x', 1)).toBe(mixSeed('x', 1));
    expect(mixSeed('daily', '2026-12-26')).not.toBe(mixSeed('free', '2026-12-26'));
    expect(fnv1a('')).toBe(0x811c9dc5);
    expect(fnv1a('a')).toBe(0xe40c292c);
    // The classic FNV-1a 32-bit test vector: "foobar" → 0xbf9cf968.
    expect(fnv1a('foobar')).toBe(0xbf9cf968);
  });

  it('makeRng streams from mixed parts', () => {
    const a = makeRng('a', 1, 'z');
    const b = makeRng('a', 1, 'z');
    expect(a.int(1000)).toBe(b.int(1000));
  });
});
