import { Group, IcosahedronGeometry, Mesh, MeshPhysicalMaterial, TorusKnotGeometry } from 'three';
import { patchMaterial } from '../../src/engine/materials';
import type { SceneContext } from '../../src/types';

/** Lighting and effects reference: glass, satin and glowing subjects at three depths. */
export async function create(ctx: SceneContext) {
  const root = new Group();
  const { track, palette, uniforms } = ctx;
  const add = (
    geometry: IcosahedronGeometry | TorusKnotGeometry,
    material: MeshPhysicalMaterial,
    x: number,
    z: number,
  ) => {
    const mesh = new Mesh(track.add(geometry), track.add(patchMaterial(material, uniforms)));
    mesh.position.set(x, 0, z);
    mesh.castShadow = mesh.receiveShadow = true;
    root.add(mesh);
  };
  add(
    new TorusKnotGeometry(4, 1.2, 256, 48),
    new MeshPhysicalMaterial({
      color: palette.protein,
      roughness: 0.35,
      clearcoat: 0.6,
      clearcoatRoughness: 0.3,
    }),
    0,
    0,
  );
  add(
    new IcosahedronGeometry(3, 24),
    new MeshPhysicalMaterial({ roughness: 0.05, transmission: 1, ior: 1.35, thickness: 0.6 }),
    -9,
    3,
  );
  add(
    new IcosahedronGeometry(3, 24),
    new MeshPhysicalMaterial({ color: 0, emissive: palette.reaction, emissiveIntensity: 1.6 }),
    12,
    -14,
  );
  return { root };
}
