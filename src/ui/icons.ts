/**
 * Line icons for the twelve cards and the interface, each a single SVG path (`d` string) in a
 * 64 × 64 box. Kept as path data rather than markup so the same shapes draw both as inline SVG on
 * the page and through `Path2D` on the result poster.
 */

import type { CardId } from '../core/ids';

const circle = (cx: number, cy: number, r: number): string =>
  `M${cx + r} ${cy}a${r} ${r} 0 1 0 ${-2 * r} 0a${r} ${r} 0 1 0 ${2 * r} 0z`;

const ellipse = (cx: number, cy: number, rx: number, ry: number): string =>
  `M${cx + rx} ${cy}a${rx} ${ry} 0 1 0 ${-2 * rx} 0a${rx} ${ry} 0 1 0 ${2 * rx} 0z`;

/** The card faces. */
export const CARD_ICON: Record<CardId, string> = {
  sun: `${circle(32, 32, 11)}M32 6v8M32 50v8M6 32h8M50 32h8M13.6 13.6l5.7 5.7M44.7 44.7l5.7 5.7M50.4 13.6l-5.7 5.7M19.3 44.7l-5.7 5.7`,
  moon: 'M42 9a23 23 0 1 0 13 41 19 19 0 0 1-13-41z',
  star: 'M32 9l5.9 15.9 16.9 0.7-13.3 10.5 4.6 16.4L32 43 17.9 52.5l4.6-16.4L9.2 25.6l16.9-0.7z',
  cloud: 'M18 46h28a9 9 0 0 0 1.5-17.9A14 14 0 0 0 20.4 25 10 10 0 0 0 18 46z',
  rain: 'M18 36h28a9 9 0 0 0 1.5-17.9A14 14 0 0 0 20.4 15 10 10 0 0 0 18 36zM22 44l-3 8M32 44l-3 8M42 44l-3 8',
  wind: 'M8 24h30a7 7 0 1 0-7-7M8 34h40a7 7 0 1 1-7 7M8 44h22a6 6 0 1 1-6 6',
  mountain: 'M6 50L24 18l10 17 6-9 18 24zM18.5 27.5l5.5 4 5-4',
  sea: 'M6 26c5-6 10-6 15 0s10 6 15 0 10-6 15 0M6 38c5-6 10-6 15 0s10 6 15 0 10-6 15 0M6 50c5-6 10-6 15 0s10 6 15 0 10-6 15 0',
  flower: `${circle(32, 32, 5.5)}${circle(32, 19, 7.5)}${circle(44.4, 28, 7.5)}${circle(39.6, 42.5, 7.5)}${circle(24.4, 42.5, 7.5)}${circle(19.6, 28, 7.5)}`,
  door: 'M18 54V22a14 14 0 0 1 28 0v32M12 54h40M39 36a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0z',
  key: `${circle(22, 24, 9)}M28.5 30.5L50 52M42 44l7-7M48 50l7-7`,
  mirror: `${ellipse(32, 26, 15, 18)}M32 44v10M22 56h20M24 20a9 9 0 0 1 6-6`,
};

/** Wishes. */
export const WISH_ICON: Record<'mood' | 'social' | 'progress' | 'travel', string> = {
  mood: 'M32 54C18 44 8 35 8 24a11 11 0 0 1 20-6 11 11 0 0 1 20 6c0 11-10 20-16 30z',
  social: `${circle(24, 24, 8)}M9 52a15 15 0 0 1 30 0${circle(45, 27, 6)}M40 52a12 12 0 0 1 15-11`,
  progress: 'M12 52V38h10v14zM27 52V28h10v24zM42 52V16h10v36z',
  travel: 'M56 8L8 30l18 6 6 18zM56 8L26 36',
};

/** Interface glyphs. */
export const UI_ICON = {
  back: 'M40 12L20 32l20 20',
  sound: 'M12 26h10l12-10v32L22 38H12zM42 24a12 12 0 0 1 0 16M48 18a20 20 0 0 1 0 28',
  muted: 'M12 26h10l12-10v32L22 38H12zM40 26l14 14M54 26L40 40',
  refresh: 'M50 32a18 18 0 1 1-6-13.5M50 10v12H38',
  share: 'M32 8v32M20 20l12-12 12 12M14 36v16h36V36',
  save: 'M32 8v32M20 28l12 12 12-12M14 36v16h36V36',
  link: 'M26 38l12-12M22 42l-6 6a9 9 0 0 1-13-13l9-9a9 9 0 0 1 13 0M42 22l6-6a9 9 0 0 1 13 13l-9 9a9 9 0 0 1-13 0',
  qr: 'M10 10h16v16H10zM38 10h16v16H38zM10 38h16v16H10zM38 38h6v6h-6zM48 48h6v6h-6zM38 48h6v6h-6zM48 38h6v6h-6z',
  cards: 'M18 14h20v40H18zM28 10h20v40h-6',
  trophy:
    'M18 10h28v14a14 14 0 0 1-28 0zM18 16H8a10 10 0 0 0 10 10M46 16h10a10 10 0 0 1-10 10M32 38v10M22 56h20',
  lock: 'M18 28h28v26H18zM24 28v-7a8 8 0 0 1 16 0v7',
  chevron: 'M24 14l18 18-18 18',
} as const;

export type IconName =
  keyof typeof UI_ICON | 'wish:mood' | 'wish:social' | 'wish:progress' | 'wish:travel' | `card:${CardId}`;

const SVG_NS = 'http://www.w3.org/2000/svg';

export function iconPath(name: IconName): string {
  if (name.startsWith('card:')) return CARD_ICON[name.slice(5) as CardId];
  if (name.startsWith('wish:')) return WISH_ICON[name.slice(5) as keyof typeof WISH_ICON];
  return UI_ICON[name as keyof typeof UI_ICON];
}

/** An inline SVG drawing of `name`, stroked in the current text colour. */
export function icon(name: IconName, className?: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '3.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', iconPath(name));
  svg.append(path);
  return svg;
}
