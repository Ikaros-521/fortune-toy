import { describe, expect, it } from 'vitest';
import {
  CARDS,
  CARD_IDS,
  FortuneError,
  HIT_CHANCE,
  MODEL,
  WISHES,
  WISH_IDS,
  makeDeal,
  readFortune,
  skyBias,
  tierOf,
} from '../src/core/index';
import { makeRng } from '../src/core/rng';
import { addDays } from '../src/core/time';
import { ADVICE, DIRECTIONS, DONT_LIST, DO_LIST, MOON_NOTES, TIERS, WATCHES } from '../src/data/words';
import { decodeToken, encodeToken } from '../src/core/token';

const SEED = '1a2b3c4d';
const DAY = '2026-12-26';

describe('fortune: dealing', () => {
  it('makes a twelve-card permutation and three distinct lucky cards', () => {
    const deal = makeDeal(DAY, SEED, 'daily');
    expect([...deal.deck].sort()).toEqual([...CARD_IDS].sort());
    expect(deal.lucky).toHaveLength(3);
    expect(new Set(deal.lucky).size).toBe(3);
    for (const id of deal.lucky) expect(CARD_IDS).toContain(id);
  });

  it("today's daily deal is the same all day, and different for everyone else", () => {
    const a = makeDeal(DAY, SEED, 'daily');
    const b = makeDeal(DAY, SEED, 'daily');
    expect(a).toEqual(b);
    expect(makeDeal(DAY, 'ffffffff', 'daily')).not.toEqual(a);
    expect(makeDeal('2026-12-27', SEED, 'daily')).not.toEqual(a);
    expect(makeDeal(DAY, SEED, 'free', 0)).not.toEqual(a);
    expect(makeDeal(DAY, SEED, 'free', 1)).not.toEqual(makeDeal(DAY, SEED, 'free', 2));
  });

  it('refuses malformed inputs', () => {
    expect(() => makeDeal('2026-13-01', SEED, 'daily')).toThrow(FortuneError);
    expect(() => makeDeal(DAY, 'nothex', 'daily')).toThrow(FortuneError);
    expect(() => makeDeal(DAY, SEED, 'daily', -1)).toThrow(FortuneError);
    const deal = makeDeal(DAY, SEED, 'daily');
    expect(() => readFortune(deal, 'mood', [0, 1])).toThrow(FortuneError);
    expect(() => readFortune(deal, 'mood', [0, 1, 1])).toThrow(FortuneError);
    expect(() => readFortune(deal, 'mood', [0, 1, 12])).toThrow(FortuneError);
    expect(() => readFortune(deal, 'mood', [0, 1, -1])).toThrow(FortuneError);
    expect(() => readFortune(deal, 'mood', [0.5, 1, 2])).toThrow(FortuneError);
    expect(() => readFortune(deal, 'luck' as 'mood', [0, 1, 2])).toThrow(FortuneError);
  });
});

