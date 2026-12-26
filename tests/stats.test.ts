import { describe, expect, it } from 'vitest';
import { chiSquare, chiSquareLimit, chiSquareQuantile } from './stats';

describe('stats: the thresholds are the percentiles they claim', () => {
  it('chi-square is zero on equal counts and grows with the imbalance', () => {
    expect(chiSquare([5, 5, 5, 5])).toBe(0);
    expect(chiSquare([6, 5, 5, 4])).toBeCloseTo(0.4, 12);
    expect(chiSquare([8, 4, 4, 4])).toBeGreaterThan(chiSquare([6, 5, 5, 4]));
  });

  it('the quantile function reproduces published critical values', () => {
    // Upper-tail critical values of chi-square, as printed in standard tables.
    const published: [number, number, number][] = [
      // p, df, value
      [0.95, 1, 3.841],
      [0.95, 3, 7.815],
      [0.99, 1, 6.635],
      [0.99, 3, 11.345],
      [0.99, 11, 24.725],
      [0.999, 1, 10.828],
      [0.999, 2, 13.816],
      [0.999, 3, 16.266],
      [0.999, 4, 18.467],
      [0.999, 6, 22.458],
      [0.999, 10, 29.588],
      [0.999, 11, 31.264],
    ];
    for (const [p, df, value] of published)
      expect(chiSquareQuantile(p, df), `p=${p} df=${df}`).toBeCloseTo(value, 3);
  });

  it('at many degrees of freedom it agrees with the Wilson–Hilferty approximation', () => {
    // Tables stop well short of 255 degrees of freedom. The cube-root normal approximation is
    // within a fraction of a percent this far out, which is enough to catch a wrong branch.
    for (const p of [0.99, 0.999]) {
      const z = p === 0.99 ? 2.326348 : 3.090232;
      const approx = 255 * (1 - 2 / (9 * 255) + z * Math.sqrt(2 / (9 * 255))) ** 3;
      expect(Math.abs(chiSquareQuantile(p, 255) - approx)).toBeLessThan(0.5);
    }
  });

  it('the limit is the 99.9th percentile rounded up to 0.1', () => {
    expect(chiSquareLimit(4)).toBe(16.3);
    expect(chiSquareLimit(7)).toBe(22.5);
    expect(chiSquareLimit(12)).toBe(31.3);
    expect(chiSquareLimit(256)).toBe(330.6);
    for (const bins of [4, 7, 12, 256]) {
      const q = chiSquareQuantile(0.999, bins - 1);
      expect(chiSquareLimit(bins)).toBeGreaterThanOrEqual(q);
      expect(chiSquareLimit(bins) - q).toBeLessThan(0.1);
    }
  });
});
