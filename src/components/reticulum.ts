import { type BufferGeometry, Color, Group, Mesh, Quaternion, Vector3 } from 'three';
import type { SceneContext } from '../types';
import { length, meshField } from './isosurface';
import { createInstances, createOrganicMaterial, fuse, Places } from './organic';

export interface Reticulum {
  root: Group;
  geometry: BufferGeometry;
}

/**
 * Rough endoplasmic reticulum: stacked sheets joined by helicoidal ramps, as in electron tomography,
 * studded with ribosomes. About 20 × 11 × 11 units, seen from +z and a little above.
 */
export async function createReticulum(ctx: SceneContext): Promise<Reticulum> {
  const { palette } = ctx;
  const rng = ctx.rng.fork();
  const pitch = 2.15;
  const thick = 0.27;
  const a = rng.range(0, 6);
  const b = rng.range(0, 6);
  const c = rng.range(0, 6);
  // Two ramps of opposite hand, so the sheets close again around the pair.
  const x0 = rng.range(-4.6, -3);
  const x1 = rng.range(3, 4.6);
  const z0 = rng.range(0.4, 1.6);
  const z1 = rng.range(-0.6, 0.8);
  const hand = rng.sign();
  const turn = (hand * pitch) / (Math.PI * 2);
  const field = (x: number, y: number, z: number) => {
    const warp =
      0.42 * Math.sin(x * 0.42 + a) +
      0.34 * Math.sin(z * 0.62 + b + x * 0.2) +
      0.12 * Math.sin(x * 1.1 + z * 0.9);
    const lift = y + warp + turn * (Math.atan2(z - z0, x - x0) - Math.atan2(z - z1, x - x1));
    const layer = Math.abs(lift - pitch * Math.round(lift / pitch));
    // Lower sheets reach further forward: a staircase that shows their tops.
    const depth = (z + 0.4 * y) / 4.9;
    const ragged =
      0.085 * Math.sin(x * 0.9 + y * 0.8 + c) +
      0.07 * Math.sin(x * 1.7 - y * 1.3 + a) +
      0.05 * Math.sin(z * 1.6 + y * 2 + b);
    const edge = (length(x / 9.6, Math.max(Math.abs(y) - 2.6, 0) / 3.4, depth) - 1 + ragged) * 4.6;
    // Lips are a little swollen, like the real edges of cisternae.
    const swell = 0.09 * Math.exp(-((edge + 0.35) ** 2) * 5);
    return length(layer, Math.max(edge, 0)) - thick - swell;
  };
  const geometry = await meshField(ctx, {
    min: new Vector3(-11, -6.2, -9.5),
    max: new Vector3(11, 6.2, 9.5),
    cell: 0.17,
    slack: 1.5,
    occlusion: 1.5,
    field,
    paint(x, y, _z, out) {
      out[0] = 0.5 + 0.35 * Math.sin(x * 0.3 + a) + 0.1 * y;
    },
  });
  const root = new Group();
  root.add(
    new Mesh(
      geometry,
      createOrganicMaterial(ctx, {
        color: palette.cell.clone().lerp(palette.protein, 0.15).multiplyScalar(0.2),
        second: palette.cell.clone().lerp(palette.bond, 0.8).multiplyScalar(0.27),
        edge: palette.cell.clone().lerp(palette.text, 0.25),
        glow: palette.cell.clone().lerp(palette.protein, 0.5),
        glowStrength: 0.07,
        gloss: 0.7,
        bump: [2.2, 0.02],
        // The lumen shows through as slow clouds of density.
        surface: 'base *= 0.72 + 0.5 * smoothstep(-0.6, 0.8, mu_snoise(vLocal * vec3(0.5, 0.9, 0.7)));',
      }),
    ),
  );
  await ctx.yield();

  // Large and small subunit with the cleft between them.
  const ribosome = await fuse(
    ctx,
    [
      { x: 0, y: 0.45, z: 0, r: 0.72, blend: 0 },
      { x: 0.42, y: 0.4, z: 0.25, r: 0.46, blend: 0 },
      { x: -0.45, y: 0.5, z: 0.1, r: 0.44, blend: 0 },
      { x: 0.1, y: 1.28, z: 0.05, r: 0.44, blend: 1 },
      { x: -0.4, y: 1.24, z: -0.08, r: 0.34, blend: 1 },
      { x: 0.5, y: 1.2, z: 0.1, r: 0.28, blend: 1 },
    ],
    0.19,
    0.14,
  );
  const places = new Places();
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const taken = new Set<number>();
  const p = new Vector3();
  const n = new Vector3();
  const spin = new Quaternion();
  const q = new Quaternion();
  const shade = new Color();
  const wanted = 1900;
  for (let tries = 0; tries < 22000 && places.count < wanted; tries++) {
    const at = rng.int(position.count);
    p.fromBufferAttribute(position, at);
    n.fromBufferAttribute(normal, at);
    // Ribosomes leave the sharp lips free and gather in patches.
    if (Math.abs(n.y) < 0.55) continue;
    if (Math.sin(p.x * 0.9 + c) * Math.sin(p.z * 1.1 + a) + 0.75 < rng.next()) continue;
    const cell = 0.48;
    const key =
      Math.round(p.x / cell) +
      64 +
      (Math.round(p.y / cell) + 64) * 128 +
      (Math.round(p.z / cell) + 64) * 16384;
    if (taken.has(key)) continue;
    taken.add(key);
    q.setFromUnitVectors(UP, n).multiply(spin.setFromAxisAngle(UP, rng.range(0, 6.28)));
    const bright = rng.range(0.75, 1.15);
    shade.setRGB(bright, bright, bright);
    places.add(p, rng.range(0.2, 0.245), q, shade, rng.next());
    if (places.count % 200 === 0) await ctx.yield();
  }
  root.add(
    createInstances(ctx, ribosome, places, {
      color: palette.protein.clone().multiplyScalar(0.75),
      second: palette.protein.clone().lerp(palette.text, 0.45).multiplyScalar(0.75),
      edge: palette.bond,
      glow: palette.protein,
      glowStrength: 0.12,
      gloss: 0.35,
      deform: 'p.y += 0.08 * uMotion * sin(uTime * 0.9 + phase * 6.283);',
    }),
  );
  return { root, geometry };
}

const UP = new Vector3(0, 1, 0);
