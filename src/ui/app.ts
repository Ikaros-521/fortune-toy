/**
 * The screens and the flow between them. Every screen is a function of the current state that
 * returns an element, and `show()` swaps it in — no framework and no patching, because a reading is
 * one immutable object: once revealed, a result screen is drawn and never changes. The only
 * in-place updates are the card flips (so the flip can animate) and the sound toggle.
 *
 * Platform calls follow the budget spelled out in `platform/toy.ts`: one cloud read at startup,
 * one cloud write plus at most two rank submissions at a daily reveal, rank lists only when the
 * board is opened or refreshed.
 */

import {
  CARD_IDS,
  DECK_SIZE,
  MAX_NONCE,
  PICKS,
  POSITION_LABELS,
  WISH_IDS,
  cardOf,
  encodeToken,
  hitRate,
  makeDeal,
  moonPhaseName,
  readFortune,
  skyOf,
  streakState,
  summaryOf,
  tierLine,
  tierName,
  type CardId,
  type DailyRecord,
  type Deal,
  type Mode,
  type Progress,
  type Reading,
  type ReadingRef,
  type Sky,
  type WishId,
} from '../core';
import { TIER_ORDER, WEEKDAY_NAMES, WISHES } from '../data/words';
import { TIER_COLORS, UI, tierCaption } from '../data/ui';
import { BOARD_MONTH, BOARD_STREAK, ToyPlatform, type BoardId, type MyRank } from '../platform/toy';
import type { RankPeriod, RankRow } from '../platform/types';
import { copyText, downloadBlob } from '../platform/web';
import { Chimes } from './audio';
import { h, type Child } from './dom';
import { icon } from './icons';
import { drawPoster, posterBlob, posterDataUrl, posterFileName } from './poster';

export interface AppDeps {
  root: HTMLElement;
  doc: Document;
  win: Window;
  platform: ToyPlatform;
  progress: Progress;
  chimes: Chimes;
  /** The reading another player shared through the link, if the link carried one. */
  shared: Reading | null;
  /** Wall-clock milliseconds; the spread is seeded from the second the first card is turned. */
  now: () => number;
}

export type ScreenName = 'home' | 'wish' | 'pick' | 'result' | 'collection' | 'board';

type BoardTab = 'month' | 'streak';

interface BoardState {
  status: 'idle' | 'loading' | 'ready' | 'failed';
  rows: RankRow[];
  total: number | null;
  me: MyRank | null;
}

const idleBoard = (): BoardState => ({ status: 'idle', rows: [], total: null, me: null });

/** How long the third card stays visible before the result takes over. */
const REVEAL_DELAY_MS = 750;
/** The second board submission waits a moment so a reveal never reaches the platform as a burst. */
const STREAK_SUBMIT_DELAY_MS = 900;

/** Which line of a card each reading position quotes: 现状, 转机, 提醒. */
const LINE_KEYS = ['now', 'turn', 'remind'] as const;

export class App {
  private mode: Mode = 'daily';
  private wish: WishId = 'mood';
  /** Decided the moment the first card is turned, so a reload always deals a fresh spread. */
  private deal: Deal | null = null;
  private picks: number[] = [];
  private reading: Reading | null = null;
  /** The result on screen is someone else's shared reading: nothing is recorded or shared again. */
  private viewingShared = false;
  private linkShare: boolean | null = null;
  private current: ScreenName = 'home';
  private tab: BoardTab = 'month';
  private boards: Map<BoardTab, BoardState> = new Map([
    ['month', idleBoard()],
    ['streak', idleBoard()],
  ]);
  private revealTimer = 0;
  private lastHydrate: 'pending' | 'done' = 'pending';
  /** True while the result on screen was just produced, as opposed to reopened from the record. */
  private freshReveal = false;

  constructor(private readonly deps: AppDeps) {}

  /** Whether the platform offers the link-share card, as its SDK reports. */
  setLinkShare(canShare: boolean): void {
    this.linkShare = canShare;
  }

  show(screen: ScreenName): void {
    this.current = screen;
    const el =
      screen === 'home'
        ? this.homeScreen()
        : screen === 'wish'
          ? this.wishScreen()
          : screen === 'pick'
            ? this.pickScreen()
            : screen === 'result'
              ? this.resultScreen()
              : screen === 'collection'
                ? this.collectionScreen()
                : this.boardScreen();
    this.deps.root.replaceChildren(el);
    this.deps.win.scrollTo(0, 0);
    if (screen === 'result') this.animateResult(el);
    else this.freshReveal = false;
  }

  /** Reads the cloud copy once; the home screen is redrawn if that changed anything. */
  async hydrate(): Promise<void> {
    const source = await this.progress.hydrate();
    this.lastHydrate = source === 'unavailable' ? 'pending' : 'done';
    this.deps.chimes.muted = this.progress.current.muted;
    if (this.current === 'home') this.show('home');
  }

