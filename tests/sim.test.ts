import { describe, expect, it } from 'vitest';
import * as core from '../src/core/index';
import { simulate, closedFormHits } from '../scripts/sim-report.mjs';
import { chiSquareQuantile } from './stats';

const N = 1_000_000;

describe('simulation: one million readings', () => {
  const r = simulate(core, N, 'acceptance');
  const share = (tier: string): number => r.tiers[tier]! / N;

  it('tier shares stay inside the designed bands', () => {
    // Bands were set before tuning: the top tier must stay special, the bottom tier must exist.
    const bands: [string, number, number][] = [
      ['great', 0.09, 0.13],
      ['good', 0.24, 0.31],
      ['mid', 0.3, 0.36],
      ['small', 0.18, 0.24],
      ['even', 0.05, 0.09],
    ];
    for (const [tier, low, high] of bands) {
      expect(share(tier), tier).toBeGreaterThan(low);
      expect(share(tier), tier).toBeLessThan(high);
    }
    expect(Object.values(r.tiers).reduce((a, b) => a + b, 0)).toBe(N);
  });

  it('score stays inside 1–100 with a sensible centre', () => {
    expect(r.min).toBeGreaterThanOrEqual(1);
    expect(r.max).toBeLessThanOrEqual(100);
    const mean = r.scoreSum / N;
    expect(mean).toBeGreaterThan(60);
    expect(mean).toBeLessThan(67);
  });

  it('intuition hits follow the closed-form hypergeometric distribution', () => {
    const closed = closedFormHits();
    expect(closed[0]).toBeCloseTo(84 / 220, 10);
    expect(closed[1]).toBeCloseTo(108 / 220, 10);
    expect(closed[2]).toBeCloseTo(27 / 220, 10);
    expect(closed[3]).toBeCloseTo(1 / 220, 10);
    r.hits.forEach((count, k) => {
      // Half a percentage point is ~10 sampling standard deviations at this N.
      expect(Math.abs(count / N - closed[k]!), `${k} hits`).toBeLessThan(0.005);
    });
    // The expected counts differ per bin, so this is the textbook statistic, not the equal-
    // expectation helper; only the threshold is shared.
    const expectedCounts = closed.map((shareOfHits) => shareOfHits * N);
    const chi = r.hits.reduce(
      (sum, count, k) =>
        sum + ((count - expectedCounts[k]!) * (count - expectedCounts[k]!)) / expectedCounts[k]!,
      0,
    );
    expect(chi).toBeLessThan(chiSquareQuantile(0.999, 3));
    expect(core.HIT_CHANCE).toBeCloseTo(0.25, 10);
  });

  it('cards land uniformly on the table and in the picks', () => {
    const expFirst = N / 12;
    for (const count of r.firstPosition) {
      expect(Math.abs(count - expFirst)).toBeLessThan(5 * Math.sqrt(expFirst));
    }
    const expPick = (N * 3) / 12;
    for (const count of r.picked) {
      expect(Math.abs(count - expPick)).toBeLessThan(5 * Math.sqrt(expPick));
    }
    expect(r.luckySizeBad).toBe(0);
  });

  it('the three picks change the fortune within a single day', () => {
    expect(r.triples).toBe(220);
    // The figure the README quotes comes from this sample; its size is part of the claim.
    expect(r.variety).toHaveLength(3000);
    const atLeastTwo = r.variety.filter((v) => v.tiers >= 2).length / r.variety.length;
    expect(atLeastTwo).toBeGreaterThan(0.95);
    const meanSpread = r.variety.reduce((s, v) => s + v.span, 0) / r.variety.length;
    expect(meanSpread).toBeGreaterThan(25);
    expect(meanSpread).toBeLessThan(45);
  });

  it('the four aspects average in the same band', () => {
    for (const id of core.WISH_IDS) {
      const mean = r.aspectSum[id]! / N;
      expect(mean, id).toBeGreaterThan(60);
      expect(mean, id).toBeLessThan(75);
    }
  });
});
