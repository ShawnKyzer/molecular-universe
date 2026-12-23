import { type BufferGeometry, Color, Group, Mesh, Quaternion, Vector3 } from 'three';
import type { SceneContext } from '../types';
import { length, meshField, smax, smin } from './isosurface';
import {
  ball,
  createInstances,
  createOrganicMaterial,
  fuse,
  pickVertices,
  Places,
  randomTurn,
  withPaint,
} from './organic';
import { buildTubes } from './tubes';

export interface MitochondrionOptions {
  /** Along x, end to end. */
  length?: number;
  radius?: number;
  /** Cut open towards +z. Default true. */
  open?: boolean;
  /** Mesh spacing relative to the radius; 0.03 resolves every fold at close range. */
  detail?: number;
  /** ATP synthase, matrix granules and mitochondrial DNA. Default: same as `open`. */
  contents?: boolean;
}

export interface Mitochondrion {
  root: Group;
  /** Outer and inner membrane in one mesh. */
  geometry: BufferGeometry;
  /** `n` points on the membranes in the space of `root`, xyz packed. */
  points(n: number, next: () => number): Float32Array;
}

/**
 * Mitochondrion with a smooth outer membrane and an inner membrane folded into cristae, cut open
 * lengthwise. All proportions follow the radius.
 */
