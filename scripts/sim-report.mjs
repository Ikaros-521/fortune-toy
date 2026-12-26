// Runs the fortune model at scale and reports what actually comes out.
//
//   pnpm sim          → builds .tmp/lib/core.js, then prints the report for 1,000,000 readings
//
// `simulate` is also what `tests/sim.test.ts` asserts against, so the numbers in the README and
// the numbers under test come from the same harness. Everything is driven by the game's own seeded
// generator, so a report is reproducible to the digit.

import { pathToFileURL } from 'node:url';

const DAY_ZERO = '2026-01-01';
const DAYS = 730;
/** Player-days on which every one of the 220 pick-sets is read, for the within-day figures. */
const VARIETY_DAYS = 3000;
const TIER_ORDER = ['great', 'good', 'mid', 'small', 'even'];
const TIER_LABEL = { great: '大吉', good: '吉', mid: '中吉', small: '小吉', even: '平' };

/** Hypergeometric: 3 lucky among 12, draw 3. P(k hits) = C(3,k)·C(9,3−k) / C(12,3). */
export function closedFormHits() {
  const choose = (n, k) => {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
  };
  const total = choose(12, 3);
  return [0, 1, 2, 3].map((k) => (choose(3, k) * choose(9, 3 - k)) / total);
}

/**
 * Draws `n` readings from random days, players, wishes and picks. Returns raw counts so callers
 * can assert on them; `formatReport` turns them into the printed table.
 */
export function simulate(core, n, seed = 'report') {
  const rng = core.makeRng('sim', seed);
  const tiers = Object.fromEntries(TIER_ORDER.map((t) => [t, 0]));
  const hits = [0, 0, 0, 0];
  const firstPosition = new Array(12).fill(0);
  const picked = new Array(12).fill(0);
  const aspectSum = { mood: 0, social: 0, progress: 0, travel: 0 };
  let scoreSum = 0;
  let scoreSq = 0;
  let min = Infinity;
  let max = -Infinity;
  let luckySizeBad = 0;

  for (let i = 0; i < n; i++) {
    const dateKey = core.addDays(DAY_ZERO, rng.int(DAYS));
    const player = rng.int(4294967296).toString(16).padStart(8, '0');
    const wish = core.WISH_IDS[rng.int(core.WISH_IDS.length)];
    const positions = rng.shuffle(Array.from({ length: 12 }, (_, k) => k)).slice(0, 3);
    const deal = core.makeDeal(dateKey, player, 'free', rng.int(1000));
    if (deal.lucky.length !== 3 || new Set(deal.lucky).size !== 3) luckySizeBad += 1;
    const reading = core.readFortune(deal, wish, positions);
    tiers[reading.tier] += 1;
    hits[reading.hits] += 1;
    firstPosition[core.CARD_IDS.indexOf(deal.deck[0])] += 1;
    for (const card of reading.cards) picked[core.CARD_IDS.indexOf(card.id)] += 1;
    for (const id of core.WISH_IDS) aspectSum[id] += reading.aspects[id];
    scoreSum += reading.score;
    scoreSq += reading.score * reading.score;
    min = Math.min(min, reading.score);
    max = Math.max(max, reading.score);
  }

  // Within one day for one player: how many different tiers can the 220 possible pick-sets reach?
  // If choices did not matter this would be 1 for every deal. Each player-day costs 220 readings,
  // so this sample is far smaller than the main loop; its size is printed with the figures, since
  // a share near 44% carries a margin of about ±0.9 pp here against ±0.05 pp above.
  const variety = [];
  const triples = [];
  for (let a = 0; a < 10; a++)
    for (let b = a + 1; b < 11; b++) for (let c = b + 1; c < 12; c++) triples.push([a, b, c]);
  for (let d = 0; d < VARIETY_DAYS; d++) {
    const dateKey = core.addDays(DAY_ZERO, rng.int(DAYS));
    const player = rng.int(4294967296).toString(16).padStart(8, '0');
    const deal = core.makeDeal(dateKey, player, 'daily', 0);
    const wish = core.WISH_IDS[rng.int(core.WISH_IDS.length)];
    const reached = new Set();
    let lo = 100;
    let hi = 0;
    for (const picks of triples) {
      const reading = core.readFortune(deal, wish, picks);
      reached.add(reading.tier);
      lo = Math.min(lo, reading.score);
      hi = Math.max(hi, reading.score);
    }
    variety.push({ tiers: reached.size, span: hi - lo });
  }

  return {
    n,
    tiers,
    hits,
    firstPosition,
    picked,
    aspectSum,
    scoreSum,
    scoreSq,
    min,
    max,
    variety,
    luckySizeBad,
    triples: triples.length,
  };
}

