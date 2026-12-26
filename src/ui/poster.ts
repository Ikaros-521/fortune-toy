/**
 * The shareable result poster, drawn on a canvas so it becomes one JPEG: no network, no font
 * download, and exactly the numbers the screen shows. Cards reuse the same path data as the icons
 * on the page, through `Path2D`.
 */

import { TIER_COLORS, UI, tierCaption } from '../data/ui';
import { POSITION_LABELS } from '../core/ids';
import { tierLine, type Reading } from '../core/fortune';
import { WISHES } from '../data/words';
import { iconPath } from './icons';

export const POSTER_WIDTH = 750;
export const POSTER_HEIGHT = 1334;

const MARGIN = 56;
const FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif';
const INK = '#F3F1EA';
const MUTED = '#A9A6C2';
const GOLD = '#E8B84A';

export interface PosterText {
  /** e.g. `12月26日 · 周六`. */
  dateLine: string;
  /** e.g. `残月 · 周六 · 冬至`. */
  skyLine: string;
}

type Align = CanvasTextAlign;

function font(size: number, weight = 400): string {
  return `${weight} ${size}px ${FONT}`;
}

function label(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  color: string,
  align: Align = 'left',
  weight = 400,
): void {
  ctx.font = font(size, weight);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, x, y);
}

