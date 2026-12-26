import { describe, expect, it } from 'vitest';
import { BANNED_TERMS, BANNED_TERMS_LATIN } from '../tools/shared/banned.mjs';
import { CARDS } from '../src/data/cards';
import { UI, tierCaption } from '../src/data/ui';
import {
  ADVICE,
  DIRECTIONS,
  DONT_LIST,
  DO_LIST,
  MOON_NOTES,
  TIER_ORDER,
  TIERS,
  WATCHES,
  WISHES,
} from '../src/data/words';
import { BRANCHES, SOLAR_TERMS, STEMS } from '../src/core/sky';
import { CARD_IDS, TIER_IDS, WISH_IDS, isWishId } from '../src/core/ids';

function flatStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) flatStrings(item, out);
  else if (value && typeof value === 'object')
    for (const item of Object.values(value)) flatStrings(item, out);
  return out;
}

function everyVisibleString(): string[] {
  const strings: string[] = [];
  strings.push(
    ...flatStrings(CARDS),
    ...flatStrings(WISHES),
    ...flatStrings(TIERS),
    ...flatStrings(MOON_NOTES),
  );
  strings.push(...DIRECTIONS, ...DONT_LIST, ...flatStrings([...DO_LIST]), ...flatStrings(ADVICE));
  strings.push(...MOON_NOTES, ...SOLAR_TERMS, ...STEMS, ...BRANCHES, ...flatStrings([...WATCHES]));
  for (const value of Object.values(UI)) {
    if (typeof value === 'function') {
      const fn = value as (...args: unknown[]) => string;
      strings.push(fn(0), fn(1), fn(3), fn(12), fn(365), fn('大吉', 3), fn('新月', '周六', '冬至'));
    } else strings.push(value);
  }
  for (const tier of TIER_IDS) strings.push(tierCaption(tier));
  return strings;
}

describe('content: dataset shape', () => {
  it('has twelve unique cards with bounded fields and the documented valence budget', () => {
    expect(CARD_IDS.length).toBe(12);
    const names = new Set<string>();
    const colors = new Set<string>();
    const byValence = new Map<number, number>();
    for (const id of CARD_IDS) {
      const card = CARDS[id];
      expect(card.id).toBe(id);
      expect([...card.name].length).toBeLessThanOrEqual(2);
      expect([...card.meaning].length).toBeLessThanOrEqual(20);
      for (const line of Object.values(card.lines)) expect([...line].length).toBeLessThanOrEqual(14);
      expect(Math.abs(card.valence)).toBeLessThanOrEqual(2);
      for (const wish of WISH_IDS) expect(Math.abs(card.aspects[wish])).toBeLessThanOrEqual(2);
      expect(card.color.hex).toMatch(/^#[0-9A-F]{6}$/);
      names.add(card.name);
      colors.add(card.color.hex);
      byValence.set(card.valence, (byValence.get(card.valence) ?? 0) + 1);
    }
    expect(names.size).toBe(12);
    expect(colors.size).toBe(12);
    // +2 ×4, +1 ×5, 0 ×1, −1 ×1, −2 ×1: what the simulation was tuned against.
    expect(Object.fromEntries(byValence)).toEqual({ 2: 4, 1: 5, 0: 1, '-1': 1, '-2': 1 });
  });

  it('wishes, tiers, watches and directions are complete and distinct', () => {
    expect(WISH_IDS.length).toBe(4);
    for (const id of WISH_IDS) {
      expect(isWishId(id)).toBe(true);
      expect([...WISHES[id].name].length).toBeLessThanOrEqual(2);
      expect([...WISHES[id].hint].length).toBeLessThanOrEqual(12);
    }
    expect(new Set(WISH_IDS.map((id) => WISHES[id].name)).size).toBe(4);
    expect([...TIER_ORDER].sort()).toEqual([...TIER_IDS].sort());
    expect(new Set(TIER_IDS.map((t) => TIERS[t].name)).size).toBe(5);
    for (const tier of TIER_IDS) expect([...TIERS[tier].name].length).toBeLessThanOrEqual(2);
    expect(MOON_NOTES.length).toBe(8);
    expect(WATCHES.length).toBe(12);
    expect(DIRECTIONS.length).toBe(8);
    expect(new Set(WATCHES.map((w) => w.name)).size).toBe(12);
  });

  it('advice exists for every wish × reminder card and is unique', () => {
    const all: string[] = [];
    for (const wish of WISH_IDS) {
      for (const card of CARD_IDS) {
        const line = ADVICE[wish][card];
        expect(line, `${wish}/${card}`).toBeTruthy();
        expect([...line].length).toBeLessThanOrEqual(30);
        all.push(line);
      }
    }
    expect(new Set(all).size).toBe(all.length);
  });

  it('宜 and 忌 are distinct, short and never overlap', () => {
    const doTexts = DO_LIST.map((item) => item.text);
    expect(new Set(doTexts).size).toBe(doTexts.length);
    expect(new Set(DONT_LIST).size).toBe(DONT_LIST.length);
    for (const item of DO_LIST) {
      expect([...item.text].length).toBeLessThanOrEqual(8);
      if (item.wish !== undefined) expect(isWishId(item.wish)).toBe(true);
    }
    for (const text of DONT_LIST) expect([...text].length).toBeLessThanOrEqual(8);
    expect(doTexts.some((text) => DONT_LIST.includes(text))).toBe(false);
    // Each wish has at least three items of its own, so the two drawn are not always the same pair.
    for (const wish of WISH_IDS)
      expect(DO_LIST.filter((item) => item.wish === wish).length).toBeGreaterThanOrEqual(3);
  });
});

describe('content: banned terms', () => {
  it('no visible string contains a banned term', () => {
    const strings = everyVisibleString();
    expect(strings.length).toBeGreaterThan(150);
    const hits: string[] = [];
    for (const text of strings) {
      const lower = text.toLowerCase();
      for (const term of [...BANNED_TERMS, ...BANNED_TERMS_LATIN]) {
        if (lower.includes(term.toLowerCase())) hits.push(`${term} ← ${text}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('the guard itself catches what it is meant to catch', () => {
    const lower = (text: string): string => text.toLowerCase();
    const flagged = (text: string): boolean =>
      [...BANNED_TERMS, ...BANNED_TERMS_LATIN].some((term) => lower(text).includes(term.toLowerCase()));
    for (const bad of ['今天去庙里求签', '准确预测你的命运', '免费抽卡', '.weapon', '流了血', '瘟疫']) {
      expect(flagged(bad), bad).toBe(true);
    }
    for (const fine of ['凭直觉选三张牌', '直觉命中 2 / 3', '残月 · 周六 · 冬至', '今天已测，明天接着来']) {
      expect(flagged(fine), fine).toBe(false);
    }
  });
});
