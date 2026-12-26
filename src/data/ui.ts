/**
 * Every piece of interface copy, in one place. The content guard (`tests/content.test.ts`) scans
 * this table and the package check scans the built bundle, so wording can be changed here without
 * hunting through markup. Plain strings only where possible; the few functions take a number and
 * are scanned with sample arguments.
 */

import type { TierId } from '../core/ids';

export const UI = {
  title: '选牌 · 今日运势',
  tagline: '凭直觉选三张牌，看看今天的运气',
  disclaimer: '结果由程序按日期和你的选择生成，仅供娱乐',
  testDaily: '测今日运势',
  viewDaily: '查看今日运势',
  dailyOnce: '每天一次，揭晓后锁定到明天',
  free: '随缘一签',
  freeHint: '不限次数，每次都是新的一局',
  collection: '牌册',
  board: '好运榜',
  backHome: '回首页',
  back: '返回',
  close: '关闭',
  refresh: '刷新',
  mute: '关音效',
  unmute: '开音效',
  streak: (n: number): string =>
    n >= 2 ? `已连续 ${n} 天` : n === 1 ? '今天已测，明天接着来' : '今天来测，开始你的连续记录',
  monthDay: (month: number, day: number): string => `${month}月${day}日`,
  dateOf: (monthDay: string, weekday: string): string => `${monthDay} · ${weekday}`,
  skyToday: (moon: string, weekday: string, term: string): string => `今天：${moon} · ${weekday} · ${term}`,
  sharedTitle: '这是 TA 的一局',
  sharedDetail: '看详情',
  sharedMine: '我也要测',
  sharedSummary: (tier: string, score: number, wish: string): string => `${tier} · ${score} 分 · ${wish}`,
  wishTitle: '先选一个心愿',
  wishHint: '最想看哪方面',
  wishOf: '心愿',
  pickTitle: '凭直觉选三张',
  pickHint: '不要想太久，跟着感觉走',
  picked: (n: number): string => `已选 ${n} / 3`,
  cardAt: (n: number): string => `第 ${n} 张牌`,
  hit: '命中吉牌',
  miss: '普通牌',
  resultTitle: '今日运势',
  freeTitle: '随缘一签',
  score: '运势分',
  hits: (n: number): string => `直觉命中 ${n} / 3`,
  aspectTitle: '四项指数',
  luckyTitle: '今日吉牌',
  luckyColor: '幸运色',
  luckyNumber: '幸运数字',
  luckyTime: '幸运时段',
  luckyDirection: '幸运方位',
  doTitle: '宜',
  dontTitle: '忌',
  adviceTitle: '一句话',
  again: '再随缘一签',
  saveImage: '保存图片',
  downloadImage: '下载图片',
  share: '分享给朋友',
  copyLink: '复制链接',
  copied: '已复制',
  copyFailed: '没能复制，请从地址栏复制',
  qrTitle: '扫码也测一个',
  saveHint: '保存运势图片到相册',
  saveOk: '已保存到相册',
  saveFailed: '没保存成功，稍后再试',
  shareFailed: '没能拉起分享，可以先保存图片',
  longPress: '长按图片可以保存到手机',
  statsReadings: '测过的局数',
  statsHitRate: '直觉命中率',
  statsHitTheory: '随机选牌的理论值 25%',
  statsHitPicks: (n: number): string => `共选了 ${n} 张`,
  statsStreakBest: '最长连续天数',
  statsDays: '累计测过的天数',
  unseen: '还没遇见',
  seenTimes: (n: number): string => `遇见 ${n} 次`,
  boardMonth: '本月好运',
  boardStreak: '连测天数',
  boardMonthHint: '每天一测，运势分按月累加',
  boardStreakHint: '连续每天一测的最长天数',
  boardParticipants: (n: number): string => `${n} 人参与`,
  boardMe: (rank: number): string => `我是第 ${rank} 名`,
  boardMeNone: '今天测一局就能上榜',
  boardEmpty: '榜上还没有人',
  boardLoading: '正在读取榜单',
  boardUnavailable: '榜单暂时读不出来，稍后再试',
  boardWebOnly: '在平台内打开可查看榜单',
  boardUnitPoints: '分',
  boardUnitDays: '天',
  tierCount: (name: string, n: number): string => `${name} ${n} 次`,
  monthPoints: (n: number): string => `本月已累计 ${n} 分`,
  lockedHint: '今天的运势已经揭晓，明天再来',
  offlineSave: '进度保存在本机',
  posterFooter: '结果由程序生成，仅供娱乐',
  posterCta: '来测你的今日运势',
} as const;

/** All tier ids in display order with names — kept here so the UI copy of tiers is scanned too. */
export function tierCaption(tier: TierId): string {
  switch (tier) {
    case 'great':
      return '大吉';
    case 'good':
      return '吉';
    case 'mid':
      return '中吉';
    case 'small':
      return '小吉';
    default:
      return '平';
  }
}

/** One display colour per tier, shared by the screen and the poster. */
export const TIER_COLORS: Record<TierId, string> = {
  great: '#E8B84A',
  good: '#4FBFA3',
  mid: '#4F7BFF',
  small: '#F29A38',
  even: '#AEB6C2',
};
