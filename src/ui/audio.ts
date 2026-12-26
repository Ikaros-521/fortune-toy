/**
 * A few synthesised chimes. No audio files, nothing loads, and a browser that refuses to play
 * (no gesture yet, muted device, missing API) simply stays silent — nothing here throws.
 */

import type { TierId } from '../core/ids';

type ContextCtor = new () => AudioContext;

export class Chimes {
  muted = false;
  private ctx: AudioContext | null = null;
  private broken = false;

  private context(): AudioContext | null {
    if (this.broken) return null;
    try {
      if (this.ctx === null) {
        const Ctor = (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: ContextCtor }).webkitAudioContext) as
          ContextCtor | undefined;
        if (Ctor === undefined) {
          this.broken = true;
          return null;
        }
        this.ctx = new Ctor();
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return this.ctx;
    } catch {
      this.broken = true;
      return null;
    }
  }

  private tone(freq: number, at: number, dur: number, peak: number, type: OscillatorType = 'sine'): void {
    const ctx = this.ctx;
    if (ctx === null) return;
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t0 = ctx.currentTime + at;
      osc.type = type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(peak, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.05);
    } catch {
      // A failed voice is silence, never an error screen.
    }
  }

  private ready(): boolean {
    return !this.muted && this.context() !== null;
  }

  /** A card is turned. */
  flip(): void {
    if (this.ready()) this.tone(520, 0, 0.09, 0.05, 'triangle');
  }

  /** The card turned was one of the lucky three. */
  hit(): void {
    if (!this.ready()) return;
    this.tone(784, 0, 0.22, 0.09);
    this.tone(1175, 0.08, 0.34, 0.07);
  }

  /** The reading is revealed; the arpeggio climbs with the tier. */
  reveal(tier: TierId): void {
    if (!this.ready()) return;
    const steps: Record<TierId, number[]> = {
      great: [523, 659, 784, 1047, 1319],
      good: [523, 659, 784, 1047],
      mid: [523, 659, 784],
      small: [494, 587, 740],
      even: [440, 523],
    };
    steps[tier].forEach((freq, i) => this.tone(freq, i * 0.11, 0.5, 0.08));
  }

  /** A small acknowledgement for an ordinary action. */
  tick(): void {
    if (this.ready()) this.tone(660, 0, 0.06, 0.035, 'triangle');
  }
}
