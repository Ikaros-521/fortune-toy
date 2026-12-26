/**
 * The fortune model — the whole game in one pure function.
 *
 * A `Deal` is what is hidden on the table: the shuffled spread and the three archetypes that count
 * as a hit. It is derived from (date, player seed, mode, nonce) and nothing else. In play the nonce
 * is the second at which the first card is turned, so reloading after a peek always deals a fresh
 * spread — nobody can learn where the lucky cards are and come back for them. `readFortune` then
 * turns the deal plus the player's three picks into a `Reading`:
 *
 *   score = base + sky bias + Σ card valence × position weight + 7 × hits + jitter
 *
 * where the sky bias is a small shared tilt from the real calendar (see `sky.ts`), the hits are
 * how many of the picked cards were among the day's lucky three, and the jitter is a per-player
 * swing from the seeded stream. Every number the player sees is computed here and can be recomputed
 * anywhere from the same inputs, which is what makes the daily lock and the shared link honest.
 */

import { CARDS, cardOf, type CardDef } from '../data/cards';
import {
  ADVICE,
  DIRECTIONS,
  DO_LIST,
  DONT_LIST,
  MOON_NOTES,
  TIERS,
  WATCHES,
  WISHES,
  type DoItem,
} from '../data/words';
import {
  CARD_IDS,
  DECK_SIZE,
  LUCKY_COUNT,
  PICKS,
  WISH_IDS,
  isWishId,
  type CardId,
  type Mode,
  type TierId,
  type WishId,
} from './ids';
import { makeRng, type Rng } from './rng';
import { skyOf, type Sky } from './sky';
import { isValidKey } from './time';

/** Tunables, in one place so the simulation report can print exactly what produced it. */
export const MODEL = {
  base: 51,
  cardScale: 3,
  /** Weight of each reading position in the card sum: 现状, 转机, 提醒. */
  positionWeight: [1, 1, 0.8] as const,
  hitPoints: 7,
  /** Jitter is uniform over ±this. */
  jitterSpan: 18,
  aspectBase: 54,
  aspectScale: 6,
  aspectJitter: 12,
  wishBonus: 6,
  /** Minimum score of each tier; `even` takes everything below `small`. */
  tierMin: { great: 80, good: 68, mid: 56, small: 45 } as const,
} as const;

export const SEED_PATTERN = /^[0-9a-f]{8}$/;

export interface Deal {
  dateKey: string;
  userSeed: string;
  mode: Mode;
  nonce: number;
  /** `deck[position]`: the archetype lying face down at each of the twelve positions. */
  deck: readonly CardId[];
  /** The three archetypes that count as a hit in this deal. */
  lucky: readonly CardId[];
}

export interface Reading {
  dateKey: string;
  userSeed: string;
  mode: Mode;
  nonce: number;
  wish: WishId;
  /** Positions in the spread, in the order they were picked. */
  picks: readonly number[];
  cards: readonly CardDef[];
  hits: number;
  lucky: readonly CardId[];
  tier: TierId;
  /** 1–100. */
  score: number;
  /** 1–99 per wish. */
  aspects: Record<WishId, number>;
  color: { name: string; hex: string };
  /** 1–9. */
  number: number;
  watch: { name: string; span: string };
  direction: string;
  do: string[];
  dont: string[];
  advice: string;
  sky: Sky;
  skyNote: string;
}

export class FortuneError extends Error {}