  /** A failed startup read is retried when the page becomes visible again. */
  async resume(): Promise<void> {
    await this.progress.flushRemote();
    if (this.lastHydrate === 'pending') await this.hydrate();
  }

  private get progress(): Progress {
    return this.deps.progress;
  }

  private get platform(): ToyPlatform {
    return this.deps.platform;
  }

  // ---------- shared parts ----------

  private soundButton(): HTMLElement {
    const muted = this.progress.current.muted;
    const label = muted ? UI.unmute : UI.mute;
    return h(
      'button',
      {
        class: 'iconbtn',
        'data-testid': 'sound',
        'data-sound': '',
        title: label,
        'aria-label': label,
        onclick: () => this.toggleMute(),
      },
      icon(muted ? 'muted' : 'sound'),
    );
  }

  private topBar(left?: Child, right?: Child): HTMLElement {
    return h(
      'header',
      { class: 'topbar' },
      left ?? h('span'),
      h('div', { style: { display: 'flex', gap: '8px' } }, right ?? null, this.soundButton()),
    );
  }

  private backButton(label: string, onClick: () => void, disabled = false): HTMLElement {
    return h(
      'button',
      {
        class: 'iconbtn',
        'data-testid': 'back',
        title: label,
        'aria-label': label,
        disabled: disabled || null,
        onclick: onClick,
      },
      icon('back'),
    );
  }

  private toggleMute(): void {
    const next = !this.progress.current.muted;
    this.progress.setMuted(next);
    this.deps.chimes.muted = next;
    if (!next) this.deps.chimes.tick();
    const label = next ? UI.unmute : UI.mute;
    for (const btn of this.deps.root.querySelectorAll<HTMLElement>('[data-sound]')) {
      btn.replaceChildren(icon(next ? 'muted' : 'sound'));
      btn.title = label;
      btn.setAttribute('aria-label', label);
    }
  }

  private toast(text: string): void {
    const el = h('div', { class: 'toast', role: 'status' }, text);
    this.deps.doc.body.append(el);
    this.deps.win.setTimeout(() => el.remove(), 2400);
  }

  private skyLine(sky: Sky): string {
    return `${moonPhaseName(sky.moonPhase)} · ${WEEKDAY_NAMES[sky.weekday] ?? ''} · ${sky.solarTerm}`;
  }

  private dateLine(dateKey: string, weekday: number): string {
    return UI.dateOf(
      UI.monthDay(Number(dateKey.slice(5, 7)), Number(dateKey.slice(8, 10))),
      WEEKDAY_NAMES[weekday] ?? '',
    );
  }

  private refOf(reading: Reading): ReadingRef {
    return {
      dateKey: reading.dateKey,
      userSeed: reading.userSeed,
      mode: reading.mode,
      nonce: reading.nonce,
      wish: reading.wish,
      picks: [...reading.picks],
    };
  }

  /** The achievement note shown next to a score on a board: the lifetime tier mix. */
  private tierNote(): string {
    const tiers = this.progress.current.tiers;
    const parts: string[] = [];
    TIER_ORDER.forEach((tier, i) => {
      const count = tiers[i] ?? 0;
      if (count > 0) parts.push(UI.tierCount(tierCaption(tier), count));
    });
    return [...parts.join(' · ')].slice(0, 200).join('');
  }

  // ---------- home ----------

