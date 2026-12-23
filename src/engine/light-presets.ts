import { Color, Vector3 } from 'three';
import type { LightPreset } from '../types';

export interface LightSpec {
  key: string;
  fill: string;
  rim: string;
  /** Towards the key light; need not be a unit vector. */
  keyDir: readonly [number, number, number];
  intensity?: number;
  env?: number;
  fogDensity?: number;
  shaft?: number;
}

/** Studio lighting for one scene. The defaults suit a solid subject seen from outside. */
export function lighting(spec: LightSpec): LightPreset {
  return {
    key: new Color(spec.key),
    fill: new Color(spec.fill),
    rim: new Color(spec.rim),
    keyDir: new Vector3(...spec.keyDir).normalize(),
    intensity: spec.intensity ?? 1,
    env: spec.env ?? 0.45,
    fogDensity: spec.fogDensity ?? 0.009,
    shaft: spec.shaft ?? 0.6,
  };
}