function at<T>(items: readonly T[], index: number): T {
  return items[index] as T;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** The share of a hit on any one pick: 3 lucky cards among 12. */
export const HIT_CHANCE = LUCKY_COUNT / DECK_SIZE;

export function tierOf(score: number): TierId {
  if (score >= MODEL.tierMin.great) return 'great';
  if (score >= MODEL.tierMin.good) return 'good';
  if (score >= MODEL.tierMin.mid) return 'mid';
  if (score >= MODEL.tierMin.small) return 'small';
  return 'even';
}

/** Moon tilt and weekday tilt: the same for every player on the same day. */
export function skyBias(sky: Sky): { score: number; aspects: Record<WishId, number> } {
  const moon = at([-2, -1, 0, 1, 2, 1, 0, -1] as const, sky.moonPhase);
  const weekend = sky.weekday >= 4 ? 1 : 0;
  return {
    score: moon + weekend,
    aspects: {
      mood: moon * 2,
      social: weekend * 2,
      progress: sky.weekday <= 1 ? 2 : -1,
      travel: weekend,
    },
  };
}

/** Deals the spread for one reading. Same inputs, same spread, on any device. */
export function makeDeal(dateKey: string, userSeed: string, mode: Mode, nonce = 0): Deal {
  if (!isValidKey(dateKey)) throw new FortuneError(`bad date ${dateKey}`);
  if (!SEED_PATTERN.test(userSeed)) throw new FortuneError('bad seed');
  if (!Number.isInteger(nonce) || nonce < 0) throw new FortuneError('bad nonce');
  const rng = makeRng('deal', dateKey, userSeed, mode, nonce);
  return {
    dateKey,
    userSeed,
    mode,
    nonce,
    deck: rng.shuffle(CARD_IDS),
    lucky: rng.shuffle(CARD_IDS).slice(0, LUCKY_COUNT),
  };
}

function assertPicks(picks: readonly number[]): void {
  if (picks.length !== PICKS) throw new FortuneError(`need ${PICKS} picks`);
  const seen = new Set<number>();
  for (const p of picks) {
    if (!Number.isInteger(p) || p < 0 || p >= DECK_SIZE || seen.has(p)) {
      throw new FortuneError(`bad pick ${p}`);
    }
    seen.add(p);
  }
}

/** Weighted sample without replacement (Efraimidis–Spirakis keys), highest weight first. */
function takeWeighted<T>(rng: Rng, items: readonly T[], weightOf: (item: T) => number, count: number): T[] {
  return items
    .map((item) => ({ item, key: Math.pow(rng.next(), 1 / weightOf(item)) }))
    .sort((a, b) => b.key - a.key)
    .slice(0, count)
    .map((entry) => entry.item);
}

function cardIndex(id: CardId): number {
  return CARD_IDS.indexOf(id);
}

/**
 * Reads the fortune. `deal` is the hidden table, `picks` the three positions chosen. Deterministic:
 * the private stream is seeded from the deal's identity, never from the picks, so the order of
 * interaction (or a re-render) cannot change a reading.
 */
export function readFortune(deal: Deal, wish: WishId, picks: readonly number[]): Reading {
  if (!isWishId(wish)) throw new FortuneError(`bad wish ${wish}`);
  assertPicks(picks);
  const rng = makeRng('reading', deal.dateKey, deal.userSeed, deal.mode, deal.nonce);
  const cards = picks.map((position) => cardOf(at(deal.deck, position)));
  const hits = cards.filter((card) => deal.lucky.includes(card.id)).length;

  // The sky is evaluated for the civil date in a fixed reference zone, so a reading re-derived on
  // a device in another zone is byte-identical to the original.
  const sky = skyOf(deal.dateKey, 480);
  const bias = skyBias(sky);

  let cardPoints = 0;
  cards.forEach((card, i) => {
    cardPoints += card.valence * MODEL.cardScale * at(MODEL.positionWeight, i);
  });
  const jitter = (rng.next() * 2 - 1) * MODEL.jitterSpan;
  const score = clamp(
    Math.round(MODEL.base + bias.score + cardPoints + hits * MODEL.hitPoints + jitter),
    1,
    100,
  );

  const aspects = {} as Record<WishId, number>;
  for (const id of WISH_IDS) {
    let lift = 0;
    for (const card of cards) lift += card.aspects[id];
    const swing = (rng.next() * 2 - 1) * MODEL.aspectJitter;
    const bonus = id === wish ? MODEL.wishBonus : 0;
    aspects[id] = clamp(
      Math.round(MODEL.aspectBase + bias.aspects[id] + lift * MODEL.aspectScale + swing + bonus),
      1,
      99,
    );
  }

  // Lucky colour: the most favourable picked card (earliest position breaks ties).
  let best = cards[0] as CardDef;
  for (const card of cards) if (card.valence > best.valence) best = card;
  const watch = at(WATCHES, rng.int(WATCHES.length));
  const direction = at(DIRECTIONS, rng.int(DIRECTIONS.length));
  const doItems = takeWeighted(rng, DO_LIST, (item: DoItem) => (item.wish === wish ? 3 : 1), 2).map(
    (item) => item.text,
  );
  const dont = rng.shuffle(DONT_LIST).slice(0, 2);
  const remind = cards[2] as CardDef;
  const day = Number(deal.dateKey.slice(8, 10));

  return {
    dateKey: deal.dateKey,
    userSeed: deal.userSeed,
    mode: deal.mode,
    nonce: deal.nonce,
    wish,
    picks: [...picks],
    cards,
    hits,
    lucky: [...deal.lucky],
    tier: tierOf(score),
    score,
    aspects,
    color: { ...best.color },
    number: 1 + ((day + cards.reduce((sum, card) => sum + cardIndex(card.id), 0)) % 9),
    watch: { ...watch },
    direction,
    do: doItems,
    dont,
    advice: ADVICE[wish][remind.id],
    sky,
    skyNote: at(MOON_NOTES, sky.moonPhase),
  };
}

/** Wishes in display order with their names — convenience for the pick screen. */
export function wishOptions(): { id: WishId; name: string; hint: string }[] {
  return WISH_IDS.map((id) => ({ id, ...WISHES[id] }));
}

export function tierName(tier: TierId): string {
  return TIERS[tier].name;
}

export function tierLine(tier: TierId): string {
  return TIERS[tier].line;
}

/** All twelve cards, in deck order. */
export function allCards(): CardDef[] {
  return CARD_IDS.map((id) => CARDS[id]);
}
