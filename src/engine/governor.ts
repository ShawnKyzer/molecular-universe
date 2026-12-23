import type { TierName } from '../types';
import { RENDER_SCALES, TIER_NAMES } from './quality';

export interface QualityChange {
  tier: TierName;
  scale: number;
}

const WINDOW = 60;
const SLOW_MS = 14.5;
const FAST_MS = 8;
/** Without a GPU timer only frame time is known; at 60 Hz it never drops below 16.7 ms. */
const SLOW_FRAME_MS = 18.5;
const COOLDOWN_MS = 20_000;
/** A level that was too slow is not tried again for this long. */
const CEILING_MS = 180_000;

/** Levels from best to worst: render scale drops first, then the tier at the lowest scale. */
const LEVELS: readonly QualityChange[] = [
  { tier: 'ultra', scale: 1 },
  ...RENDER_SCALES.map((scale): QualityChange => ({ tier: 'high', scale })),
  { tier: 'medium', scale: 0.6 },
  { tier: 'low', scale: 0.6 },
];

/** Picks render scale and tier from measured load, with hysteresis so quality never flickers. */
export class Governor {
  #level: number;
  #samples: number[] = [];
  #slowWindows = 0;
  #fastWindows = 0;
  #lastChange = Number.NEGATIVE_INFINITY;
  #ceiling = 0;
  #ceilingUntil = 0;

  constructor(start: TierName = 'high') {
    this.#level = LEVELS.findIndex((level) => level.tier === start);
    if (this.#level < 0) throw new RangeError(`unknown tier ${TIER_NAMES.join(', ')}`);
  }

  get level(): QualityChange {
    return LEVELS[this.#level]!;
  }

  /** Feed one frame. Do not call during transitions. */
  sample(gpuMs: number | null, frameMs: number, now: number): QualityChange | null {
    this.#samples.push(gpuMs ?? (frameMs > SLOW_FRAME_MS ? SLOW_MS + 1 : Math.min(frameMs, SLOW_MS)));
    if (this.#samples.length < WINDOW) return null;
    const median = this.#samples.toSorted((a, b) => a - b)[WINDOW / 2]!;
    this.#samples.length = 0;
    this.#slowWindows = median > SLOW_MS ? this.#slowWindows + 1 : 0;
    this.#fastWindows = median < FAST_MS ? this.#fastWindows + 1 : 0;
    if (now - this.#lastChange < COOLDOWN_MS) return null;

    if (this.#slowWindows >= 2 && this.#level < LEVELS.length - 1) {
      this.#ceiling = this.#level + 1;
      this.#ceilingUntil = now + CEILING_MS;
      return this.#change(this.#level + 1, now);
    }
    const best = now < this.#ceilingUntil ? this.#ceiling : 0;
    if (this.#fastWindows >= 10 && this.#level > best) return this.#change(this.#level - 1, now);
    return null;
  }

  #change(level: number, now: number): QualityChange {
    this.#level = level;
    this.#lastChange = now;
    this.#slowWindows = 0;
    this.#fastWindows = 0;
    return this.level;
  }
}
