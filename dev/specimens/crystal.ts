import { Group, Vector4 } from 'three';
import { createCrystal } from '../../src/components/crystal';
import type { SceneContext } from '../../src/types';

/** Paracetamol form I faces from data/sources (COD 2007205): normal and relative growth distance. */
const FACES = [
  [0.7894, 0.6046, 0.1063, 2.063],
  [-0.7894, 0.6046, -0.1063, 2.063],
  [-0.7894, -0.6046, -0.1063, 2.063],
  [0.7894, -0.6046, 0.1063, 2.063],
  [0, 0, 1, 1],
  [0, 0, -1, 1],
  [0, 0.7802, 0.6255, 1.5986],
  [0, 0.7802, -0.6255, 1.5986],
  [0, -0.7802, -0.6255, 1.5986],
  [0, -0.7802, 0.6255, 1.5986],
  [0.9018, 0, -0.4322, 1.806],
  [-0.9018, 0, 0.4322, 1.806],
] as const;

/** Odd seeds: a finished cluster. Even seeds: the same faces growing at different rates. */
export async function create(ctx: SceneContext) {
  const root = new Group();
  const growing = Number(new URLSearchParams(location.search).get('seed') ?? 1) % 2 === 0;
  const build = (scale: number, stretch: number, options = {}) => {
    const planes = FACES.map(([x, y, z, w], i) => {
      const length = Math.hypot(x, y, z);
      return new Vector4(x / length, y / length, z / length, w * scale * (i === 4 || i === 5 ? stretch : 1));
    });
    const crystal = createCrystal(ctx, planes, options);
    crystal.mesh.receiveShadow = true;
    root.add(crystal.mesh);
    return { ...crystal, offsets: planes.map((p) => p.w) };
  };
  const hero = build(3.6, 1.7);
  hero.mesh.rotation.set(-1.15, 0.2, 0.35);
  const rates = FACES.map(() => ctx.rng.range(0.6, 1.4));
  if (!growing) {
    const left = build(1.6, 2.6, { clarity: 0.5 });
    left.mesh.position.set(-11, -4, 3);
    left.mesh.rotation.set(-0.8, -0.5, 0.9);
    const right = build(3.6, 1.9, { clarity: 0.95, growthLines: 0.8 });
    right.mesh.position.set(12, -2, -8);
    right.mesh.rotation.set(0.4, 0.8, -0.5);
    right.mesh.scale.setScalar(0.7);
  }
  return {
    root,
    update(t: number) {
      if (!growing) return;
      const k = 0.5 - 0.5 * Math.cos((t * Math.PI) / 14);
      hero.setOffsets(hero.offsets.map((w, i) => w * (0.25 + 0.75 * k ** rates[i]!)));
    },
  };
}
