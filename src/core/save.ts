/**
 * Player progress: a small, versioned record that is the single source of truth for the daily
 * lock, the streak, the card collection and the two luck boards. It is plain data plus pure
 * functions, so every rule here is unit-testable without a browser; `Progress` (progress.ts)
 * owns where it is stored.
 *
 * Size matters: the Toy cloud store allows 1024 bytes per value, so the record is kept compact
 * (arrays instead of keyed objects) and its serialised size is asserted in tests.
 */

import type { CardId, TierId, WishId } from './ids';
import { CARD_IDS, isWishId, type Mode } from './ids';
import { TIER_ORDER } from '../data/words';
import type { Reading } from './fortune';
import { addDays, daysBetween, isValidKey, monthKeyOf } from './time';

export const SAVE_VERSION = 1;
/** Well under the platform's 1024-byte cloud value limit. */
export const SAVE_BYTE_BUDGET = 900;

export interface DailyRecord {
  date: string;
  wish: WishId;
  picks: number[];
  nonce: number;
}

export interface SaveState {
  v: typeof SAVE_VERSION;
  /** Anonymous device seed: 8 hex characters. */
  seed: string;
  created: string;
  /** Today's locked daily reading, kept so a reload shows the same result. */
  daily: DailyRecord | null;
  streak: number;
  bestStreak: number;
  /** Days on which the daily reading was completed. */
  days: number;
  /** Points for the monthly luck board: sum of daily scores within `key`'s month. */
  month: { key: string; points: number };
  bestMonth: number;
  /** Encounter count per card, in {@link CARD_IDS} order. */
  seen: number[];
  /** Readings per tier, in {@link TIER_ORDER} order. */
  tiers: number[];
  /** Every reading, daily and free. */
  readings: number;
  hitPicks: number;
  hitHits: number;
  muted: boolean;
}

export interface ReadingSummary {
  dateKey: string;
  mode: Mode;
  wish: WishId;
  picks: readonly number[];
  nonce: number;
  score: number;
  tier: TierId;
  hits: number;
  cards: readonly CardId[];
}

const clampCount = (n: unknown): number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;

function fixLength(values: unknown, length: number): number[] {
  const out = Array.from({ length }, () => 0);
  if (Array.isArray(values)) for (let i = 0; i < length; i++) out[i] = clampCount(values[i]);
  return out;
}

export function createSave(seed: string, today: string): SaveState {
  return {
    v: SAVE_VERSION,
    seed,
    created: today,
    daily: null,
    streak: 0,
    bestStreak: 0,
    days: 0,
    month: { key: monthKeyOf(today), points: 0 },
    bestMonth: 0,
    seen: Array.from({ length: CARD_IDS.length }, () => 0),
    tiers: Array.from({ length: TIER_ORDER.length }, () => 0),
    readings: 0,
    hitPicks: 0,
    hitHits: 0,
    muted: false,
  };
}

/**
 * Repairs any JSON into a usable record: unknown or malformed fields fall back to their defaults
 * rather than wiping the whole save. Returns `null` only for data that is not an object at all.
 */
export function parseSave(raw: unknown): SaveState | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const seed = typeof r.seed === 'string' && /^[0-9a-f]{8}$/.test(r.seed) ? r.seed : null;
  if (seed === null) return null;
  const created = typeof r.created === 'string' && isValidKey(r.created) ? r.created : '2026-01-01';
  const base = createSave(seed, created);

  let daily: DailyRecord | null = null;
  if (r.daily !== null && typeof r.daily === 'object' && !Array.isArray(r.daily)) {
    const d = r.daily as Record<string, unknown>;
    const picks = Array.isArray(d.picks)
      ? d.picks.filter((p) => Number.isInteger(p) && (p as number) >= 0 && (p as number) < 12)
      : [];
    if (
      isValidKey(String(d.date)) &&
      isWishId(String(d.wish)) &&
      picks.length === 3 &&
      new Set(picks).size === 3
    ) {
      daily = {
        date: String(d.date),
        wish: d.wish as WishId,
        picks: picks as number[],
        nonce: clampCount(d.nonce),
      };
    }
  }

  const monthObj = (
    r.month !== null && typeof r.month === 'object' && !Array.isArray(r.month) ? r.month : {}
  ) as Record<string, unknown>;
  const monthKey =
    typeof monthObj.key === 'string' && /^\d{4}-\d{2}$/.test(monthObj.key) ? monthObj.key : base.month.key;

  return {
    v: SAVE_VERSION,
    seed,
    created,
    daily,
    streak: clampCount(r.streak),
    bestStreak: clampCount(r.bestStreak),
    days: clampCount(r.days),
    month: { key: monthKey, points: clampCount(monthObj.points) },
    bestMonth: clampCount(r.bestMonth),
    seen: fixLength(r.seen, base.seen.length),
    tiers: fixLength(r.tiers, base.tiers.length),
    readings: clampCount(r.readings),
    hitPicks: clampCount(r.hitPicks),
    hitHits: clampCount(r.hitHits),
    muted: r.muted === true,
  };
}

