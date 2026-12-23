import { Group, Vector3 } from 'three';
import { createMembrane } from '../../src/components/membrane';
import { blobShape, createDrifters, createParticles } from '../../src/components/particles';
import { createTubes, type TubePath } from '../../src/components/tubes';
import type { SceneContext } from '../../src/types';

export async function create(ctx: SceneContext) {
  const { palette, rng } = ctx;
  const root = new Group();
  const box = new Vector3(70, 40, 70);
  const paths: TubePath[] = Array.from({ length: 40 }, (_, b) => {
    const points: number[] = [];
    const radii: number[] = [];
    const p = new Vector3();
    const d = new Vector3(rng.gaussian(), rng.gaussian(), rng.gaussian()).normalize();
    for (let i = 0; i < 30; i++) {
      p.addScaledVector(d, 0.2);
      d.add(new Vector3(rng.gaussian(), rng.gaussian(), rng.gaussian()).multiplyScalar(0.15)).normalize();
      points.push(p.x, p.y, p.z);
      radii.push(0.12 * (1 - i / 32));
    }
    return { points, radii, branch: b };
  });
  root.add(
    createTubes(ctx, paths),
    createMembrane(ctx, { radius: 9, tint: palette.cell, edge: palette.bond }).mesh,
    createParticles(ctx, { count: 6000, box, colors: [palette.bond, palette.text] }),
    createDrifters(ctx, blobShape(ctx), { count: 120, box, size: [0.2, 0.35], clear: 12 }),
  );
  return { root };
}
