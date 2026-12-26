/**
 * A share token carries everything needed to re-derive one reading on another device: the date,
 * the anonymous local seed, the mode and nonce, the wish and the three picks. It never carries a
 * platform identity — the seed is a random number generated on the player's own device, so a
 * token says nothing about who they are.
 */

import { CARD_IDS, WISH_IDS, type Mode, type WishId } from './ids';
import { makeDeal, SEED_PATTERN } from './fortune';
import { addDays, daysBetween, parseKey } from './time';

const VERSION = 1;
const EPOCH = '2020-01-01';
/** Nonces are encoded in base 36 with three digits, so this is the range they live in. */
export const MAX_NONCE = 36 ** 3;
/** A link whose reading is further than this from today falls back to a fresh day. */
export const MAX_TOKEN_AGE_DAYS = 400;

export interface ReadingRef {
  dateKey: string;
  userSeed: string;
  mode: Mode;
  nonce: number;
  wish: WishId;
  picks: readonly number[];
}

const b12 = (n: number): string => n.toString(12);

export function encodeToken(ref: ReadingRef): string {
  if (ref.picks.length !== 3) throw new Error('token: need three picks');
  const days = daysBetween(EPOCH, ref.dateKey);
  const mode = ref.mode === 'daily' ? 'd' : 'f';
  return [
    VERSION,
    days.toString(36),
    ref.userSeed,
    `${mode}${ref.nonce.toString(36)}`,
    WISH_IDS.indexOf(ref.wish).toString(36),
    ref.picks.map(b12).join(''),
  ].join('.');
}

/**
 * Parses a token, returning `null` for anything malformed. A token whose date is more than
 * {@link MAX_TOKEN_AGE_DAYS} days away from `today` is refused too: a stale link should fall back
 * to a fresh day, not a fossil reading.
 */
export function decodeToken(token: string, today: string): ReadingRef | null {
  const parts = token.trim().split('.');
  if (parts.length !== 6) return null;
  const [vRaw, dRaw, seed, mRaw, wRaw, pRaw] = parts as [string, string, string, string, string, string];
  if (vRaw !== String(VERSION)) return null;
  if (!SEED_PATTERN.test(seed)) return null;
  if (!/^[0-9a-z]{1,6}$/.test(dRaw)) return null;
  const days = Number.parseInt(dRaw, 36);
  const dateKey = addDays(EPOCH, days);
  if (!parseKey(dateKey) || days < 0) return null;
  if (Math.abs(daysBetween(today, dateKey)) > MAX_TOKEN_AGE_DAYS) return null;
  if (!/^[df][0-9a-z]{1,4}$/.test(mRaw)) return null;
  const mode: Mode = mRaw[0] === 'd' ? 'daily' : 'free';
  const nonce = Number.parseInt(mRaw.slice(1), 36);
  if (!Number.isInteger(nonce) || nonce < 0 || nonce >= MAX_NONCE) return null;
  const wishIndex = Number.parseInt(wRaw, 36);
  const wish = WISH_IDS[wishIndex];
  if (wish === undefined) return null;
  if (!/^[0-9ab]{3}$/.test(pRaw)) return null;
  const picks = [...pRaw].map((ch) => Number.parseInt(ch, 12));
  if (new Set(picks).size !== 3 || picks.some((p) => p < 0 || p >= CARD_IDS.length)) return null;
  return { dateKey, userSeed: seed, mode, nonce, wish, picks };
}

/** Rebuilds the deal a token refers to; callers then `readFortune(deal, wish, picks)`. */
export function dealOfRef(ref: ReadingRef): ReturnType<typeof makeDeal> {
  return makeDeal(ref.dateKey, ref.userSeed, ref.mode, ref.nonce);
}
