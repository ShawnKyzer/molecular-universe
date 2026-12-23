import type { Rng } from '../../src/engine/rng';
import {
  add,
  centroid,
  cross,
  distance,
  dot,
  length,
  scale,
  sub,
  superpose,
  transform,
  unit,
  type V3,
} from './math';
import { guideNormals, type Residue } from './protein';

export type Backbone = Pick<Residue, 'n' | 'ca' | 'c' | 'o'>[];

const DRAWS = 500;
const RG_MIN = 22;
const RG_MAX = 28;
/** Spread in radians around the two extended basins; enough bends to give a compact coil. */
const SPREAD = (36 * Math.PI) / 180;
/** The N-terminal end starts this much later than the C-terminal end. */
const LAG = 0.4;

const rad = (degrees: number): number => (degrees * Math.PI) / 180;
const wrap = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

export function dihedral(a: V3, b: V3, c: V3, d: V3): number {
  const axis = unit(sub(c, b));
  const u = cross(sub(a, b), axis);
  const v = cross(sub(d, c), axis);
  return Math.atan2(dot(cross(u, v), axis), dot(u, v));
}

const angle = (a: V3, b: V3, c: V3): number => Math.acos(dot(unit(sub(a, b)), unit(sub(c, b))));

/** Atom bonded to `c` at the given distance, bond angle and dihedral (the reverse of `dihedral`). */
export function extend(a: V3, b: V3, c: V3, bond: number, bend: number, twist: number): V3 {
  const bc = unit(sub(c, b));
  const n = unit(cross(sub(b, a), bc));
  const m = cross(n, bc);
  const r = bond * Math.sin(bend);
  return add(
    c,
    add(scale(bc, -bond * Math.cos(bend)), add(scale(m, r * Math.cos(twist)), scale(n, r * Math.sin(twist)))),
  );
}

interface Torsions {
  phi: number[];
  psi: number[];
}

const torsions = (chain: Backbone): Torsions => ({
  phi: chain.map((r, i) => (i === 0 ? 0 : dihedral(chain[i - 1]!.c, r.n, r.ca, r.c))),
  psi: chain.map((r, i) => (i === chain.length - 1 ? 0 : dihedral(r.n, r.ca, r.c, chain[i + 1]!.n))),
});

/** The native backbone with other φ and ψ; bond lengths, bond angles and ω stay native. */
function rebuild(native: Backbone, from: Torsions, to: Torsions): Backbone {
  const chain: Backbone = [];
  native.forEach((r, i) => {
    const before = native[i - 1];
    const last = chain[i - 1];
    let { n, ca, c } = r;
    if (before && last) {
      n = extend(
        last.n,
        last.ca,
        last.c,
        distance(before.c, r.n),
        angle(before.ca, before.c, r.n),
        to.psi[i - 1]!,
      );
      const omega = dihedral(before.ca, before.c, r.n, r.ca);
      ca = extend(last.ca, last.c, n, distance(r.n, r.ca), angle(before.c, r.n, r.ca), omega);
      c = extend(last.c, n, ca, distance(r.ca, r.c), angle(r.n, r.ca, r.c), to.phi[i]!);
    }
    const twist = dihedral(r.n, r.ca, r.c, r.o) + to.psi[i]! - from.psi[i]!;
    chain.push({ n, ca, c, o: extend(n, ca, c, distance(r.c, r.o), angle(r.ca, r.c, r.o), twist) });
  });
  return chain;
}

export function gyration(points: readonly V3[]): number {
  const c = centroid(points);
  return Math.sqrt(points.reduce((sum, p) => sum + distance(p, c) ** 2, 0) / points.length);
}

/** Closest approach of two Cα atoms at least three residues apart. */
export function closestApproach(points: readonly V3[]): number {
  let min = Infinity;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 3; j < points.length; j++) min = Math.min(min, distance(points[i]!, points[j]!));
  }
  return min;
}

const smoothstep = (x: number): number => {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
};

type Trace = Pick<Residue, 'ca' | 'o'>[];

/** Backbone frames from native to the target angles, each laid over the one before. */
function unfoldTo(native: Backbone, from: Torsions, target: Torsions, frames: number): Trace[] {
  const last = native.length - 1;
  let previous = native.map((r) => r.ca);
  return Array.from({ length: frames }, (_, f) => {
    const s = f / (frames - 1);
    const mix = (values: number[], goal: number[]): number[] =>
      values.map((v, i) => v + wrap(goal[i]! - v) * smoothstep((s - LAG * (1 - i / last)) / (1 - LAG)));
    const chain = rebuild(native, from, { phi: mix(from.phi, target.phi), psi: mix(from.psi, target.psi) });
    const fit = superpose(
      chain.map((r) => r.ca),
      previous,
    );
    const placed = chain.map((r) => ({ ca: transform(fit, r.ca), o: transform(fit, r.o) }));
    previous = placed.map((r) => r.ca);
    return placed;
  });
}

function randomCoil(residues: readonly Residue[], rng: Rng): Torsions {
  const target: Torsions = { phi: [], psi: [] };
  for (const { comp } of residues) {
    const [phi, psi] = rng.next() < 0.5 ? [-75, 145] : [-120, 130];
    const turn = SPREAD * rng.gaussian();
    // The proline ring holds φ near -65°.
    target.phi.push(comp === 'PRO' ? rad(-65) : rad(phi) + turn);
    target.psi.push(rad(psi) + SPREAD * rng.gaussian());
  }
  return target;
}

export interface Unfolding {
  /** Cα per frame. */
  ca: V3[][];
  normals: V3[][];
}

/**
 * Unfolds to a random coil of realistic size. Of the drawn coils it takes the one whose chain keeps the most
 * room on the whole way, not only at the end, so that the ribbon never passes through itself.
 */
export function bakeUnfolding(residues: readonly Residue[], frames: number, rng: Rng): Unfolding {
  const native: Backbone = [...residues];
  const from = torsions(native);
  let path: Trace[] | undefined;
  let bestGap = 0;
  for (let draw = 0; draw < DRAWS; draw++) {
    const target = randomCoil(residues, rng);
    const rg = gyration(rebuild(native, from, target).map((r) => r.ca));
    if (rg < RG_MIN || rg > RG_MAX) continue;
    const candidate = unfoldTo(native, from, target, frames);
    const gap = Math.min(...candidate.map((trace) => closestApproach(trace.map((r) => r.ca))));
    if (gap > bestGap) {
      bestGap = gap;
      path = candidate;
    }
  }
  if (!path) throw new Error('No coil in the requested size range');

  const normals: V3[][] = [];
  for (const trace of path) {
    const before = normals.at(-1);
    // Later frames follow the sign of the frame before, not of the neighbour: a flip in time would pop.
    normals.push(
      guideNormals(trace, [0]).map((n, i) => (before && dot(n, before[i]!) < 0 ? scale(n, -1) : n)),
    );
  }
  return { ca: path.map((trace) => trace.map((r) => r.ca)), normals };
}

/** Largest distance from the origin over all frames. */
export const unfoldingRadius = ({ ca }: Unfolding): number => Math.max(...ca.flat().map(length));