export async function createMitochondrion(
  ctx: SceneContext,
  options: MitochondrionOptions = {},
): Promise<Mitochondrion> {
  const { palette } = ctx;
  const rng = ctx.rng.fork();
  const long = options.length ?? 19;
  const R = options.radius ?? 4.3;
  const open = options.open ?? true;
  const contents = options.contents ?? open;
  const cell = R * (options.detail ?? 0.03);

  // The axis bends gently and the girth varies, as in living cells.
  const bend = rng.range(0.1, 0.17) * R * rng.sign();
  const phase = rng.range(0, 6);
  const straight = long / 2 - R;
  const axisY = (x: number) => bend * Math.cos((x / long) * 5.2);
  const girth = (x: number) => R * (1 + 0.045 * Math.sin((x / R) * 1.5 + phase));

  const wall = R * 0.032;
  const gap = R * 0.15;
  const pitch = R * 0.215;
  const thick = R * 0.046;
  const outerCut = R * 0.46;
  const innerCut = R * 0.3;
  // Shelves end below the cut, so their rounded rims show instead of a flat section.
  const shelfTop = R * 0.12;
  const count = Math.floor((long - R * 0.75) / pitch);
  const pocket = Math.floor(count * rng.range(0.34, 0.62));
  const shelves = Array.from({ length: count }, (_, i) => ({
    x: (i - (count - 1) / 2) * pitch + rng.range(-0.05, 0.05) * R,
    side: i % 2 ? 1 : -1,
    // How far the shelf passes the middle.
    reach: R * rng.range(0.2, 0.62),
    a: rng.range(0, 6),
    b: rng.range(0, 6),
    top: shelfTop - R * rng.range(0, 0.16),
    // One shelf is missing: the matrix there holds the DNA.
    present: i !== pocket,
  }));
  type Shelf = (typeof shelves)[number];
  const shelfX = (s: Shelf, y: number, z: number) =>
    s.x +
    R *
      (0.07 * Math.sin((y / R) * 3.4 + s.a) +
        0.05 * Math.sin((y / R) * 7.1 + s.b) +
        0.05 * Math.sin((z / R) * 4.2 + s.b));
  const shelfEdge = (s: Shelf, z: number) => s.reach + R * 0.07 * Math.sin((z / R) * 5 + s.a);

  const body = (x: number, y: number, z: number) => {
    const over = Math.max(Math.abs(x) - straight, 0);
    return length(over, y - axisY(x), z) - girth(x);
  };
  const outer = (d: number, z: number, x: number) =>
    open
      ? smax(Math.abs(d) - wall, z - outerCut - R * 0.03 * Math.sin((x / R) * 2.3 + phase), wall * 1.2)
      : d;
  const inner = (d: number, x: number, y: number, z: number) => {
    const depth = d + gap;
    let e = smax(Math.abs(depth) - wall, z - innerCut, wall * 1.2);
    if (depth > pitch) return e;
    const yy = y - axisY(x);
    const near = Math.round(x / pitch + (count - 1) / 2);
    for (let i = Math.max(0, near - 1); i <= Math.min(count - 1, near + 1); i++) {
      const s = shelves[i]!;
      // The shelf wanders at most 0.17 R from its place; too far away to matter?
      if (!s.present || Math.abs(x - s.x) - 0.17 * R - thick > e + R * 0.09) continue;
      const beyond = Math.max(-(s.side * yy) - shelfEdge(s, z), z - s.top, depth, 0);
      e = smin(e, length(x - shelfX(s, yy, z), beyond) - thick, R * 0.09);
    }
    return e;
  };

  const extent = new Vector3(long / 2 + cell * 3, R * 1.06 + Math.abs(bend) + cell * 3, R * 1.06 + cell * 3);
  const geometry = await meshField(ctx, {
    min: extent.clone().negate(),
    max: extent.clone().setZ(open ? outerCut + R * 0.04 + cell * 2 : extent.z),
    cell,
    slack: 1.35,
    occlusion: R * 0.42,
    field(x, y, z) {
      const d = body(x, y, z);
      return open ? Math.min(outer(d, z, x), inner(d, x, y, z)) : d;
    },
    paint(x, y, z, out) {
      const d = body(x, y, z);
      out[0] = d > -gap * 0.55 ? 0 : 1;
    },
  });

  const root = new Group();
  const amber = new Color('#ff7a26').lerp(palette.reaction, 0.35);
  const material = createOrganicMaterial(ctx, {
    color: palette.cell.clone().lerp(palette.bond, 0.45).multiplyScalar(0.42),
    second: amber.clone().multiplyScalar(0.62),
    edge: palette.reaction.clone().lerp(palette.bond, 0.35),
    glow: new Color('#ff5a1f').lerp(palette.reaction, 0.2),
    glowStrength: open ? 0.17 : 0,
    neutral: 0.85,
    gloss: 0.75,
    bump: [9 / R, 0.022],
    // Folds fall from bright gold rims into a dark red matrix, which makes the depth legible.
    ...(open && {
      surface: `
float rise = smoothstep(${(-0.75 * R).toFixed(3)}, ${(0.12 * R).toFixed(3)}, vLocal.z);
base *= mix(vec3(1.0), mix(vec3(0.24, 0.05, 0.07), vec3(1.35, 1.45, 1.5), rise * rise), paint.y);`,
    }),
  });
  root.add(new Mesh(geometry, material));
  await ctx.yield();

  if (contents) {
    // ATP synthase sits in rows along the strongly curved rims, heads towards the matrix.
    const motor = await fuse(
      ctx,
      [
        { x: 0, y: 1.25, z: 0, r: 0.52 },
        { x: 0.3, y: 1.25, z: 0.15, r: 0.42 },
        { x: -0.25, y: 1.3, z: 0.2, r: 0.42 },
        { x: 0, y: 0.6, z: 0, r: 0.2 },
        { x: 0, y: 0.1, z: 0, r: 0.34 },
      ],
      0.16,
      0.2,
    );
    const motors = new Places();
    const p = new Vector3();
    const out = new Vector3();
    const turn = new Quaternion();
    const gold = palette.reaction.clone().multiplyScalar(0.85);
    const pale = palette.reaction.clone().lerp(palette.text, 0.45);
    const step = R * 0.066;
    const put = (s: Shelf, y: number, z: number, ny: number, nz: number) => {
      const x = shelfX(s, y, z);
      for (const lean of [-0.62, 0.62]) {
        out.set(lean, ny, nz).normalize();
        p.set(x, y + axisY(x), z).addScaledVector(out, thick * 0.92);
        turn.setFromUnitVectors(UP, out);
        motors.add(p, R * 0.0235, turn, rng.next() < 0.12 ? pale : gold, rng.next());
      }
    };
    for (const s of shelves) {
      if (!s.present) continue;
      const half = Math.max(0, straight + R * 0.55 - Math.abs(s.x)) > 0 ? 1 : 0;
      if (!half) continue;
      const wide = Math.sqrt(Math.max(0, (R * 0.72) ** 2 - Math.max(Math.abs(s.x) - straight, 0) ** 2));
      const free = -shelfEdge(s, s.top);
      for (let y = free + step * 0.5; y < wide - step; y += step) put(s, s.side * y, s.top, 0, 1);
      for (let z = s.top - step; z > s.top - R * 0.5; z -= step)
        put(s, -s.side * shelfEdge(s, z), z, -s.side, 0);
    }
    root.add(
      createInstances(ctx, motor, motors, {
        edge: palette.text,
        gloss: 0.4,
        glow: palette.reaction,
        glowStrength: 0.16,
        neutral: 0.9,
        // The rotor turns; the shape is lopsided enough to show it.
        deform: `
paint.y = 1.0;
float spin = uTime * 1.6 * uMotion + phase * 6.283;
float cs = cos(spin);
float sn = sin(spin);
if (p.y > 0.75) {
  p.xz = mat2(cs, sn, -sn, cs) * p.xz;
  n.xz = mat2(cs, sn, -sn, cs) * n.xz;
}`,
      }),
    );
    await ctx.yield();

    // Granules and mitochondrial ribosomes suspended between the shelves.
    const grains = new Places();
    const shades = [
      palette.reaction.clone().multiplyScalar(0.6),
      amber.clone().lerp(palette.genetic, 0.25).multiplyScalar(0.7),
      amber.clone().multiplyScalar(0.8),
    ];
    for (let i = 0; i < 420; i++) {
      p.set(rng.range(-0.5, 0.5) * (long - R), rng.range(-0.7, 0.7) * R, rng.range(-0.6, 0.12) * R);
      p.y += axisY(p.x);
      const d = body(p.x, p.y, p.z);
      if (inner(d, p.x, p.y, p.z) < R * 0.04 || d > -gap - R * 0.06) continue;
      grains.add(
        p,
        R * rng.range(0.012, 0.028),
        randomTurn(() => rng.next()),
        rng.pick(shades),
        rng.next(),
      );
    }
    root.add(
      createInstances(ctx, ball(ctx, 3), grains, {
        gloss: 0.4,
        neutral: 0.9,
        deform: `paint.y = 1.0;
place += ${(R * 0.02).toFixed(4)} * uMotion * sin(uTime * vec3(0.7, 0.9, 0.6) + phase * vec3(40.0, 71.0, 93.0));`,
      }),
    );

    // Two circular genomes, supercoiled, in the free pocket.
    const home = shelves[pocket]!;
    const paths = [0, 1].map((k) => {
      const points: number[] = [];
      const radii: number[] = [];
      const cx = home.x + R * 0.02 * k;
      const cy = axisY(home.x) + R * (k ? -0.3 : 0.2);
      const cz = -R * (0.02 + 0.12 * k);
      const size = R * (k ? 0.13 : 0.17);
      const n = 420;
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * Math.PI * 2;
        // A ring that winds around itself.
        const w =
          size * (1 + 0.3 * Math.sin(a * 2 + k * 2) + 0.22 * Math.sin(a * 5 + k)) +
          size * 0.13 * Math.cos(a * 31);
        points.push(
          cx + w * Math.cos(a) * 0.8 + size * 0.2 * Math.sin(a * 3),
          cy + w * Math.sin(a) * 1.5,
          cz + size * 0.13 * Math.sin(a * 31) + size * 0.5 * Math.sin(a * 3 + k),
        );
        radii.push(R * 0.0085);
      }
      return { points, radii };
    });
    const loops = ctx.track.add(withPaint(buildTubes(paths, 7)));
    root.add(
      new Mesh(
        loops,
        createOrganicMaterial(ctx, {
          color: palette.genetic,
          edge: palette.text,
          glow: palette.genetic,
          glowStrength: 0.5,
          surface: 'paint.z = 0.3;',
        }),
      ),
    );
  }

  return { root, geometry, points: (n, next) => pickVertices(geometry, n, next) };
}

const UP = new Vector3(0, 1, 0);
