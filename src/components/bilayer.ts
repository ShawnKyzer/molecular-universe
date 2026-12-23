import { BufferAttribute, BufferGeometry, Color, Group, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { scaled } from '../engine/context';
import type { Rng } from '../engine/rng';
import type { SceneContext } from '../types';
import { ball, createInstances, fuse, type Lump, Places, withPaint } from './organic';
import { buildTubes, type TubePath } from './tubes';

export interface Bilayer {
  root: Group;
  /** Points on the head groups, xyz packed, in the space of `root`. */
  points: Float32Array;
}

/** Undulation of the whole sheet; lipids and proteins ride on it together. */
const FLOAT = /* glsl */ `
float mu_swell(vec2 p) {
  return uMotion * (0.2 * sin(p.x * 0.33 + uTime * 0.42) + 0.16 * sin(p.y * 0.47 - p.x * 0.21 + uTime * 0.35));
}`;

/** Small domains on the surface of large ones, so a protein looks folded and not blown up. */
function folded(rng: Rng, lumps: readonly Lump[]): Lump[] {
  const out: Lump[] = [];
  for (const lump of lumps) {
    out.push({ ...lump, r: lump.r * 0.84 });
    for (let i = 0; i < 5; i++) {
      const y = rng.range(-1, 1);
      const a = rng.range(0, Math.PI * 2);
      const c = Math.sqrt(1 - y * y);
      const off = lump.r * 0.8;
      out.push({
        x: lump.x + Math.cos(a) * c * off,
        y: lump.y + y * off,
        z: lump.z + Math.sin(a) * c * off,
        r: lump.r * rng.range(0.26, 0.42),
        blend: Math.min(1, (lump.blend ?? 0) + rng.range(-0.1, 0.35)),
      });
    }
  }
  return out;
}

/** Head group and two tails of one lipid, head at y = 0, tails down to y = -`reach`. */
function lipid(ctx: SceneContext, reach: number): BufferGeometry {
  const head = ball(ctx, 2).clone();
  const position = head.getAttribute('position') as BufferAttribute;
  // A little taller than wide, like a phosphate with its choline.
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i);
    position.setXYZ(i, position.getX(i) * 0.172, y * 0.21 + 0.02, position.getZ(i) * 0.172);
  }
  const paths: TubePath[] = [-1, 1].map((side) => {
    const points: number[] = [];
    const radii: number[] = [];
    for (let i = 0; i <= 7; i++) {
      const k = i / 7;
      // One chain has the kink of a double bond.
      const kink = side > 0 ? 0.075 * Math.max(0, 1 - Math.abs(k - 0.55) * 4) : 0;
      points.push(side * (0.035 + 0.05 * Math.min(1, k * 4)) + kink, -0.1 - (reach - 0.1) * k, 0);
      radii.push(0.042 * (1 - 0.3 * k));
    }
    return { points, radii };
  });
  const tails = buildTubes(paths, 5);
  for (const name of ['aDistance', 'aBranch', 'aRadius']) tails.deleteAttribute(name);
  withPaint(head, (_i, _p, out) => {
    out[1] = 0;
  });
  withPaint(tails, (i, p, out) => {
    out[0] = 0.85 - 0.45 * Math.min(1, -p.getY(i) / reach);
    out[1] = 1;
  });
  const merged = ctx.track.add(mergeGeometries([head, tails]));
  head.dispose();
  tails.dispose();
  return merged;
}

/**
 * Patch of plasma membrane, about 30 × 13 units in the xz plane with a ragged edge: two leaflets of lipids
 * with moving tails, channels, receptors with sugar chains, and cholesterol-sized gaps.
 */
