import { BufferAttribute, BufferGeometry, Mesh, MeshPhysicalMaterial, Vector3 } from 'three';
import { type MaterialPatch, patchMaterial } from '../engine/materials';
import type { SceneContext } from '../types';

export interface TubePath {
  /** xyz packed centre line. */
  points: ArrayLike<number>;
  /** One radius per point. */
  radii: ArrayLike<number>;
  /** Path length from the root of the tree to the first point. */
  distance?: number;
  /** Stored in `aBranch`: a phase or class for the shader. */
  branch?: number;
}

/**
 * One merged mesh of tapered tubes with smooth frames.
 * Attributes: `aDistance` (from the root), `aBranch`, `aRadius`.
 */
export function buildTubes(paths: readonly TubePath[], sides = 8): BufferGeometry {
  let rings = 0;
  let spans = 0;
  for (const path of paths) {
    rings += path.radii.length;
    spans += path.radii.length - 1;
  }
  const row = sides + 1;
  const position = new Float32Array(rings * row * 3);
  const normal = new Float32Array(rings * row * 3);
  const distance = new Float32Array(rings * row);
  const branch = new Float32Array(rings * row);
  const radius = new Float32Array(rings * row);
  const index = new Uint32Array(spans * sides * 6);
  const p = new Vector3();
  const before = new Vector3();
  const after = new Vector3();
  const tangent = new Vector3();
  const u = new Vector3();
  const w = new Vector3();
  let v = 0;
  let k = 0;
  for (const path of paths) {
    const count = path.radii.length;
    let along = path.distance ?? 0;
    for (let i = 0; i < count; i++) {
      p.fromArray(path.points, i * 3);
      before.fromArray(path.points, Math.max(0, i - 1) * 3);
      after.fromArray(path.points, Math.min(count - 1, i + 1) * 3);
      tangent.subVectors(after, before);
      if (tangent.lengthSq() < 1e-12) tangent.set(0, 1, 0);
      tangent.normalize();
      if (i === 0) u.set(Math.abs(tangent.y) < 0.9 ? 0 : 1, Math.abs(tangent.y) < 0.9 ? 1 : 0, 0);
      // Parallel transport: carry the last frame along, so tubes never twist.
      u.addScaledVector(tangent, -u.dot(tangent));
      if (u.lengthSq() < 1e-8)
        u.set(tangent.y, tangent.z, tangent.x).addScaledVector(tangent, -u.dot(tangent));
      u.normalize();
      w.crossVectors(tangent, u);
      if (i > 0) along += p.distanceTo(before);
      const r = path.radii[i]!;
      for (let side = 0; side <= sides; side++, v++) {
        const a = (side / sides) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const nx = u.x * c + w.x * s;
        const ny = u.y * c + w.y * s;
        const nz = u.z * c + w.z * s;
        normal.set([nx, ny, nz], v * 3);
        position.set([p.x + nx * r, p.y + ny * r, p.z + nz * r], v * 3);
        distance[v] = along;
        branch[v] = path.branch ?? 0;
        radius[v] = r;
        if (i < count - 1 && side < sides) {
          index.set([v, v + 1, v + row, v + 1, v + row + 1, v + row], k);
          k += 6;
        }
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  geometry.setAttribute('aDistance', new BufferAttribute(distance, 1));
  geometry.setAttribute('aBranch', new BufferAttribute(branch, 1));
  geometry.setAttribute('aRadius', new BufferAttribute(radius, 1));
  geometry.setIndex(new BufferAttribute(index, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

const DEFAULT_PATCH: MaterialPatch = {
  key: 'tube',
  fragmentEmissive: `
float muEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.5);
totalEmissiveRadiance += diffuseColor.rgb * (0.08 + 0.7 * muEdge);`,
};

/** Tubes with a soft lit edge. Pass `patch` for pulses or motion; it can read `aDistance` and `aBranch`. */
export function createTubes(
  ctx: SceneContext,
  paths: readonly TubePath[],
  options: { sides?: number; material?: MeshPhysicalMaterial; patch?: MaterialPatch } = {},
): Mesh<BufferGeometry, MeshPhysicalMaterial> {
  const geometry = ctx.track.add(buildTubes(paths, options.sides));
  const base = options.material ?? new MeshPhysicalMaterial({ color: ctx.palette.protein, roughness: 0.45 });
  const material = ctx.track.add(patchMaterial(base, ctx.uniforms, options.patch ?? DEFAULT_PATCH));
  return new Mesh(geometry, material);
}
