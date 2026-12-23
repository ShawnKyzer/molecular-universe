import type { QualityTier, TierName } from '../types';

export const TIER_NAMES: readonly TierName[] = ['low', 'medium', 'high', 'ultra'];

export const TIERS: Readonly<Record<TierName, QualityTier>> = {
  low: { name: 'low', particles: 0.3, dofTaps: 0, raySteps: 32, transmission: 0.35, shadows: 0 },
  medium: { name: 'medium', particles: 0.6, dofTaps: 16, raySteps: 48, transmission: 0.5, shadows: 1024 },
  high: { name: 'high', particles: 1, dofTaps: 32, raySteps: 72, transmission: 0.75, shadows: 2048 },
  ultra: { name: 'ultra', particles: 1.5, dofTaps: 32, raySteps: 96, transmission: 1, shadows: 2048 },
};

export const RENDER_SCALES = [1, 0.85, 0.7, 0.6] as const;

/** Drawing buffer pixels are capped at 4K. */
export const MAX_PIXELS = 8_300_000;
