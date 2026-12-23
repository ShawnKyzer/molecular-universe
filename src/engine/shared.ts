import { Color, Vector2, Vector3 } from 'three';
import type { Palette, SceneUniforms } from '../types';

/**
 * Uniforms that every custom material shares by reference. The light rig and the stage write them once per
 * frame, so scenes never copy lighting values.
 */
export const shared = {
  uKeyDir: { value: new Vector3(0, 1, 0) },
  uKeyColor: { value: new Color() },
  uFillDir: { value: new Vector3(1, 0, 0) },
  uFillColor: { value: new Color() },
  uRimDir: { value: new Vector3(0, 0, -1) },
  uRimColor: { value: new Color() },
  uFogColor: { value: new Color() },
  uFogDensity: { value: 0 },
  uEnv: { value: 1 },
  uGlow: { value: new Color() },
  uStudioKey: { value: new Color() },
  uStudioCool: { value: new Color() },
  uStudioViolet: { value: new Color() },
  /** Drawing buffer size in pixels. */
  uResolution: { value: new Vector2(1, 1) },
};

export function applyPaletteToShared(palette: Palette): void {
  shared.uGlow.value.copy(palette.bond);
  shared.uStudioKey.value.copy(palette.text);
  shared.uStudioCool.value.copy(palette.bond);
  shared.uStudioViolet.value.copy(palette.genetic);
}

export function createSceneUniforms(): SceneUniforms {
  return { uTime: { value: 0 }, uPresence: { value: 1 }, uMotion: { value: 1 } };
}