const pct = (x, digits = 2) => `${(x * 100).toFixed(digits)}%`;

export function formatReport(r) {
  const mean = r.scoreSum / r.n;
  const sd = Math.sqrt(r.scoreSq / r.n - mean * mean);
  const lines = [];
  lines.push(`readings            ${r.n.toLocaleString('en-US')}`);
  lines.push(`score               mean ${mean.toFixed(2)}  sd ${sd.toFixed(2)}  min ${r.min}  max ${r.max}`);
  lines.push('');
  lines.push('tier share');
  for (const t of TIER_ORDER)
    lines.push(
      `  ${TIER_LABEL[t].padEnd(3, '　')}  ${pct(r.tiers[t] / r.n, 2).padStart(7)}  (${r.tiers[t].toLocaleString('en-US')})`,
    );
  const closed = closedFormHits();
  lines.push('');
  lines.push('intuition hits vs closed form (3 lucky of 12, draw 3)');
  let chi = 0;
  r.hits.forEach((count, k) => {
    const e = closed[k] * r.n;
    chi += ((count - e) * (count - e)) / e;
    lines.push(
      `  ${k} hits  measured ${pct(count / r.n)}  expected ${pct(closed[k])}  diff ${((count / r.n - closed[k]) * 100).toFixed(3)} pp`,
    );
  });
  lines.push(`  chi-square (df 3)  ${chi.toFixed(2)}   (99.9th percentile is 16.27)`);
  const expFirst = r.n / 12;
  const firstSd = Math.max(...r.firstPosition.map((c) => Math.abs(c - expFirst) / Math.sqrt(expFirst)));
  lines.push('');
  lines.push(`card at position 0: worst deviation from uniform ${firstSd.toFixed(2)} sd (12 bins)`);
  const expPick = (r.n * 3) / 12;
  const pickSd = Math.max(...r.picked.map((c) => Math.abs(c - expPick) / Math.sqrt(expPick)));
  lines.push(`card picked:        worst deviation from uniform ${pickSd.toFixed(2)} sd`);
  lines.push('');
  lines.push('mean aspect score');
  for (const id of Object.keys(r.aspectSum))
    lines.push(`  ${id.padEnd(9)} ${(r.aspectSum[id] / r.n).toFixed(2)}`);
  const byTiers = [0, 0, 0, 0, 0, 0];
  let spanSum = 0;
  let spanSq = 0;
  for (const v of r.variety) {
    byTiers[v.tiers] += 1;
    spanSum += v.span;
    spanSq += v.span * v.span;
  }
  const spanMean = spanSum / r.variety.length;
  const spanSd = Math.sqrt(Math.max(0, spanSq / r.variety.length - spanMean * spanMean));
  lines.push('');
  lines.push(
    `one day, one player, all ${r.triples} pick-sets read — ${r.variety.length.toLocaleString('en-US')} player-days sampled`,
  );
  byTiers.forEach((count, k) => {
    if (k >= 1 && k <= 5)
      lines.push(
        `  ${k} tiers  ${pct(count / r.variety.length, 1).padStart(6)}  (${count.toLocaleString('en-US')})`,
      );
  });
  lines.push(
    `  best-vs-worst score spread within a day: mean ${spanMean.toFixed(1)}  sd ${spanSd.toFixed(1)} points`,
  );
  lines.push(`deals with a malformed lucky set: ${r.luckySizeBad}`);
  return lines.join('\n');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const n = Number(process.argv[2] ?? 1_000_000);
  const core = await import('../.tmp/lib/core.js');
  console.log(`model ${JSON.stringify(core.MODEL)}`);
  console.log(formatReport(simulate(core, n)));
}
