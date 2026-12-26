/**
 * The twelve archetypes: the whole card dataset of the game. Each card carries a valence (how
 * lucky it is), weights on the four wishes, the lucky colour it offers, a line for each reading
 * position and a blurb for the collection. Everything the player reads about a card lives here,
 * once — the reading only composes it.
 *
 * Valence budget over the deck: +2 ×4, +1 ×5, 0 ×1, −1 ×1, −2 ×1.
 */

import type { CardId, WishId } from '../core/ids';

export interface CardDef {
  id: CardId;
  /** Two characters, the card's face. */
  name: string;
  /** −2 … +2: how favourable the card is. */
  valence: number;
  /** −2 … +2 per wish: what the card lifts. */
  aspects: Record<WishId, number>;
  color: { name: string; hex: string };
  /** One line per reading position (现状 / 转机 / 提醒). */
  lines: { now: string; turn: string; remind: string };
  /** Collection blurb. */
  meaning: string;
}

export const CARDS: Record<CardId, CardDef> = {
  sun: {
    id: 'sun',
    name: '日',
    valence: 2,
    aspects: { mood: 2, social: 1, progress: 1, travel: 1 },
    color: { name: '暖橙', hex: '#F29A38' },
    lines: { now: '状态回暖，做事顺手', turn: '主动一点，机会就在亮处', remind: '别把日程排太满，留点空白' },
    meaning: '光亮、温暖、把事情摊在阳光下',
  },
  moon: {
    id: 'moon',
    name: '月',
    valence: 1,
    aspects: { mood: 2, social: 0, progress: 0, travel: 1 },
    color: { name: '银白', hex: '#D9DEE8' },
    lines: { now: '心绪安静，适合慢慢来', turn: '夜里想通的事，白天去做', remind: '早点休息，明天才有力气' },
    meaning: '安静、休息、把节奏放慢',
  },
  star: {
    id: 'star',
    name: '星',
    valence: 2,
    aspects: { mood: 1, social: 1, progress: 2, travel: 1 },
    color: { name: '星蓝', hex: '#4F7BFF' },
    lines: { now: '方向清楚，目标变亮', turn: '定一个小目标，今天就迈步', remind: '抬头看路，也别忘了脚下' },
    meaning: '方向、目标、一点指引',
  },
  cloud: {
    id: 'cloud',
    name: '云',
    valence: -1,
    aspects: { mood: -1, social: 0, progress: 0, travel: 0 },
    color: { name: '云灰', hex: '#AEB6C2' },
    lines: { now: '思路有点飘，先别急', turn: '把想法写下来，雾就散了', remind: '不确定的事，晚点再决定' },
    meaning: '漂浮、犹豫、暂时看不清',
  },
  rain: {
    id: 'rain',
    name: '雨',
    valence: -2,
    aspects: { mood: -2, social: -1, progress: 0, travel: -1 },
    color: { name: '雨青', hex: '#3F7F8C' },
    lines: {
      now: '今天有点闷，慢一点没关系',
      turn: '难的事先放一放，先做轻松的',
      remind: '带把伞，也给自己留退路',
    },
    meaning: '暂时的低落、需要一点耐心',
  },
  wind: {
    id: 'wind',
    name: '风',
    valence: 1,
    aspects: { mood: 1, social: 1, progress: 0, travel: 2 },
    color: { name: '薄荷', hex: '#4FBFA3' },
    lines: { now: '有新消息，风向在变', turn: '顺势而为，别硬顶着走', remind: '话别说太满，留三分余地' },
    meaning: '变化、消息、顺势而为',
  },
  mountain: {
    id: 'mountain',
    name: '山',
    valence: 1,
    aspects: { mood: 1, social: 0, progress: 2, travel: 0 },
    color: { name: '松绿', hex: '#3E7A5B' },
    lines: { now: '脚步很稳，根基扎实', turn: '一步一步来，不着急', remind: '站得高，也要记得休息' },
    meaning: '稳定、积累、脚踏实地',
  },
  sea: {
    id: 'sea',
    name: '海',
    valence: 1,
    aspects: { mood: 1, social: 2, progress: 0, travel: 1 },
    color: { name: '海蓝', hex: '#2F80C9' },
    lines: { now: '心胸开阔，很多事不算事', turn: '多听听别人的想法', remind: '包容别人，也包容自己' },
    meaning: '开阔、包容、接纳',
  },
  flower: {
    id: 'flower',
    name: '花',
    valence: 2,
    aspects: { mood: 2, social: 2, progress: 0, travel: 1 },
    color: { name: '樱粉', hex: '#F28AA8' },
    lines: { now: '人气上升，心情不错', turn: '主动打个招呼，会有回应', remind: '开心的事，记得分享出去' },
    meaning: '开心、人气、好的人缘',
  },
  door: {
    id: 'door',
    name: '门',
    valence: 1,
    aspects: { mood: 0, social: 1, progress: 1, travel: 2 },
    color: { name: '木棕', hex: '#A9744F' },
    lines: { now: '面前有新的可能', turn: '推开门，先探个头', remind: '机会来了，先想清楚再答应' },
    meaning: '机会、新的开始、一次选择',
  },
  key: {
    id: 'key',
    name: '钥匙',
    valence: 2,
    aspects: { mood: 1, social: 0, progress: 2, travel: 0 },
    color: { name: '金黄', hex: '#E8B84A' },
    lines: { now: '卡住的事有了头绪', turn: '换个方法试试，就通了', remind: '解决完记得总结一下' },
    meaning: '解决办法、突破、打开',
  },
  mirror: {
    id: 'mirror',
    name: '镜',
    valence: 0,
    aspects: { mood: -1, social: 1, progress: 1, travel: 0 },
    color: { name: '冰蓝', hex: '#BFE3EE' },
    lines: { now: '适合回头看一看', turn: '看清自己，也理解别人', remind: '别对自己太苛刻' },
    meaning: '回看、自省、认识自己',
  },
};

export function cardOf(id: CardId): CardDef {
  return CARDS[id];
}
