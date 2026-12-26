/** The fixed vocabulary of ids everything else keys on. */

export const WISH_IDS = ['mood', 'social', 'progress', 'travel'] as const;
export type WishId = (typeof WISH_IDS)[number];

export const CARD_IDS = [
  'sun',
  'moon',
  'star',
  'cloud',
  'rain',
  'wind',
  'mountain',
  'sea',
  'flower',
  'door',
  'key',
  'mirror',
] as const;
export type CardId = (typeof CARD_IDS)[number];

export const TIER_IDS = ['great', 'good', 'mid', 'small', 'even'] as const;
export type TierId = (typeof TIER_IDS)[number];

/** Reading positions: what each of the three picked cards speaks to. */
export const POSITION_LABELS = ['现状', '转机', '提醒'] as const;
export type Position = 0 | 1 | 2;

/** `daily` is once per day and locked; `free` is a fresh reading any time. */
export type Mode = 'daily' | 'free';

export const DECK_SIZE = CARD_IDS.length;
export const LUCKY_COUNT = 3;
export const PICKS = 3;

export function isWishId(value: string): value is WishId {
  return (WISH_IDS as readonly string[]).includes(value);
}

export function isCardId(value: string): value is CardId {
  return (CARD_IDS as readonly string[]).includes(value);
}
