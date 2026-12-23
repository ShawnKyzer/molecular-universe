import { Group } from 'three';
import { createMolecule, proteinAtoms } from '../../src/components/molecule';
import { createRibbon } from '../../src/components/ribbon';
import { createSurface } from '../../src/components/surface';
import type { SceneContext } from '../../src/types';

/** Ribbon, unfolded ribbon, atoms, and surfaces of one protein side by side (`&id=1ema`). */
export async function create(ctx: SceneContext) {
  const root = new Group();
  const id = new URLSearchParams(location.search).get('id') ?? '1ubq';
  const [protein, mesh, frames] = await Promise.all([
    ctx.assets.load(id),
    ctx.assets.load(`${id}-surface`),
    ctx.assets.load('1ubq-unfold'),
  ]);
  const scale = 7 / (protein.meta.radius as number);
  const ribbon = createRibbon(ctx, protein, { scale });
  ribbon.mesh.position.x = -18;
  const second = id === '1ubq' ? createRibbon(ctx, protein, { scale, frames }) : null;
  const atoms = createMolecule(ctx, proteinAtoms(protein), { scale, detail: 4 });
  atoms.root.position.x = 0;
  const solid = createSurface(ctx, mesh, { scale, color: ctx.palette.protein, accent: ctx.palette.bond });
  solid.root.position.x = 18;
  solid.tagGlow = 1;
  root.add(ribbon.mesh, atoms.root, solid.root);
  if (second) {
    second.mesh.position.set(0, 0, -20);
    root.add(second.mesh);
  }
  return {
    root,
    update(t: number) {
      const k = (t % 12) / 12;
      if (second) second.unfold = k;
      solid.reveal = t < 6 ? 1 : k;
      solid.opacity = t < 12 ? 1 : 0.25;
      atoms.grow = t < 6 ? 1 : k;
      for (const o of [ribbon.mesh, atoms.root, solid.root]) o.rotation.y = t * 0.1;
    },
    pose(_t: number, out: import('../../src/types').CameraPose) {
      out.position.set(0, 6, 46);
      out.focus = 46;
    },
  };
}