/** Greedy wrap by character, which is how Chinese text breaks anyway. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = [];
  let rest = [...text];
  ctx.font = font(30);
  while (rest.length > 0 && lines.length < maxLines) {
    let n = rest.length;
    while (n > 1 && ctx.measureText(rest.slice(0, n).join('')).width > maxWidth) n -= 1;
    lines.push(rest.slice(0, n).join(''));
    rest = rest.slice(n);
  }
  return lines;
}

function rule(ctx: CanvasRenderingContext2D, y: number): void {
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(MARGIN, y);
  ctx.lineTo(POSTER_WIDTH - MARGIN, y);
  ctx.stroke();
}

function strokeIcon(
  ctx: CanvasRenderingContext2D,
  name: Parameters<typeof iconPath>[0],
  cx: number,
  cy: number,
  size: number,
  color: string,
): void {
  if (typeof Path2D !== 'function') return;
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(size / 64, size / 64);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(new Path2D(iconPath(name)));
  ctx.restore();
}

function paint(ctx: CanvasRenderingContext2D, reading: Reading, text: PosterText): void {
  const tier = TIER_COLORS[reading.tier];
  const cx = POSTER_WIDTH / 2;

  // Night-sky backdrop with a glow in the tier colour behind the tier glyph.
  const bg = ctx.createLinearGradient(0, 0, 0, POSTER_HEIGHT);
  bg.addColorStop(0, '#1A2142');
  bg.addColorStop(0.55, '#141A33');
  bg.addColorStop(1, '#0F1428');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, POSTER_WIDTH, POSTER_HEIGHT);
  const glow = ctx.createRadialGradient(cx, 290, 20, cx, 290, 420);
  glow.addColorStop(0, `${tier}55`);
  glow.addColorStop(1, `${tier}00`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, POSTER_WIDTH, 640);

  // Header.
  label(ctx, UI.title, MARGIN, 78, 40, GOLD, 'left', 700);
  label(ctx, text.dateLine, POSTER_WIDTH - MARGIN, 78, 28, MUTED, 'right');
  label(ctx, text.skyLine, MARGIN, 126, 28, MUTED);
  rule(ctx, 156);

  // Tier, line and score.
  label(ctx, tierCaption(reading.tier), cx, 356, 170, tier, 'center', 800);
  label(ctx, tierLine(reading.tier), cx, 418, 34, INK, 'center');

  ctx.font = font(124, 800);
  const scoreText = String(reading.score);
  const scoreWidth = ctx.measureText(scoreText).width;
  ctx.font = font(30, 400);
  const unitWidth = ctx.measureText(UI.score).width;
  const gap = 16;
  const startX = cx - (scoreWidth + gap + unitWidth) / 2;
  label(ctx, scoreText, startX, 540, 124, INK, 'left', 800);
  label(ctx, UI.score, startX + scoreWidth + gap, 540, 30, MUTED, 'left');

  label(
    ctx,
    `${UI.wishOf} · ${WISHES[reading.wish].name} · ${UI.hits(reading.hits)}`,
    cx,
    592,
    30,
    MUTED,
    'center',
  );

  // The three cards.
  const column = (POSTER_WIDTH - MARGIN * 2) / 3;
  reading.cards.forEach((card, i) => {
    const middle = MARGIN + column * (i + 0.5);
    const cardColor = card.color.hex;
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(middle - 92, 636, 184, 196, 22);
    else ctx.rect(middle - 92, 636, 184, 196);
    ctx.fill();
    strokeIcon(ctx, `card:${card.id}` as const, middle, 712, 84, cardColor);
    label(ctx, card.name, middle, 796, 36, INK, 'center', 700);
    label(ctx, POSITION_LABELS[i] ?? '', middle, 828, 24, MUTED, 'center');
  });
  rule(ctx, 870);

  // Lucky items in a 2 × 2 grid.
  const items: { name: string; value: string; swatch?: string }[] = [
    { name: UI.luckyColor, value: reading.color.name, swatch: reading.color.hex },
    { name: UI.luckyNumber, value: String(reading.number) },
    { name: UI.luckyTime, value: reading.watch.name },
    { name: UI.luckyDirection, value: reading.direction },
  ];
  items.forEach((item, i) => {
    const x = MARGIN + (i % 2) * 330;
    const y = 922 + Math.floor(i / 2) * 104;
    label(ctx, item.name, x, y, 26, MUTED);
    let valueX = x;
    if (item.swatch !== undefined) {
      ctx.fillStyle = item.swatch;
      ctx.beginPath();
      ctx.arc(x + 18, y + 34, 18, 0, Math.PI * 2);
      ctx.fill();
      valueX = x + 52;
    }
    label(ctx, item.value, valueX, y + 46, 38, INK, 'left', 700);
  });
  rule(ctx, 1116);

  // 宜 / 忌.
  const line = (title: string, words: string[], y: number): void => {
    label(ctx, title, MARGIN, y, 32, GOLD, 'left', 700);
    label(ctx, words.join('　'), MARGIN + 52, y, 30, INK);
  };
  line(UI.doTitle, reading.do, 1158);
  line(UI.dontTitle, reading.dont, 1204);

  // Advice, wrapped to at most two lines. Its label is three characters wide, so the text starts
  // past the measured label rather than at the one-character indent the lines above can use.
  ctx.font = font(32, 700);
  const adviceX = MARGIN + ctx.measureText(UI.adviceTitle).width + 28;
  label(ctx, UI.adviceTitle, MARGIN, 1252, 32, GOLD, 'left', 700);
  wrap(ctx, reading.advice, POSTER_WIDTH - MARGIN - adviceX, 2).forEach((row, i) =>
    label(ctx, row, adviceX, 1252 + i * 40, 30, INK),
  );

  label(ctx, UI.posterFooter, cx, POSTER_HEIGHT - 14, 22, MUTED, 'center');
}

/** Builds the poster. A canvas without a 2D context comes back blank rather than failing. */
export function drawPoster(reading: Reading, text: PosterText): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = POSTER_WIDTH;
  canvas.height = POSTER_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (ctx) paint(ctx, reading, text);
  return canvas;
}

/** A JPEG data URL of the poster, or an empty string if the canvas refuses to export. */
export function posterDataUrl(canvas: HTMLCanvasElement): string {
  try {
    return canvas.toDataURL('image/jpeg', 0.9);
  } catch {
    return '';
  }
}

/** The poster as a JPEG blob, for the browser download path. */
export function posterBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.9);
    } catch {
      resolve(null);
    }
  });
}

export function posterFileName(reading: Reading): string {
  return `fortune-${reading.dateKey}.jpg`;
}
