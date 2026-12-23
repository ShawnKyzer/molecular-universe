import { type BufferGeometry, Color, type Group, MeshPhysicalMaterial, Vector3 } from 'three';
import type { SceneContext } from '../types';
import { blobShape, createDrifters, createParticles, type Wave } from './particles';

/** Lumpy silhouette of a globular protein, cheap enough to instance by the hundred. */
export function globule(ctx: SceneContext, lumps = 11): BufferGeometry {
  const { rng } = ctx;
  const atoms = Array.from({ length: lumps }, () => ({
    x: rng.gaussian() * 0.55,
    y: rng.gaussian() * 0.7,
    z: rng.gaussian() * 0.55,
    r: rng.range(0.4, 0.75),
    color: '#ffffff',
  }));
  return blobShape(ctx, atoms, 3);
}

export interface AmbienceOptions {
  colors: readonly Color[];
  /** Colours of the far, blurred bodies. */
  distant?: readonly Color[];
  /** Far body shape; a globule by default, null for none. */
  shape?: BufferGeometry | null;
  dust?: number;
  bodies?: number;
  /** Passed on to the dust. */
  wave?: Wave;
}

/** The layers every scene shares: fine dust around the subject and dim bodies far behind it on all sides. */
export function addAmbience(ctx: SceneContext, root: Group, options: AmbienceOptions): void {
  const { palette } = ctx;
  root.add(
    createParticles(ctx, {
      count: options.dust ?? 5000,
      box: new Vector3(90, 60, 90),
      colors: options.colors,
      size: [0.03, 0.17],
      brightness: 0.9,
      ...(options.wave && { wave: options.wave }),
      ...(options.wave && { wave: options.wave }),
    }),
  );
  if (options.shape === null) return;
  const distant = options.distant ?? [
    palette.protein.clone().multiplyScalar(0.28),
    palette.genetic.clone().multiplyScalar(0.2),
    new Color(palette.bond).multiplyScalar(0.13),
  ];
  root.add(
    createDrifters(ctx, options.shape ?? globule(ctx), {
      count: options.bodies ?? 110,
      box: new Vector3(190, 110, 190),
      size: [1.2, 3.6],
      clear: 42,
      colors: distant,
      spin: 0.08,
      flow: new Vector3(0.25, 0.12, 0.1),
      material: new MeshPhysicalMaterial({ roughness: 0.75 }),
    }),
  );
}
