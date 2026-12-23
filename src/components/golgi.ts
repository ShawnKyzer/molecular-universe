import { type BufferGeometry, Color, Group, Mesh, Quaternion, Vector3 } from 'three';
import type { SceneContext } from '../types';
import { length, meshField, smin } from './isosurface';
import { ball, createInstances, createOrganicMaterial, fuse, Places } from './organic';

export interface Golgi {
  root: Group;
  geometry: BufferGeometry;
}

/**
 * Golgi apparatus: curved stacked cisternae with swollen, budding rims, and vesicles that leave them.
 * About 17 units wide and 9 high; receives from below (green) and ships from above (cyan to violet).
 */
export async function createGolgi(ctx: SceneContext): Promise<Golgi> {
  const { palette } = ctx;
  const rng = ctx.rng.fork();
  const layers = 6;
  const pitch = 1.16;
  const curve = 0.034;
  const cisternae = Array.from({ length: layers }, (_, i) => {
    const middle = 1 - Math.abs(i - 2.4) / 3.4;
    const radius = 5 + 2.6 * middle + rng.range(-0.35, 0.35);
    const phase = rng.range(0, 6);
    const buds = Array.from({ length: 9 }, () => {
      const angle = rng.range(0, Math.PI * 2);
      const r = radius + rng.range(0, 0.45);
      return {
        x: r * Math.cos(angle),
        z: r * Math.sin(angle) * 0.72,
        y: rng.range(-0.12, 0.2),
        r: rng.range(0.34, 0.54),
      };
    });
    // Openings near the rim, where the sheet breaks into tubes.
    const holes = Array.from({ length: 7 }, () => {
      const angle = rng.range(0, Math.PI * 2);
      const r = radius - rng.range(0.9, 1.7);
      return { x: r * Math.cos(angle), z: r * Math.sin(angle) * 0.72, r: rng.range(0.22, 0.42) };
    });
    return { y: (i - (layers - 1) / 2) * pitch, radius, phase, buds, holes };
  });
  const cup = (x: number, z: number) => curve * (x * x + z * z * 1.3);
  const field = (x: number, y: number, z: number) => {
    const h = y + 1.6 - cup(x, z);
    const near = Math.round(h / pitch + (layers - 1) / 2);
    const s = cisternae[Math.max(0, Math.min(layers - 1, near))]!;
    const angle = Math.atan2(z / 0.72, x);
    const radial = length(x, z / 0.72);
    const rim =
      s.radius +
      0.3 * Math.sin(angle * 3 + s.phase) +
      0.2 * Math.sin(angle * 7 + s.phase * 2) +
      0.1 * Math.sin(angle * 13);
    const edge = (radial - rim) * 0.85;
    let beyond = Math.max(edge, 0);
    for (const hole of s.holes) {
      const inside = hole.r + 0.24 - length(x - hole.x, z - hole.z);
      if (inside > beyond) beyond = inside;
    }
    const wave = 0.11 * Math.sin(x * 0.8 + s.phase) + 0.1 * Math.sin(z * 1.1 + x * 0.5 + s.phase * 3);
    const thick = 0.19 + 0.15 * Math.exp(-((edge + 0.45) ** 2) * 2.2);
    let d = length(h - s.y - wave, beyond) - thick;
    if (edge > -1.4)
      for (const bud of s.buds) d = smin(d, length(x - bud.x, h - s.y - bud.y, z - bud.z) - bud.r, 0.3);
    return d;
  };
  const geometry = await meshField(ctx, {
    min: new Vector3(-9.6, -6, -7.2),
    max: new Vector3(9.6, 6.2, 7.2),
    cell: 0.15,
    slack: 1.6,
    occlusion: 1.6,
    field,
    paint(x, y, z, out) {
      out[0] = Math.min(1, Math.max(0, (y + 1.6 - cup(x, z)) / (layers * pitch) + 0.5));
    },
  });
  const root = new Group();
  const first = palette.cell.clone().lerp(palette.bond, 0.15).multiplyScalar(0.38);
  const last = palette.bond.clone().lerp(palette.genetic, 0.6).multiplyScalar(0.42);
  root.add(
    new Mesh(
      geometry,
      createOrganicMaterial(ctx, {
        color: first,
        second: last,
        edge: palette.bond.clone().lerp(palette.text, 0.35),
        glow: palette.bond.clone().lerp(palette.protein, 0.4),
        glowStrength: 0.08,
        gloss: 0.8,
        bump: [1.5, 0.014],
        surface: 'base *= 0.7 + 0.55 * smoothstep(-0.7, 0.8, mu_snoise(vLocal * vec3(0.55, 1.4, 0.7)));',
      }),
    ),
  );
  await ctx.yield();

  // Vesicles swell on the rim, let go, and drift outwards until they fade into the distance.
  const vesicles = new Places();
  const cargo = new Places();
  const p = new Vector3();
  const out = new Vector3();
  const turn = new Quaternion();
  const shade = new Color();
  const gold = palette.reaction.clone().multiplyScalar(0.6);
  for (const [i, s] of cisternae.entries()) {
    for (let k = 0; k < 13; k++) {
      const angle = rng.range(0, Math.PI * 2);
      const r = s.radius + 0.35;
      p.set(r * Math.cos(angle), 0, r * Math.sin(angle) * 0.72);
      p.y = s.y - 1.6 + cup(p.x, p.z);
      out.set(Math.cos(angle), 0.12 + 0.16 * (i - 2), Math.sin(angle) * 0.8).normalize();
      turn.setFromUnitVectors(OUT, out);
      shade
        .copy(first)
        .lerp(last, i / (layers - 1))
        .multiplyScalar(1.5);
      const phase = rng.next();
      const size = rng.range(0.36, 0.62);
      vesicles.add(p, size, turn, shade, phase);
      cargo.add(p, size, turn, gold, phase);
    }
  }
  const travel = `
float life = fract(uTime * 0.021 + phase);
float away = smoothstep(0.12, 1.0, life);
vec3 dir = mu_rotate(aTurn, vec3(0.0, 0.0, 1.0));
place += dir * (away * 6.5 + size * smoothstep(0.0, 0.12, life) * 0.6);
place += 0.35 * uMotion * away * sin(uTime * vec3(0.31, 0.37, 0.27) + phase * vec3(40.0, 71.0, 93.0));
size *= smoothstep(0.0, 0.12, life) * (1.0 - smoothstep(0.8, 1.0, life));`;
  // Loose secretory proteins, not one solid core.
  const cluster = await fuse(
    ctx,
    Array.from({ length: 9 }, () => ({
      x: rng.gaussian() * 0.6,
      y: rng.gaussian() * 0.6,
      z: rng.gaussian() * 0.6,
      r: rng.range(0.2, 0.36),
    })),
    0.17,
    0.1,
  );
  const shape = ball(ctx, 9);
  const shell = createInstances(ctx, shape, vesicles, {
    edge: palette.text,
    opacity: 0.42,
    gloss: 0.9,
    margin: 8,
    deform: travel,
  });
  shell.renderOrder = 12;
  root.add(
    createInstances(ctx, cluster, cargo, {
      gloss: 0.3,
      glow: palette.reaction,
      glowStrength: 0.2,
      margin: 8,
      deform: `${travel}\nsize *= 0.44;\npaint.z = 0.12;`,
    }),
    shell,
  );
  return { root, geometry };
}

const OUT = new Vector3(0, 0, 1);