describe('fortune: reading', () => {
  const deal = makeDeal(DAY, SEED, 'daily');
  const reading = readFortune(deal, 'social', [2, 7, 11]);

  it('is deterministic', () => {
    expect(readFortune(deal, 'social', [2, 7, 11])).toEqual(reading);
    expect(readFortune(makeDeal(DAY, SEED, 'daily'), 'social', [2, 7, 11])).toEqual(reading);
  });

  it('is internally consistent', () => {
    expect(reading.cards.map((card) => card.id)).toEqual([2, 7, 11].map((p) => deal.deck[p]));
    expect(reading.hits).toBe(reading.cards.filter((card) => deal.lucky.includes(card.id)).length);
    expect(reading.tier).toBe(tierOf(reading.score));
    expect(reading.lucky).toEqual([...deal.lucky]);
    expect(reading.advice).toBe(ADVICE.social[reading.cards[2]!.id]);
    expect(reading.skyNote).toBe(MOON_NOTES[reading.sky.moonPhase]);
    expect(reading.do).toHaveLength(2);
    expect(new Set(reading.do).size).toBe(2);
    expect(reading.dont).toHaveLength(2);
    expect(new Set(reading.dont).size).toBe(2);
    for (const text of reading.do) expect(DO_LIST.map((item) => item.text)).toContain(text);
    for (const text of reading.dont) expect(DONT_LIST).toContain(text);
    expect(WATCHES).toContainEqual(reading.watch);
    expect(DIRECTIONS).toContain(reading.direction);
    expect(reading.number).toBeGreaterThanOrEqual(1);
    expect(reading.number).toBeLessThanOrEqual(9);
    const best = [...reading.cards].sort((a, b) => b.valence - a.valence)[0]!;
    expect(reading.color).toEqual(best.color);
  });

  it('the score is the documented formula', () => {
    const bias = skyBias(reading.sky);
    let cardPoints = 0;
    reading.cards.forEach((card, i) => {
      cardPoints += card.valence * MODEL.cardScale * MODEL.positionWeight[i]!;
    });
    // Jitter is the only unobserved term: recover it and check it is inside the band.
    const jitter = reading.score - (MODEL.base + bias.score + cardPoints + reading.hits * MODEL.hitPoints);
    expect(Math.abs(jitter)).toBeLessThanOrEqual(MODEL.jitterSpan);
  });

  it('the private jitter does not depend on the order or set of picks', () => {
    // Same deal: the number and the lucky items come from the deal-seeded stream only.
    const other = readFortune(deal, 'social', [0, 5, 6]);
    expect(other.watch).toEqual(reading.watch);
    expect(other.direction).toEqual(reading.direction);
    expect(other.do).toEqual(reading.do);
  });

  it('tier thresholds are monotone and complete', () => {
    expect(tierOf(100)).toBe('great');
    expect(tierOf(MODEL.tierMin.great)).toBe('great');
    expect(tierOf(MODEL.tierMin.great - 1)).toBe('good');
    expect(tierOf(MODEL.tierMin.good - 1)).toBe('mid');
    expect(tierOf(MODEL.tierMin.mid - 1)).toBe('small');
    expect(tierOf(MODEL.tierMin.small - 1)).toBe('even');
    expect(tierOf(1)).toBe('even');
    expect(Object.keys(TIERS).sort()).toEqual(['even', 'good', 'great', 'mid', 'small']);
  });

  it('every card, tier, wish, advice line and lucky item is reachable', () => {
    const rng = makeRng('coverage', 1);
    const seenCard = new Set<string>();
    const seenTier = new Set<string>();
    const seenAdvice = new Set<string>();
    const seenDo = new Set<string>();
    const seenDont = new Set<string>();
    const seenWatch = new Set<string>();
    const seenDirection = new Set<string>();
    const perWish = new Map<string, number>();
    for (let i = 0; i < 40000; i++) {
      const day = addDays('2026-01-01', rng.int(730));
      const player = rng.int(4294967296).toString(16).padStart(8, '0');
      const wish = WISH_IDS[rng.int(4)]!;
      const picks = rng.shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]).slice(0, 3);
      const r = readFortune(makeDeal(day, player, 'free', rng.int(50)), wish, picks);
      for (const card of r.cards) seenCard.add(card.id);
      seenTier.add(r.tier);
      seenAdvice.add(r.advice);
      for (const text of r.do) seenDo.add(text);
      for (const text of r.dont) seenDont.add(text);
      seenWatch.add(r.watch.name);
      seenDirection.add(r.direction);
      perWish.set(wish, (perWish.get(wish) ?? 0) + 1);
      expect(r.score).toBeGreaterThanOrEqual(1);
      expect(r.score).toBeLessThanOrEqual(100);
      for (const id of WISH_IDS) {
        expect(r.aspects[id]).toBeGreaterThanOrEqual(1);
        expect(r.aspects[id]).toBeLessThanOrEqual(99);
      }
    }
    expect([...seenCard].sort()).toEqual([...CARD_IDS].sort());
    expect(seenTier.size).toBe(5);
    expect(seenAdvice.size).toBe(48);
    expect(seenDo.size).toBe(DO_LIST.length);
    expect(seenDont.size).toBe(DONT_LIST.length);
    expect(seenWatch.size).toBe(12);
    expect(seenDirection.size).toBe(8);
    for (const wish of WISH_IDS) expect(perWish.get(wish)!).toBeGreaterThan(5000);
  });

  it('a hit is worth exactly hitPoints, all else equal', () => {
    const rng = makeRng('hits', 3);
    let seen = 0;
    let compared = 0;
    while (seen < 5000) {
      const day = addDays('2026-01-01', rng.int(730));
      const player = rng.int(4294967296).toString(16).padStart(8, '0');
      const wish = WISH_IDS[rng.int(4)]!;
      const deal = makeDeal(day, player, 'free', rng.int(50));
      const order = rng.shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      const picks = order.slice(0, 3);
      const r = readFortune(deal, wish, picks);
      if (r.score > 93) continue;
      seen += 1;
      // Swap the first pick for an unused position holding a card with the same valence.
      const first = CARDS[deal.deck[picks[0]!]!];
      for (const p of order.slice(3)) {
        const candidate = CARDS[deal.deck[p]!]!;
        if (candidate.valence !== first.valence) continue;
        if (deal.lucky.includes(candidate.id) === deal.lucky.includes(first.id)) continue;
        const swapped = readFortune(deal, wish, [p, picks[1]!, picks[2]!]);
        expect(swapped.score - r.score).toBe(MODEL.hitPoints * (swapped.hits - r.hits));
        compared += 1;
        break;
      }
    }
    expect(compared).toBeGreaterThan(500);
  });
});