export async function createBilayer(ctx: SceneContext): Promise<Bilayer> {
  const { palette } = ctx;
  const rng = ctx.rng.fork();
  const root = new Group();
  const wide = 15.5;
  const deep = 6.6;
  const a = rng.range(0, 6);
  const height = (x: number, z: number) =>
    0.55 * Math.sin(x * 0.2 + a) + 0.3 * Math.sin(z * 0.45 + a * 2) - 0.012 * x * x * 0.6;
  const rim = (x: number, z: number) =>
    Math.hypot(x / wide, z / deep) +
    0.05 * Math.sin(x * 0.8 + a) +
    0.04 * Math.sin(z * 1.4 + x * 0.5) +
    0.025 * Math.sin(x * 2.3 + z);

  // Proteins first; lipids leave room for them.
  const proteins: { x: number; z: number; r: number; kind: number }[] = [];
  for (let tries = 0; tries < 400 && proteins.length < 17; tries++) {
    const kind = rng.int(3);
    const r = [0.98, 0.8, 0.62][kind]!;
    const x = rng.range(-wide, wide) * 0.86;
    const z = rng.range(-deep, deep) * 0.8;
    if (rim(x, z) > 0.86) continue;
    if (proteins.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + r + 0.9)) continue;
    proteins.push({ x, z, r, kind });
  }

  const count = scaled(ctx, 6000);
  // Hexagonal packing: half the lipids per leaflet over the ellipse area.
  const spacing = Math.sqrt(((Math.PI * wide * deep) / (count / 2)) * 1.1547);
  const size = spacing / 0.36;
  const reach = 1.16;
  const places = new Places();
  const p = new Vector3();
  const turn = new Quaternion();
  const spin = new Quaternion();
  const flip = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI);
  const shade = new Color();
  const rowStep = spacing * 0.866;
  const points: number[] = [];
  for (const leaflet of [1, -1]) {
    let row = 0;
    for (let z = -deep * 1.1; z < deep * 1.1; z += rowStep, row++) {
      for (let x = -wide * 1.1 + (row % 2) * spacing * 0.5; x < wide * 1.1; x += spacing) {
        const px = x + rng.range(-0.18, 0.18) * spacing;
        const pz = z + rng.range(-0.18, 0.18) * spacing;
        if (rim(px, pz) > 1) continue;
        if (proteins.some((o) => Math.hypot(o.x - px, o.z - pz) < o.r + 0.05)) continue;
        p.set(px, height(px, pz) + leaflet * (reach + 0.02), pz);
        spin.setFromAxisAngle(UP, rng.range(0, 6.28));
        turn.copy(spin);
        if (leaflet < 0) turn.premultiply(flip);
        const tone = rng.range(0.8, 1.12);
        // A few signalling lipids carry gold heads.
        if (rng.next() < 0.018) shade.setRGB(2, 1, 1);
        else shade.setRGB(tone, tone, tone);
        places.add(p, size, turn, shade, rng.next());
        if (rng.next() < 0.3) points.push(p.x, p.y, p.z);
      }
      if (row % 6 === 0) await ctx.yield();
    }
  }
  root.add(
    createInstances(ctx, lipid(ctx, reach), places, {
      color: palette.cell.clone().lerp(palette.bond, 0.6).multiplyScalar(0.5),
      second: palette.text.clone().lerp(palette.bond, 0.3).multiplyScalar(0.62),
      edge: palette.bond.clone().lerp(palette.text, 0.3),
      glow: palette.bond,
      glowStrength: 0.1,
      gloss: 0.75,
      margin: 1,
      vertexPars: FLOAT,
      uniforms: { uSignal: { value: palette.reaction.clone().multiplyScalar(0.8) } },
      surfacePars: 'uniform vec3 uSignal;',
      surface: 'if (vTint.r > 1.5 && paint.y < 0.5) base = uSignal;',
      deform: `
// Tails whip more towards the middle of the sheet; heads only bob.
float down = clamp(-p.y / ${reach.toFixed(2)}, 0.0, 1.0);
float side = sign(p.x) * (1.0 - step(0.5, 1.0 - paint.y));
vec2 sway = vec2(sin(uTime * 1.7 + phase * 40.0 + side * 1.3 + down * 3.0), cos(uTime * 1.3 + phase * 71.0 + side * 2.1 + down * 2.4));
p.xz += sway * 0.1 * down * down * (0.35 + 0.65 * uMotion);
// Density changes lateral spacing, not membrane thickness. Cancel the instance scale along the tails.
p.y /= size;
n.y *= size;
place.y += mu_swell(place.xz) + 0.05 * (1.0 - down) * uMotion * sin(uTime * 1.1 + phase * 60.0);`,
    }),
  );
  await ctx.yield();

  // Channel: five subunits around a pore. Transporter: two halves. Receptor: thin stem, large outer domain.
  const channel: Lump[] = [];
  for (let i = 0; i < 5; i++) {
    const q = (i / 5) * Math.PI * 2;
    const c = Math.cos(q);
    const s = Math.sin(q);
    channel.push(
      { x: c * 0.56, y: -0.9, z: s * 0.56, r: 0.34, blend: 0.1 },
      { x: c * 0.56, y: -0.3, z: s * 0.56, r: 0.36, blend: 0 },
      { x: c * 0.56, y: 0.35, z: s * 0.56, r: 0.36, blend: 0 },
      { x: c * 0.62, y: 1, z: s * 0.62, r: 0.4, blend: 0.2 },
      { x: c * 0.82, y: 1.7, z: s * 0.82, r: 0.46, blend: 0.6 },
      { x: c * 0.72 - s * 0.2, y: 2.35, z: s * 0.72 + c * 0.2, r: 0.36, blend: 0.9 },
    );
  }
  const transporter: Lump[] = [];
  for (const s of [-1, 1]) {
    for (let k = 0; k < 6; k++) {
      transporter.push({
        x: s * (0.34 + 0.12 * Math.abs(k - 2.5)),
        y: -1.7 + k * 0.62,
        z: 0.2 * Math.sin(k * 1.9 + s),
        r: 0.4 + 0.05 * (k % 2),
        blend: k / 5,
      });
    }
  }
  const receptor: Lump[] = [
    { x: 0, y: -2, z: 0, r: 0.5, blend: 0.2 },
    { x: 0.3, y: -2.4, z: 0.2, r: 0.38, blend: 0.2 },
    { x: 0, y: -1.2, z: 0, r: 0.3, blend: 0 },
    { x: 0.03, y: -0.6, z: 0, r: 0.28, blend: 0 },
    { x: 0, y: 0, z: 0.03, r: 0.28, blend: 0 },
    { x: 0, y: 0.6, z: 0, r: 0.28, blend: 0 },
    { x: 0, y: 1.2, z: 0, r: 0.32, blend: 0.3 },
    { x: 0.12, y: 1.8, z: 0, r: 0.48, blend: 0.7 },
    { x: -0.2, y: 2.4, z: 0.1, r: 0.52, blend: 0.8 },
    { x: 0.32, y: 2.9, z: -0.05, r: 0.5, blend: 1 },
    { x: -0.32, y: 3.2, z: 0.1, r: 0.42, blend: 1 },
  ];
  const sugars = new Places();
  const sweet = [
    palette.cell.clone().multiplyScalar(0.55),
    palette.cell.clone().lerp(palette.text, 0.5).multiplyScalar(0.6),
    palette.reaction.clone().multiplyScalar(0.55),
  ];
  const fork = new Vector3();
  const direction = new Vector3();
  for (const [kind, lumps] of [channel, transporter, receptor].entries()) {
    const own = new Places();
    for (const o of proteins) {
      if (o.kind !== kind) continue;
      p.set(o.x, height(o.x, o.z), o.z);
      turn.setFromAxisAngle(UP, rng.range(0, 6.28));
      const tone = rng.range(0.85, 1.1);
      own.add(p, 1, turn, shade.setRGB(tone, tone, tone), rng.next());
      // Sugar chains branch from the outer domains.
      const top = [2.5, 1.6, 3.3][kind]!;
      for (let k = 0; k < (kind === 1 ? 1 : 3); k++) {
        const q = rng.range(0, 6.28);
        const at = new Vector3(o.x + Math.cos(q) * 0.45, p.y + top - 0.2, o.z + Math.sin(q) * 0.45);
        direction.set(Math.cos(q) * 0.6, 1, Math.sin(q) * 0.6).normalize();
        for (let i = 0; i < 12; i++) {
          // Two antennae after a common stem.
          if (i === 5) fork.copy(at);
          if (i === 9) {
            at.copy(fork);
            direction.set(-direction.x - 0.3, 0.8, -direction.z + 0.3);
          }
          sugars.add(at, rng.range(0.075, 0.105), turn, rng.pick(sweet), rng.next());
          direction.x += rng.gaussian() * 0.25;
          direction.z += rng.gaussian() * 0.25;
          at.addScaledVector(direction.normalize(), 0.16);
        }
      }
    }
    if (own.count === 0) continue;
    root.add(
      createInstances(ctx, await fuse(ctx, folded(rng, lumps), 0.115, 0.13), own, {
        color: palette.protein.clone().multiplyScalar(0.62),
        second: palette.protein.clone().lerp(palette.bond, 0.4).multiplyScalar(0.72),
        edge: palette.bond.clone().lerp(palette.text, 0.3),
        glow: palette.protein,
        glowStrength: 0.12,
        gloss: 0.55,
        margin: 1,
        vertexPars: FLOAT,
        deform: 'place.y += mu_swell(place.xz);',
      }),
    );
  }
  root.add(
    createInstances(ctx, ball(ctx, 3), sugars, {
      edge: palette.text,
      gloss: 0.5,
      margin: 1,
      vertexPars: FLOAT,
      deform: 'place.y += mu_swell(place.xz);',
    }),
  );
  return { root, points: new Float32Array(points) };
}

const UP = new Vector3(0, 1, 0);
