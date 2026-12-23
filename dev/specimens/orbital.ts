import { type Color, Group, IcosahedronGeometry, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { createDensityCloud, createOrbital, type OrbitalState } from '../../src/components/orbital';
import { patchMaterial } from '../../src/engine/materials';
import type { CameraPose, SceneContext } from '../../src/types';

const TOURS: OrbitalState[][] = [
  [
    { n: 2, l: 1, m: 0 },
    { n: 3, l: 2, m: 0 },
    { n: 4, l: 3, m: 0 },
    { n: 1, l: 0, m: 0 },
  ],
  [
    { n: 3, l: 2, m: 2 },
    { n: 4, l: 3, m: -2 },
    { n: 4, l: 3, m: 3 },
    { n: 3, l: 1, m: 1 },
  ],
];

/** Seed 1 and 2: a tour of orbitals, 6 s each. Seed 3: water. Add `inside` to the query to fly inside. */
export async function create(ctx: SceneContext) {
  const root = new Group();
  const query = new URLSearchParams(location.search);
  const seed = Number(query.get('seed') ?? 1);
  const pose = (t: number, out: CameraPose) => {
    // The cloud writes no depth, so a wide lens would blur it with the background behind it.
    out.aperture = 0;
    if (query.has('inside')) out.position.set(1, 2, 6 - t * 0.2);
  };
  const ball = (radius: number, color: Color) => {
    const mesh = new Mesh(
      ctx.track.add(new IcosahedronGeometry(radius, 12)),
      ctx.track.add(patchMaterial(new MeshStandardMaterial({ color, roughness: 0.4 }), ctx.uniforms)),
    );
    root.add(mesh);
    return mesh;
  };
  if (seed === 3) {
    const { palette } = ctx;
    const oxygen = { position: new Vector3(), radius: 1.7, color: palette.protein, weight: 1.6 };
    const hydrogens = [-1, 1].map((side) => ({
      side,
      position: new Vector3(),
      radius: 1.2,
      color: palette.text,
      weight: 1.1,
    }));
    const cloud = createDensityCloud(ctx, [oxygen, ...hydrogens]);
    root.add(cloud.mesh);
    const nuclei = [ball(0.45, palette.protein), ball(0.25, palette.text), ball(0.25, palette.text)];
    return {
      root,
      pose,
      update(t: number) {
        // The two bonds form as the hydrogens arrive at 104.5 degrees.
        const reach = 4.2 + 3.4 * Math.exp(-t * 0.35);
        for (const { side, position } of hydrogens) {
          const angle = (side * 104.5 * Math.PI) / 360;
          position.set(Math.sin(angle) * reach, -Math.cos(angle) * reach, 0);
        }
        [oxygen, ...hydrogens].forEach((atom, i) => nuclei[i]!.position.copy(atom.position));
      },
    };
  }
  const tour = TOURS[(seed - 1) % 2]!;
  const orbital = createOrbital(ctx, { from: tour[0]! });
  orbital.mesh.rotation.set(-1.2, 0, 0.3);
  root.add(orbital.mesh);
  // Opaque depth in front of and behind the cloud.
  ball(1, ctx.palette.reaction).position.set(5, 2, 13);
  ball(2, ctx.palette.cell).position.set(-6, 3, -14);
  return {
    root,
    pose,
    update(t: number) {
      const leg = Math.max(0, Math.floor(t / 6));
      orbital.setStates(tour[leg % 4]!, tour[(leg + 1) % 4]!);
      const k = Math.min(1, Math.max(0, (t / 6 - leg - 0.6) / 0.4));
      orbital.setMix(k * k * (3 - 2 * k));
    },
  };
}