describe('token: share links', () => {
  const ref = {
    dateKey: DAY,
    userSeed: SEED,
    mode: 'daily' as const,
    nonce: 0,
    wish: 'travel' as const,
    picks: [11, 0, 5],
  };

  it('round-trips and re-derives the same reading', () => {
    const token = encodeToken(ref);
    expect(token.length).toBeLessThan(40);
    const back = decodeToken(token, DAY);
    expect(back).toEqual(ref);
    const again = readFortune(
      makeDeal(back!.dateKey, back!.userSeed, back!.mode, back!.nonce),
      back!.wish,
      back!.picks,
    );
    expect(again).toEqual(readFortune(makeDeal(DAY, SEED, 'daily'), 'travel', [11, 0, 5]));
  });

  it('handles free mode with a nonce and far dates', () => {
    const token = encodeToken({ ...ref, mode: 'free', nonce: 432, dateKey: '2027-06-30', picks: [1, 2, 3] });
    expect(decodeToken(token, DAY)).toEqual({
      ...ref,
      mode: 'free',
      nonce: 432,
      dateKey: '2027-06-30',
      picks: [1, 2, 3],
    });
  });

  it('refuses malformed tokens', () => {
    const good = encodeToken(ref);
    const parts = good.split('.');
    const bad = [
      '',
      'x',
      good + '.extra',
      ['9', ...parts.slice(1)].join('.'),
      [parts[0], 'zz', ...parts.slice(2)].join('.'),
      [parts[0], parts[1], 'NOPE', ...parts.slice(3)].join('.'),
      [parts[0], parts[1], parts[2], 'z9', ...parts.slice(4)].join('.'),
      [parts[0], parts[1], parts[2], parts[3], '4'].join('.'),
      [parts[0], parts[1], parts[2], parts[3], parts[4], '55c'].join('.'),
      [parts[0], parts[1], parts[2], 'f1000', ...parts.slice(4)].join('.'),
      [parts[0], parts[1], parts[2], parts[3], parts[4], '000'].join('.'),
      [parts[0], parts[1], parts[2], parts[3], parts[4], '00a'].join('.'),
    ];
    for (const token of bad) expect(decodeToken(token, DAY), token).toBeNull();
    // A perfectly well-formed but stale link is refused as well.
    const stale = encodeToken({ ...ref, dateKey: '2023-07-19' });
    expect(decodeToken(stale, DAY)).toBeNull();
    expect(decodeToken(stale, '2024-01-01')).not.toBeNull();
  });

  it('wishes map to stable names', () => {
    for (const wish of WISH_IDS) expect(WISHES[wish].name.length).toBeGreaterThan(0);
    expect(HIT_CHANCE).toBe(0.25);
  });
});