export function parseSaveText(text: string | null | undefined): SaveState | null {
  if (!text) return null;
  try {
    return parseSave(JSON.parse(text));
  } catch {
    return null;
  }
}

/** `true` while today's daily reading has not been revealed yet. */
export function canDaily(save: SaveState, today: string): boolean {
  return save.daily === null || daysBetween(save.daily.date, today) >= 1;
}

/** Today's locked daily record, or `null` when there is none for this date. */
export function todaysDaily(save: SaveState, today: string): DailyRecord | null {
  return save.daily !== null && save.daily.date === today ? save.daily : null;
}

function collect(save: SaveState, reading: ReadingSummary): SaveState {
  const seen = [...save.seen];
  const tiers = [...save.tiers];
  for (const id of reading.cards) seen[CARD_IDS.indexOf(id)] = (seen[CARD_IDS.indexOf(id)] ?? 0) + 1;
  const t = TIER_ORDER.indexOf(reading.tier);
  tiers[t] = (tiers[t] ?? 0) + 1;
  return {
    ...save,
    seen,
    tiers,
    readings: save.readings + 1,
    hitPicks: save.hitPicks + reading.picks.length,
    hitHits: save.hitHits + reading.hits,
  };
}

/** Rolls the month bucket forward when the calendar month changed. */
export function rollMonth(save: SaveState, today: string): SaveState {
  const key = monthKeyOf(today);
  if (save.month.key === key) return save;
  const bestMonth = Math.max(save.bestMonth, save.month.points);
  return { ...save, bestMonth, month: { key, points: 0 } };
}

/**
 * Records today's daily reading: locks the day, extends or restarts the streak, adds the score to
 * the monthly board points and folds the reading into the collection stats.
 */
export function applyDaily(save: SaveState, today: string, reading: ReadingSummary): SaveState {
  if (!canDaily(save, today)) throw new Error('daily already done');
  if (reading.dateKey !== today) throw new Error('reading is not from today');
  const continued = save.daily !== null && daysBetween(save.daily.date, today) === 1;
  const streak = continued ? save.streak + 1 : 1;
  const rolled = rollMonth(save, today);
  const collected = collect(rolled, reading);
  return {
    ...collected,
    daily: { date: today, wish: reading.wish, picks: [...reading.picks], nonce: reading.nonce },
    streak,
    bestStreak: Math.max(save.bestStreak, streak),
    days: save.days + 1,
    month: { key: rolled.month.key, points: rolled.month.points + reading.score },
  };
}

/** Records a free reading: collection stats only, no lock, streak or board points. */
export function applyFree(save: SaveState, reading: ReadingSummary): SaveState {
  return collect(save, reading);
}

/**
 * Merges two records (local and cloud): the one with the more recent daily reading wins the
 * day-scoped fields, and every monotonic counter takes the larger value. Streak and monthly
 * points belong to the day they were last touched, so they travel with the daily date.
 */
export function mergeSaves(a: SaveState, b: SaveState): SaveState {
  const aDate = a.daily?.date ?? '';
  const bDate = b.daily?.date ?? '';
  const [newer, older] = aDate >= bDate ? [a, b] : [b, a];
  const max = (x: number, y: number): number => Math.max(x, y);
  return {
    ...newer,
    bestStreak: max(a.bestStreak, b.bestStreak),
    days: max(a.days, b.days),
    bestMonth: max(a.bestMonth, b.bestMonth),
    seen: newer.seen.map((v, i) => max(v, older.seen[i] ?? 0)),
    tiers: newer.tiers.map((v, i) => max(v, older.tiers[i] ?? 0)),
    readings: max(a.readings, b.readings),
    hitPicks: max(a.hitPicks, b.hitPicks),
    hitHits: max(a.hitHits, b.hitHits),
    muted: newer.muted,
    created: a.created <= b.created ? a.created : b.created,
  };
}

/** The compact form of a reading that the record keeps. */
export function summaryOf(reading: Reading): ReadingSummary {
  return {
    dateKey: reading.dateKey,
    mode: reading.mode,
    wish: reading.wish,
    picks: reading.picks,
    nonce: reading.nonce,
    score: reading.score,
    tier: reading.tier,
    hits: reading.hits,
    cards: reading.cards.map((card) => card.id),
  };
}

/** Lifetime intuition hit rate, or `null` before the first reading. */
export function hitRate(save: SaveState): number | null {
  return save.hitPicks > 0 ? save.hitHits / save.hitPicks : null;
}

export function serialiseSave(save: SaveState): string {
  return JSON.stringify(save);
}

/** UTF-8 byte length of a string, without relying on Node's Buffer. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/** How many days a streak of `lastDate` still has left today: 1 if played today, 0 if due, −1 if broken. */
export function streakState(lastDate: string | null, today: string): 'played' | 'due' | 'broken' {
  if (lastDate === null) return 'due';
  const diff = daysBetween(lastDate, today);
  if (diff <= 0) return 'played';
  return diff === 1 ? 'due' : 'broken';
}

/** Yesterday's key, for streak tests and UI hints. */
export function yesterday(today: string): string {
  return addDays(today, -1);
}
