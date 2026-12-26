/**
 * All other player-facing text that is data rather than layout: wishes, tiers, the sky notes,
 * lucky items and the advice table. Kept apart from the code that reads it so every string can be
 * linted in one place (`tests/content.test.ts`) and reworded without touching logic.
 */

import type { CardId, TierId, WishId } from '../core/ids';
import { CARD_IDS, WISH_IDS } from '../core/ids';

export const WISHES: Record<WishId, { name: string; hint: string }> = {
  mood: { name: '心情', hint: '今天的心情怎么样' },
  social: { name: '人缘', hint: '和身边的人处得如何' },
  progress: { name: '进步', hint: '学业、工作的状态' },
  travel: { name: '出行', hint: '出门顺不顺' },
};

/** Ordered best first; index 0 is the top tier. */
export const TIER_ORDER: readonly TierId[] = ['great', 'good', 'mid', 'small', 'even'];

export const TIERS: Record<TierId, { name: string; line: string }> = {
  great: { name: '大吉', line: '今天的运气很给面子' },
  good: { name: '吉', line: '顺顺利利的一天' },
  mid: { name: '中吉', line: '稳中有升，挺不错' },
  small: { name: '小吉', line: '小确幸藏在细节里' },
  even: { name: '平', line: '平平淡淡，也是好日子' },
};

/** One note per moon phase, in {@link MOON_PHASES} order. */
export const MOON_NOTES: readonly string[] = [
  '新月的日子，适合定个小计划',
  '娥眉月刚露头，事情在慢慢起势',
  '上弦月过半了，稳住节奏',
  '盈凸月越来越圆，状态在上升',
  '满月的日子，情绪容易被放大',
  '满月刚过，适合收一收',
  '下弦月，该放下的先放下',
  '残月将尽，给今天留点余地',
];

export const WEEKDAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;

/** The twelve two-hour watches of the traditional day. */
export const WATCHES: readonly { name: string; span: string }[] = [
  { name: '子时', span: '23:00–01:00' },
  { name: '丑时', span: '01:00–03:00' },
  { name: '寅时', span: '03:00–05:00' },
  { name: '卯时', span: '05:00–07:00' },
  { name: '辰时', span: '07:00–09:00' },
  { name: '巳时', span: '09:00–11:00' },
  { name: '午时', span: '11:00–13:00' },
  { name: '未时', span: '13:00–15:00' },
  { name: '申时', span: '15:00–17:00' },
  { name: '酉时', span: '17:00–19:00' },
  { name: '戌时', span: '19:00–21:00' },
  { name: '亥时', span: '21:00–23:00' },
];

export const DIRECTIONS = ['东', '东南', '南', '西南', '西', '西北', '北', '东北'] as const;

export interface DoItem {
  text: string;
  /** Drawn more often when this is the chosen wish. */
  wish?: WishId;
}

/** Modern, doable "宜" — deliberately everyday, nothing ritual. */
export const DO_LIST: readonly DoItem[] = [
  { text: '出门走走', wish: 'travel' },
  { text: '晒晒太阳', wish: 'mood' },
  { text: '早点休息', wish: 'mood' },
  { text: '喝一杯热的', wish: 'mood' },
  { text: '联系老朋友', wish: 'social' },
  { text: '主动打个招呼', wish: 'social' },
  { text: '帮别人一把', wish: 'social' },
  { text: '多听听别人的想法', wish: 'social' },
  { text: '先做最难的那件', wish: 'progress' },
  { text: '列个清单', wish: 'progress' },
  { text: '把想法记下来', wish: 'progress' },
  { text: '复盘一次', wish: 'progress' },
  { text: '提前出门', wish: 'travel' },
  { text: '换条路线', wish: 'travel' },
  { text: '整理桌面' },
  { text: '听一首老歌' },
  { text: '多吃点蔬菜' },
  { text: '拉伸五分钟' },
  { text: '把小事做完' },
  { text: '尝试一件新东西' },
];

export const DONT_LIST: readonly string[] = [
  '熬夜',
  '久坐',
  '拖延',
  '空腹喝咖啡',
  '和别人抬杠',
  '纠结小事',
  '临时改计划',
  '把话说太满',
  '刷手机到半夜',
  '跳过正餐',
  '钻牛角尖',
  '仓促做决定',
  '同时开三件事',
  '乱承诺',
  '喝太冰的',
  '赶时间抢红灯',
];

/** `ADVICE[wish][remind card]`: one actionable sentence for the chosen wish, turned by the third card. */
export const ADVICE: Record<WishId, Record<CardId, string>> = {
  mood: {
    sun: '心情不错，把这份亮分给身边的人',
    moon: '给自己留一段安静的时间',
    star: '想做的事别等，今天就开始一小步',
    cloud: '情绪有点飘就先放一放，出去散散步',
    rain: '心情发闷很正常，吃点热的就好一些',
    wind: '换个环境，心情会跟着换',
    mountain: '稳住节奏，不必一下子做到最好',
    sea: '很多事过了一晚就不算事',
    flower: '开心就说出来，会加倍',
    door: '试试件新鲜事，给自己一点惊喜',
    key: '卡着的烦恼，换个角度就开了',
    mirror: '对自己宽容一点，你已经够努力',
  },
  social: {
    sun: '热情一点，别人会记住你的好',
    moon: '安静倾听，比说很多更受欢迎',
    star: '主动约一次，关系会更近一步',
    cloud: '别人的话别急着往心里去',
    rain: '今天少争对错，多留余地',
    wind: '有误会就早点说开',
    mountain: '靠得住，是你今天最好的名片',
    sea: '多点包容，人缘自然来',
    flower: '多打招呼，今天人气在线',
    door: '认识新朋友的好日子',
    key: '一句话能打开一段关系，先开口',
    mirror: '换位想想，再看别人的做法',
  },
  progress: {
    sun: '状态在线，先把最难的那件做了',
    moon: '适合复盘，把思路理清楚',
    star: '目标写下来，完成一项划掉一项',
    cloud: '别急着下结论，多查点资料',
    rain: '难的事拆小一点，一点点啃',
    wind: '换个方法，可能一下就通了',
    mountain: '基本功多练一遍，不会白费',
    sea: '多听听不同意见，再下判断',
    flower: '进展不错，适当奖励自己',
    door: '有新机会就先试试看',
    key: '卡住的地方，今天会松动',
    mirror: '回头看看做过的题，查漏补缺',
  },
  travel: {
    sun: '出门走走，天气站在你这边',
    moon: '晚归的话，记得早点回家休息',
    star: '路线提前看好，少走弯路',
    cloud: '时间留宽一点，别卡点',
    rain: '记得带伞，路上慢一点',
    wind: '顺风的日子，说走就走',
    mountain: '爬山或散步，都适合今天',
    sea: '去看看水，心情会开阔',
    flower: '路上会遇到小惊喜',
    door: '换个路线，会有新发现',
    key: '交通顺畅，一路绿灯',
    mirror: '出发前回头看一眼，别落东西',
  },
};

export const WISH_ORDER: readonly WishId[] = WISH_IDS;
export const ALL_CARD_IDS: readonly CardId[] = CARD_IDS;
