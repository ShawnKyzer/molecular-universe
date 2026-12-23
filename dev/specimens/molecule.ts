import { Group } from 'three';
import { createMolecule, loadMolecule, type MoleculeStyle } from '../../src/components/molecule';
import type { SceneContext } from '../../src/types';

export async function create(ctx: SceneContext) {
  const root = new Group();
  const styles: MoleculeStyle[] = ['ball-stick', 'glass', 'space-fill'];
  const keys = new URLSearchParams(location.search).get('keys')?.split(',') ?? [
    'caffeine',
    'atp',
    'cholesterol',
  ];
  const items = await Promise.all(
    keys.map(async (key, i) => {
      const molecule = createMolecule(ctx, await loadMolecule(ctx, key), {
        style: styles[i],
        scale: 1.6,
        refraction: styles[i] === 'glass',
      });
      molecule.root.position.x = (i - 1) * 16;
      root.add(molecule.root);
      return molecule;
    }),
  );
  return {
    root,
    update(t: number) {
      for (const m of items) m.root.rotation.set(0.4, t * 0.15, 0);
    },
  };
}