  private homeScreen(): HTMLElement {
    const save = this.progress.current;
    const today = this.progress.today;
    const sky = skyOf(today, 480);
    const done = this.progress.todaysDaily() !== null;
    const streakText =
      streakState(save.daily?.date ?? null, today) === 'broken' ? UI.streak(0) : UI.streak(save.streak);
    return h(
      'main',
      { class: 'screen home', 'data-testid': 'screen-home' },
      this.topBar(),
      h('h1', { class: 'title' }, UI.title),
      h('p', { class: 'tagline' }, UI.tagline),
      h('p', { class: 'sky', 'data-testid': 'sky' }, this.skyLine(sky)),
      h(
        'div',
        { class: 'chips' },
        h('span', { class: 'chip', 'data-testid': 'streak' }, streakText),
        h('span', { class: 'chip gold', 'data-testid': 'points' }, UI.monthPoints(save.month.points)),
      ),
      this.deps.shared ? this.sharedBanner() : null,
      h(
        'button',
        {
          class: 'btn primary big',
          'data-testid': done ? 'view-daily' : 'start-daily',
          onclick: () => this.openDaily(),
        },
        h('span', { class: 'btn-title' }, done ? UI.viewDaily : UI.testDaily),
        h('span', { class: 'btn-sub' }, done ? UI.lockedHint : UI.dailyOnce),
      ),
      h(
        'button',
        { class: 'btn big', 'data-testid': 'start-free', onclick: () => this.start('free') },
        h('span', { class: 'btn-title' }, UI.free),
        h('span', { class: 'btn-sub' }, UI.freeHint),
      ),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          { class: 'btn', 'data-testid': 'open-collection', onclick: () => this.show('collection') },
          icon('cards'),
          UI.collection,
        ),
        h(
          'button',
          { class: 'btn', 'data-testid': 'open-board', onclick: () => this.openBoard() },
          icon('trophy'),
          UI.board,
        ),
      ),
      h(
        'footer',
        { class: 'footer' },
        this.platform.inside ? null : h('span', null, UI.offlineSave),
        h('span', null, UI.disclaimer),
      ),
    );
  }

  private sharedBanner(): HTMLElement {
    const reading = this.deps.shared;
    if (reading === null) return h('span');
    return h(
      'section',
      { class: 'shared', 'data-testid': 'shared' },
      h(
        'div',
        null,
        h('div', { class: 'shared-head' }, UI.sharedTitle),
        h(
          'div',
          { class: 'shared-sum' },
          UI.sharedSummary(tierCaption(reading.tier), reading.score, WISHES[reading.wish].name),
        ),
      ),
      h(
        'div',
        { class: 'shared-actions' },
        h(
          'button',
          { class: 'btn primary', 'data-testid': 'shared-view', onclick: () => this.viewShared() },
          UI.sharedDetail,
        ),
        h(
          'button',
          { class: 'btn', 'data-testid': 'shared-mine', onclick: () => this.dropShared() },
          UI.sharedMine,
        ),
      ),
    );
  }

  private viewShared(): void {
    if (this.deps.shared === null) return;
    this.reading = this.deps.shared;
    this.viewingShared = true;
    this.show('result');
  }

  /** The player moves on from a shared link: drop it from the address so it is not shared on again. */
  private dropShared(): void {
    this.deps.shared = null;
    try {
      this.deps.win.history.replaceState(null, '', this.deps.win.location.pathname);
    } catch {
      // A refused history write only leaves the old link in the address bar.
    }
    this.openDaily();
  }

  private openDaily(): void {
    const record = this.progress.todaysDaily();
    if (record !== null) {
      const reading = this.reconstruct(record);
      if (reading !== null) {
        this.reading = reading;
        this.viewingShared = false;
        this.show('result');
        return;
      }
    }
    this.start('daily');
  }

  /** Today's locked reading, rebuilt from the record so a reload shows the same result. */
  private reconstruct(record: DailyRecord): Reading | null {
    try {
      return readFortune(
        makeDeal(record.date, this.progress.current.seed, 'daily', record.nonce),
        record.wish,
        record.picks,
      );
    } catch {
      return null;
    }
  }

  private start(mode: Mode): void {
    this.cancelReveal();
    this.mode = mode;
    this.deal = null;
    this.picks = [];
    this.reading = null;
    this.viewingShared = false;
    this.show('wish');
  }

  // ---------- wish ----------

  private wishScreen(): HTMLElement {
    return h(
      'main',
      { class: 'screen', 'data-testid': 'screen-wish' },
      this.topBar(this.backButton(UI.back, () => this.show('home'))),
      h('h1', { class: 'result-title' }, UI.wishTitle),
      h('p', { class: 'result-date' }, UI.wishHint),
      h(
        'div',
        { class: 'wishes' },
        ...WISH_IDS.map((id) =>
          h(
            'button',
            { class: 'btn wish', 'data-testid': `wish-${id}`, onclick: () => this.chooseWish(id) },
            h('span', { class: 'wish-icon' }, icon(`wish:${id}`)),
            h(
              'span',
              { class: 'wish-text' },
              h('b', null, WISHES[id].name),
              h('span', null, WISHES[id].hint),
            ),
          ),
        ),
      ),
    );
  }

  private chooseWish(wish: WishId): void {
    this.wish = wish;
    this.deps.chimes.tick();
    this.show('pick');
  }

  // ---------- picking ----------

  private pickScreen(): HTMLElement {
    const grid = h('div', { class: 'grid', 'data-testid': 'grid' });
    for (let position = 0; position < DECK_SIZE; position++) {
      const card = h(
        'button',
        { class: 'card', 'data-testid': `card-${position}`, 'aria-label': UI.cardAt(position + 1) },
        h(
          'span',
          { class: 'card-inner' },
          h('span', { class: 'face down' }, icon('card:star')),
          h('span', { class: 'face up' }),
        ),
      );
      card.addEventListener('click', () => this.flip(position, card));
      grid.append(card);
    }
    // A screen redraw mid-attempt (sound toggle, resize) restores what was already turned.
    this.picks.forEach((position) => {
      const card = grid.children[position];
      if (card instanceof HTMLElement) this.dress(card, position);
    });
    const done = this.picks.length >= PICKS;
    return h(
      'main',
      { class: 'screen', 'data-testid': 'screen-pick' },
      this.topBar(this.backButton(UI.back, () => this.leavePick(), done)),
      h(
        'div',
        null,
        h('h1', { class: 'result-title' }, UI.pickTitle),
        h('p', { class: 'result-date' }, `${UI.wishOf}：${WISHES[this.wish].name}，${UI.pickHint}`),
      ),
      this.slots(),
      h('p', { class: 'picked', 'data-testid': 'picked' }, UI.picked(this.picks.length)),
      grid,
    );
  }

  private slots(): HTMLElement {
    return h(
      'div',
      { class: 'slots', 'data-testid': 'slots' },
      ...POSITION_LABELS.map((label, i) => {
        const position = this.picks[i];
        const id = position === undefined ? undefined : this.deal?.deck[position];
        return h(
          'div',
          { class: `slot${id === undefined ? '' : ' filled'}` },
          id === undefined ? h('span', { class: 'ctag' }, label) : icon(`card:${id}`),
        );
      }),
    );
  }

  private nonce(): number {
    return Math.floor(this.deps.now() / 1000) % MAX_NONCE;
  }

  private flip(position: number, card: HTMLElement): void {
    if (this.picks.length >= PICKS || this.picks.includes(position)) return;
    if (this.deal === null)
      this.deal = makeDeal(this.progress.today, this.progress.current.seed, this.mode, this.nonce());
    const lucky = this.deal.lucky.includes(this.deal.deck[position] as CardId);
    this.picks.push(position);
    this.dress(card, position);
    this.deps.chimes.flip();
    if (lucky) this.deps.chimes.hit();
    this.deps.root.querySelector('[data-testid="slots"]')?.replaceWith(this.slots());
    const counter = this.deps.root.querySelector<HTMLElement>('[data-testid="picked"]');
    if (counter) counter.textContent = UI.picked(this.picks.length);
    if (this.picks.length >= PICKS) {
      // Committed: the rest of the grid and the back button go quiet until the result arrives.
      for (const el of this.deps.root.querySelectorAll<HTMLElement>('.card')) {
        if (!this.picks.includes(Number(el.dataset.testid?.slice(5)))) el.classList.add('done');
      }
      const back = this.deps.root.querySelector<HTMLButtonElement>('[data-testid="back"]');
      if (back) back.disabled = true;
      this.revealTimer = this.deps.win.setTimeout(() => {
        this.revealTimer = 0;
        this.reveal();
      }, REVEAL_DELAY_MS);
    }
  }

  /** Fills a card's face and turns it over. */
  private dress(card: HTMLElement, position: number): void {
    const id = this.deal?.deck[position];
    if (id === undefined) return;
    const def = cardOf(id);
    const hit = this.deal?.lucky.includes(id) ?? false;
    const face = card.querySelector('.face.up');
    face?.replaceChildren(
      icon(`card:${id}`),
      h('span', { class: 'cname' }, def.name),
      h('span', { class: 'ctag' }, hit ? UI.hit : UI.miss),
    );
    card.classList.add('flipped', 'taken');
    card.classList.add(hit ? 'hit' : 'miss');
    card.setAttribute('aria-label', `${def.name} · ${hit ? UI.hit : UI.miss}`);
  }

  private leavePick(): void {
    this.cancelReveal();
    this.deal = null;
    this.picks = [];
    this.show('wish');
  }

  private cancelReveal(): void {
    if (this.revealTimer !== 0) {
      this.deps.win.clearTimeout(this.revealTimer);
      this.revealTimer = 0;
    }
  }

  private reveal(): void {
    const deal = this.deal;
    if (deal === null || this.picks.length !== PICKS) return;
    const reading = readFortune(deal, this.wish, this.picks);
    this.reading = reading;
    this.viewingShared = false;
    this.freshReveal = true;
    this.record(reading);
    this.deps.chimes.reveal(reading.tier);
    this.show('result');
  }

  /** Writes the reading into the record and publishes the two boards, all from the one user gesture. */
  private record(reading: Reading): void {
    const summary = summaryOf(reading);
    if (reading.mode === 'free') {
      this.progress.recordFree(summary);
      return;
    }
    if (!this.progress.canDaily()) return;
    const before = this.progress.current;
    this.progress.recordDaily(this.progress.today, summary);
    if (!this.platform.inside) return;
    const after = this.progress.current;
    void this.platform.submitMonth(after.month.points, this.tierNote());
    if (after.bestStreak > before.bestStreak) {
      this.deps.win.setTimeout(
        () => void this.platform.submitStreak(after.bestStreak),
        STREAK_SUBMIT_DELAY_MS,
      );
    }
  }

  // ---------- result ----------

  private resultScreen(): HTMLElement {
    const reading = this.reading;
    if (reading === null) return this.homeScreen();
    const tier = TIER_COLORS[reading.tier];
    const soft = `${tier}3D`;
    return h(
      'main',
      {
        class: 'screen result',
        'data-testid': 'screen-result',
        style: { '--tier': tier, '--tier-soft': soft },
      },
      this.topBar(this.viewingShared ? null : this.backButton(UI.back, () => this.show('home'))),
      h(
        'h1',
        { class: 'result-title' },
        this.viewingShared ? UI.sharedTitle : reading.mode === 'daily' ? UI.resultTitle : UI.freeTitle,
      ),
      h('p', { class: 'result-date' }, this.dateLine(reading.dateKey, reading.sky.weekday)),
      !this.viewingShared && !this.freshReveal && reading.mode === 'daily'
        ? h('p', { class: 'notice' }, UI.lockedHint)
        : null,
      h(
        'section',
        { class: 'tier-block' },
        h('div', { class: 'tier', 'data-testid': 'tier' }, tierName(reading.tier)),
        h('p', { class: 'tier-line' }, tierLine(reading.tier)),
        this.scoreRing(reading.score),
        h('p', { class: 'hits', 'data-testid': 'hits' }, UI.hits(reading.hits)),
      ),
      this.cardsSection(reading),
      this.aspectsSection(reading),
      this.itemsSection(reading),
      this.doDontSection(reading),
      h(
        'section',
        { class: 'section' },
        h('h2', { class: 'section-title' }, UI.adviceTitle),
        h('p', { class: 'advice' }, reading.advice),
        h('p', { class: 'skynote' }, reading.skyNote),
      ),
      this.luckySection(reading),
      this.actions(reading),
    );
  }

  private scoreRing(score: number): HTMLElement {
    const radius = 62;
    const circumference = 2 * Math.PI * radius;
    const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    ring.setAttribute('viewBox', '0 0 150 150');
    ring.setAttribute('aria-hidden', 'true');
    for (const [cls, offset] of [
      ['ring-track', '0'],
      ['ring-value', String(circumference)],
    ] as const) {
      const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      circle.setAttribute('class', cls);
      circle.setAttribute('cx', '75');
      circle.setAttribute('cy', '75');
      circle.setAttribute('r', String(radius));
      circle.setAttribute('stroke-dasharray', String(circumference));
      circle.setAttribute('stroke-dashoffset', offset);
      ring.append(circle);
    }
    const num = h('div', { class: 'ring-num', 'data-testid': 'score' }, '0');
    return h(
      'div',
      { class: 'ring', 'data-score': String(score), 'data-circumference': String(circumference) },
      ring,
      h('div', { class: 'ring-center' }, num, h('div', { class: 'ring-label' }, UI.score)),
    );
  }

  /** Fills the ring, counts the score up and grows the bars, one frame after the screen is in place. */
  private animateResult(root: HTMLElement): void {
    const reduce = this.deps.win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const ring = root.querySelector<HTMLElement>('[data-score]');
    const score = Number(ring?.dataset.score ?? 0);
    const circumference = Number(ring?.dataset.circumference ?? 0);
    const value = root.querySelector<SVGCircleElement>('.ring-value');
    const num = root.querySelector<HTMLElement>('[data-testid="score"]');
    const bars = [...root.querySelectorAll<HTMLElement>('.fill')];
    const paint = (p: number): void => {
      if (value) value.style.strokeDashoffset = String(circumference * (1 - (score / 100) * p));
      if (num) num.textContent = String(Math.round(score * p));
    };
    const grow = (): void => {
      for (const bar of bars) bar.style.width = `${bar.dataset.value ?? 0}%`;
    };
    if (reduce) {
      paint(1);
      grow();
      return;
    }
    this.deps.win.requestAnimationFrame(() => this.deps.win.requestAnimationFrame(grow));
    const started = this.deps.now();
    const step = (): void => {
      const p = Math.min(1, (this.deps.now() - started) / 1100);
      paint(1 - Math.pow(1 - p, 3));
      if (p < 1 && this.current === 'result') this.deps.win.requestAnimationFrame(step);
    };
    this.deps.win.requestAnimationFrame(step);
  }

  private cardsSection(reading: Reading): HTMLElement {
    return h(
      'section',
      { class: 'section' },
      h(
        'div',
        { class: 'cards' },
        ...reading.cards.map((card, i) =>
          h(
            'div',
            { class: `rcard${reading.lucky.includes(card.id) ? ' lucky' : ''}`, 'data-card': card.id },
            icon(`card:${card.id}`),
            h('span', { class: 'cname' }, card.name),
            h('span', { class: 'pos' }, POSITION_LABELS[i] ?? ''),
            h('span', { class: 'line' }, card.lines[LINE_KEYS[i] ?? 'now']),
          ),
        ),
      ),
    );
  }

  private aspectsSection(reading: Reading): HTMLElement {
    return h(
      'section',
      { class: 'section' },
      h('h2', { class: 'section-title' }, UI.aspectTitle),
      h(
        'div',
        { class: 'aspects', 'data-testid': 'aspects' },
        ...WISH_IDS.map((id) =>
          h(
            'div',
            { class: `aspect${id === reading.wish ? ' chosen' : ''}`, 'data-aspect': id },
            h('span', null, WISHES[id].name),
            h(
              'div',
              { class: 'track' },
              h('div', { class: 'fill', 'data-value': String(reading.aspects[id]) }),
            ),
            h('span', { class: 'val' }, String(reading.aspects[id])),
          ),
        ),
      ),
    );
  }

  private itemsSection(reading: Reading): HTMLElement {
    return h(
      'section',
      { class: 'items', 'data-testid': 'items' },
      h(
        'div',
        { class: 'item' },
        h('div', { class: 'k' }, UI.luckyColor),
        h(
          'div',
          { class: 'v' },
          h('span', { class: 'swatch', style: { background: reading.color.hex } }),
          reading.color.name,
        ),
      ),
      h(
        'div',
        { class: 'item' },
        h('div', { class: 'k' }, UI.luckyNumber),
        h('div', { class: 'v' }, String(reading.number)),
      ),
      h(
        'div',
        { class: 'item' },
        h('div', { class: 'k' }, UI.luckyTime),
        h('div', { class: 'v' }, reading.watch.name, h('small', null, reading.watch.span)),
      ),
      h(
        'div',
        { class: 'item' },
        h('div', { class: 'k' }, UI.luckyDirection),
        h('div', { class: 'v' }, reading.direction),
      ),
    );
  }

  private doDontSection(reading: Reading): HTMLElement {
    const row = (kind: 'do' | 'dont', title: string, words: string[]): HTMLElement =>
      h(
        'div',
        { class: `dd ${kind}` },
        h('span', { class: 'mark' }, title),
        h('span', { class: 'words' }, ...words.map((word) => h('span', null, word))),
      );
    return h(
      'section',
      { class: 'section' },
      h(
        'div',
        { class: 'dodont' },
        row('do', UI.doTitle, reading.do),
        row('dont', UI.dontTitle, reading.dont),
      ),
    );
  }

  private luckySection(reading: Reading): HTMLElement {
    const picked = new Set(reading.cards.map((card) => card.id));
    return h(
      'section',
      { class: 'section' },
      h('h2', { class: 'section-title' }, UI.luckyTitle),
      h(
        'div',
        { class: 'mini' },
        ...reading.lucky.map((id) =>
          h(
            'span',
            { class: `mini-card${picked.has(id) ? ' got' : ''}`, 'data-lucky': id },
            icon(`card:${id}`),
            cardOf(id).name,
          ),
        ),
      ),
    );
  }

  private actions(reading: Reading): HTMLElement {
    const inside = this.platform.inside;
    const buttons: HTMLElement[] = [
      h(
        'button',
        { class: 'btn', 'data-testid': 'save-image', onclick: () => void this.savePoster(reading) },
        icon('save'),
        inside ? UI.saveImage : UI.downloadImage,
      ),
    ];
    if (this.viewingShared) {
      buttons.push(
        h(
          'button',
          { class: 'btn primary', 'data-testid': 'shared-mine', onclick: () => this.dropShared() },
          UI.sharedMine,
        ),
      );
    } else if (inside && this.linkShare === true) {
      buttons.push(
        h(
          'button',
          { class: 'btn', 'data-testid': 'share', onclick: () => void this.shareLink(reading) },
          icon('share'),
          UI.share,
        ),
      );
    } else if (!inside) {
      buttons.push(
        h(
          'button',
          { class: 'btn', 'data-testid': 'copy-link', onclick: () => void this.copyLink(reading) },
          icon('link'),
          UI.copyLink,
        ),
      );
    }
    if (!this.viewingShared && reading.mode === 'free') {
      buttons.push(
        h(
          'button',
          { class: 'btn primary', 'data-testid': 'again', onclick: () => this.start('free') },
          UI.again,
        ),
      );
    }
    buttons.push(
      h('button', { class: 'btn', 'data-testid': 'home', onclick: () => this.show('home') }, UI.backHome),
    );
    const area = h(
      'section',
      { class: 'section', 'data-testid': 'actions' },
      h('div', { class: 'actions' }, ...buttons),
    );
    if (inside) {
      const qr = h('div', { class: 'qr', 'data-testid': 'qr' }, h('p', null, UI.qrTitle));
      area.append(qr);
      void this.platform.qrCode().then((out) => {
        if (out.ok && out.value.startsWith('data:image/'))
          qr.prepend(h('img', { src: out.value, alt: UI.qrTitle, width: 148, height: 148 }));
        else qr.remove();
      });
    }
    return area;
  }

  private posterText(reading: Reading): { dateLine: string; skyLine: string } {
    return {
      dateLine: this.dateLine(reading.dateKey, reading.sky.weekday),
      skyLine: this.skyLine(reading.sky),
    };
  }

  /** Album inside the app; a download on the open web; the image itself where neither exists. */
  private async savePoster(reading: Reading): Promise<void> {
    const dataUrl = posterDataUrl(drawPoster(reading, this.posterText(reading)));
    if (!dataUrl) {
      this.toast(UI.saveFailed);
      return;
    }
    if (this.platform.inside) {
      const out = await this.platform.saveImage(dataUrl, UI.saveHint);
      if (out.ok) {
        this.toast(UI.saveOk);
        return;
      }
      if (out.reason !== 'unsupported') {
        // `denied` is the player closing the permission prompt: nothing to explain.
        if (out.reason !== 'denied') this.toast(UI.saveFailed);
        return;
      }
      // The platform in a browser has no album bridge: show the picture for a long press.
      this.showPoster(dataUrl);
      return;
    }
    const blob = await posterBlob(drawPoster(reading, this.posterText(reading)));
    if (blob === null || !downloadBlob(this.deps.doc, blob, posterFileName(reading)))
      this.showPoster(dataUrl);
  }

  private showPoster(dataUrl: string): void {
    const close = (): void => overlay.remove();
    const overlay = h(
      'div',
      {
        class: 'overlay',
        role: 'dialog',
        'aria-label': UI.saveImage,
        onclick: (event: Event) => {
          if (event.target === overlay) close();
        },
      },
      h('img', { src: dataUrl, alt: UI.resultTitle }),
      h('p', null, UI.longPress),
      h('button', { class: 'btn primary', 'data-testid': 'overlay-close', onclick: close }, UI.close),
    );
    this.deps.doc.body.append(overlay);
  }

  private async shareLink(reading: Reading): Promise<void> {
    const out = await this.platform.shareLink(`index.html?r=${encodeToken(this.refOf(reading))}`);
    if (!out.ok && out.reason !== 'denied' && out.reason !== 'unsupported') this.toast(UI.shareFailed);
  }

  private async copyLink(reading: Reading): Promise<void> {
    const url = new URL(this.deps.win.location.href);
    url.searchParams.set('r', encodeToken(this.refOf(reading)));
    const ok = await copyText(this.deps.win.navigator, url.toString());
    this.toast(ok ? UI.copied : UI.copyFailed);
  }

  // ---------- collection ----------

  private collectionScreen(): HTMLElement {
    const save = this.progress.current;
    const rate = hitRate(save);
    const stat = (k: string, v: string, s?: string): HTMLElement =>
      h(
        'div',
        { class: 'stat' },
        h('div', { class: 'k' }, k),
        h('div', { class: 'v' }, v),
        s === undefined ? null : h('div', { class: 's' }, s),
      );
    return h(
      'main',
      { class: 'screen', 'data-testid': 'screen-collection' },
      this.topBar(this.backButton(UI.back, () => this.show('home'))),
      h('h1', { class: 'result-title' }, UI.collection),
      h(
        'div',
        { class: 'stats' },
        stat(UI.statsReadings, String(save.readings)),
        stat(
          UI.statsHitRate,
          rate === null ? '-' : `${Math.round(rate * 100)}%`,
          rate === null ? undefined : `${UI.statsHitTheory} · ${UI.statsHitPicks(save.hitPicks)}`,
        ),
        stat(UI.statsStreakBest, String(save.bestStreak)),
        stat(UI.statsDays, String(save.days)),
      ),
      h(
        'div',
        { class: 'tiers', 'data-testid': 'tiers' },
        ...TIER_ORDER.map((tier, i) => h('span', null, UI.tierCount(tierCaption(tier), save.tiers[i] ?? 0))),
      ),
      h(
        'div',
        { class: 'cardlist' },
        ...CARD_IDS.map((id, i) => {
          const seen = save.seen[i] ?? 0;
          const card = cardOf(id);
          return seen === 0
            ? h(
                'div',
                { class: 'ctile locked', 'data-card': id },
                icon(`card:${id}`),
                h('span', { class: 'times' }, UI.unseen),
              )
            : h(
                'div',
                { class: 'ctile', 'data-card': id, title: card.meaning },
                icon(`card:${id}`),
                h('span', { class: 'cname' }, card.name),
                h('span', { class: 'times' }, UI.seenTimes(seen)),
              );
        }),
      ),
    );
  }

  // ---------- board ----------

  private openBoard(): void {
    this.show('board');
    void this.loadBoard(this.tab);
  }

  private async loadBoard(tab: BoardTab): Promise<void> {
    const state = this.boards.get(tab);
    if (state === undefined || state.status !== 'idle') return;
    this.boards.set(tab, { ...state, status: 'loading' });
    if (this.current === 'board' && this.tab === tab) this.show('board');
    const board: BoardId = tab === 'month' ? BOARD_MONTH : BOARD_STREAK;
    const period: RankPeriod = tab === 'month' ? 'month' : 'all';
    const [list, mine] = await Promise.all([
      this.platform.board(board, period),
      this.platform.myRank(board, period),
    ]);
    this.boards.set(tab, {
      status: list.ok ? 'ready' : 'failed',
      rows: list.ok ? list.value.rows : [],
      total: list.ok ? list.value.total : null,
      me: mine.ok ? mine.value : null,
    });
    if (this.current === 'board') this.show('board');
  }

  private switchTab(tab: BoardTab): void {
    this.tab = tab;
    this.show('board');
    void this.loadBoard(tab);
  }

  private refreshBoard(): void {
    const tab = this.tab;
    const state = this.boards.get(tab);
    if (state !== undefined && state.status === 'loading') return;
    this.boards.set(tab, idleBoard());
    void this.loadBoard(tab);
  }

  private boardScreen(): HTMLElement {
    const back = this.backButton(UI.back, () => this.show('home'));
    if (!this.platform.inside) {
      return h(
        'main',
        { class: 'screen', 'data-testid': 'screen-board' },
        this.topBar(back),
        h('h1', { class: 'result-title' }, UI.board),
        h('p', { class: 'state' }, UI.boardWebOnly),
      );
    }
    const state = this.boards.get(this.tab) ?? idleBoard();
    const month = this.tab === 'month';
    const tabs = h(
      'div',
      { class: 'tabs', role: 'tablist' },
      ...(['month', 'streak'] as const).map((tab) =>
        h(
          'button',
          {
            class: 'tab',
            role: 'tab',
            'data-testid': `tab-${tab}`,
            'aria-selected': tab === this.tab ? 'true' : 'false',
            onclick: () => this.switchTab(tab),
          },
          tab === 'month' ? UI.boardMonth : UI.boardStreak,
        ),
      ),
    );
    const unit = month ? UI.boardUnitPoints : UI.boardUnitDays;
    let body: Child;
    if (state.status === 'loading' || state.status === 'idle')
      body = h('p', { class: 'state', role: 'status' }, UI.boardLoading);
    else if (state.status === 'failed') body = h('p', { class: 'state', role: 'alert' }, UI.boardUnavailable);
    else if (state.rows.length === 0) body = h('p', { class: 'state' }, UI.boardEmpty);
    else {
      body = h(
        'div',
        { class: 'ranks', 'data-testid': 'ranks' },
        ...state.rows.map((row) =>
          h(
            'div',
            { class: `rank${row.rank <= 3 ? ' top' : ''}`, 'data-rank': String(row.rank) },
            h('span', { class: 'no' }, String(row.rank)),
            h(
              'span',
              { class: 'avatar' },
              h('span', { 'aria-hidden': 'true' }, [...row.nickname][0] ?? '?'),
              row.avatar === ''
                ? null
                : h('img', {
                    src: row.avatar,
                    alt: '',
                    referrerpolicy: 'no-referrer',
                    loading: 'lazy',
                    onerror: (event: Event) => (event.currentTarget as HTMLElement).remove(),
                  }),
            ),
            h('span', { class: 'nick' }, row.nickname),
            h('span', { class: 'score' }, String(row.score), h('small', null, unit)),
          ),
        ),
      );
    }
    const me =
      state.status === 'ready' && state.me !== null
        ? state.me.ranked
          ? UI.boardMe(state.me.rank)
          : UI.boardMeNone
        : null;
    return h(
      'main',
      { class: 'screen', 'data-testid': 'screen-board' },
      this.topBar(
        back,
        h(
          'button',
          {
            class: 'iconbtn',
            'data-testid': 'refresh',
            title: UI.refresh,
            'aria-label': UI.refresh,
            onclick: () => this.refreshBoard(),
          },
          icon('refresh'),
        ),
      ),
      h('h1', { class: 'result-title' }, UI.board),
      tabs,
      h('p', { class: 'board-hint' }, month ? UI.boardMonthHint : UI.boardStreakHint),
      h(
        'div',
        { class: 'board-meta' },
        h(
          'span',
          { 'data-testid': 'participants' },
          state.total === null ? '' : UI.boardParticipants(state.total),
        ),
        me === null ? null : h('span', { 'data-testid': 'me' }, me),
      ),
      body,
    );
  }
}
