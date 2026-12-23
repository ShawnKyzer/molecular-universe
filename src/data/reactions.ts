import { Quaternion, Vector3 } from 'three';
import { ramp } from '../engine/ease';
import type { CardId } from '../types';

/** A molecule or ion on one side of a reaction. */
export interface Fragment {
  formula: string;
  charge: number;
  atoms: readonly number[];
  /** Towards its place far from the reaction, before it approaches or after it has left. */
  direction: readonly [number, number, number];
  /** Length of that way in ångström. */
  distance: number;
}

/** Bond between two atoms of the map; it exists before the reaction, after it, or both. */
export interface ReactionBond {
  a: number;
  b: number;
  order: 1 | 2 | 4;
  before: boolean;
  after: boolean;
}

/** One reaction with a single numbering of atoms throughout. Positions are xyz in ångström. */
export interface Reaction {
  id: CardId;
  /** Atomic numbers. */
  elements: readonly number[];
  bonds: readonly ReactionBond[];
  reactants: readonly Fragment[];
  products: readonly Fragment[];
  /** Reactants in contact, the arrangement half way, and products still in contact. */
  before: Float32Array;
  middle: Float32Array;
  after: Float32Array;
  /** Where electrons move, from atom to atom. */
  flow: readonly (readonly [number, number])[];
  /** Radius of an atom after the reaction, relative to before: ions differ from their atoms. */
  resize?: Readonly<Record<number, number>>;
  /** Share of the electron cloud at an atom, before and after. */
  cloud: readonly (readonly [atom: number, before: number, after: number])[];
}

const H = 1;
const C = 6;
const N = 7;
const O = 8;
const NA = 11;
const CL = 17;
const RAD = Math.PI / 180;

type Point = readonly [number, number, number];
const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const pack = (points: readonly Vector3[]) => Float32Array.from(points.flatMap((p) => p.toArray()));
/** Unit vector in the yz plane, from the z axis towards y. */
const around = (degrees: number) => v(0, Math.sin(degrees * RAD), Math.cos(degrees * RAD));
/** From `origin`, `length` along `axis` tilted by `tilt` degrees towards the unit vector `side`. */
const arm = (origin: Vector3, axis: Vector3, side: Vector3, tilt: number, length: number) =>
  origin
    .clone()
    .addScaledVector(axis, length * Math.cos(tilt * RAD))
    .addScaledVector(side, length * Math.sin(tilt * RAD));

/** HCl + NH₃ → NH₄⁺ + Cl⁻. Atoms: N, three H, the proton, Cl. */
function acidBase(): Reaction {
  const shape = (n: number, proton: number, chlorine: number, tilt: number, length: number) => {
    const nitrogen = v(n, 0, 0);
    const hydrogens = [90, 210, 330].map((a) => arm(nitrogen, v(-1, 0, 0), around(a), tilt, length));
    return pack([nitrogen, ...hydrogens, v(proton, 0, 0), v(chlorine, 0, 0)]);
  };
  return {
    id: 'acid-base',
    elements: [N, H, H, H, H, CL],
    bonds: [
      ...[1, 2, 3].map((b) => ({ a: 0, b, order: 1, before: true, after: true }) as const),
      { a: 5, b: 4, order: 1, before: true, after: false },
      { a: 0, b: 4, order: 1, before: false, after: true },
    ],
    reactants: [
      { formula: 'NH3', charge: 0, atoms: [0, 1, 2, 3], direction: [-0.86, -0.4, 0.3], distance: 3.2 },
      { formula: 'HCl', charge: 0, atoms: [4, 5], direction: [0.86, 0.45, 0.25], distance: 3.2 },
    ],
    products: [
      { formula: 'NH4', charge: 1, atoms: [0, 1, 2, 3, 4], direction: [-0.9, 0.35, 0.2], distance: 1.9 },
      { formula: 'Cl', charge: -1, atoms: [5], direction: [0.9, -0.35, 0.2], distance: 2.1 },
    ],
    // 68.1° from the axis gives H–N–H 107°; 70.5° is the regular tetrahedron.
    before: shape(-1.65, 0.225, 1.5, 68.1, 1.017),
    middle: shape(-1.5, -0.15, 1.45, 69.5, 1.022),
    after: shape(-1.55, -0.52, 1.7, 70.53, 1.03),
    flow: [
      [0, 4],
      [4, 5],
    ],
    resize: { 5: 1.25 },
    cloud: [
      [0, 1, 1],
      [4, 0.35, 0.45],
      [5, 1, 1.35],
    ],
  };
}

/**
 * CH₃CH₂OH + NAD⁺ → CH₃CHO + NADH + H⁺. A hydride moves from the alcohol carbon to C4 of the nicotinamide
 * ring. Only that ring of the cofactor has atoms; the rest is the soft body at its nitrogen.
 * Atoms: 0 carbinol C, 1 methyl C, 2 O, 3 hydride, 4 H on C, 5 hydroxyl H, 6–8 methyl H; 9 C4, 10 C3, 11 C2,
 * 12 N1, 13 C6, 14 C5, 15 H4, 16 H2, 17 H6, 18 H5, 19 amide C, 20 amide O, 21 amide N, 22–23 amide H.
 */
function oxidation(): Reaction {
  const X = v(1, 0, 0);
  const alcohol = (
    carbon: number,
    hydride: Vector3,
    tilt: number,
    cc: number,
    co: number,
    ch: number,
    proton: number,
  ) => {
    const c1 = v(carbon, 0, 0);
    const back = v(-1, 0, 0);
    const place = (degrees: number, length: number) => arm(c1, back, around(degrees), tilt, length);
    const c2 = place(210, cc);
    const oxygen = place(90, co);
    // Hydroxyl hydrogen: C–O–H 108.5°, pointing away from the ring.
    const co1 = oxygen.clone().sub(c1).normalize();
    const side = back.clone().addScaledVector(co1, -back.dot(co1)).normalize();
    const hydroxyl = arm(oxygen, co1, side, 71.5, proton);
    const axis = c2.clone().sub(c1).normalize();
    const u = v(0, 1, 0).addScaledVector(axis, -axis.y).normalize();
    const w = axis.clone().cross(u);
    const methyl = [0, 120, 240].map((a) =>
      arm(
        c2,
        axis,
        u
          .clone()
          .multiplyScalar(Math.cos(a * RAD))
          .addScaledVector(w, Math.sin(a * RAD)),
        70.5,
        1.09,
      ),
    );
    return [c1, c2, oxygen, hydride, place(330, ch), hydroxyl, ...methyl];
  };
  const inward = v(0.45, -0.85, -0.25).normalize();
  const outward = inward.clone().negate();
  const normal = X.clone().addScaledVector(outward, -X.dot(outward)).normalize();
  const across = normal.clone().cross(outward);
  const spoke = (degrees: number) =>
    outward
      .clone()
      .multiplyScalar(Math.cos(degrees * RAD))
      .addScaledVector(across, Math.sin(degrees * RAD));
  const RING = 1.39;
  const ring = (x: number, fold: number) => {
    const c4 = v(x, 0, 0);
    const centre = c4.clone().addScaledVector(inward, RING);
    const at = (degrees: number, length = RING) => centre.clone().addScaledVector(spoke(degrees), length);
    const amide = at(60, RING + 1.5);
    const amideN = amide.clone().addScaledVector(spoke(0), 1.34);
    return [
      c4,
      at(60),
      at(120),
      at(180),
      at(240),
      at(300),
      // C4 turns tetrahedral: its first hydrogen folds away from the arriving one.
      arm(c4, outward, normal, fold, 1.09),
      at(120, RING + 1.08),
      at(240, RING + 1.08),
      at(300, RING + 1.08),
      amide,
      amide.clone().addScaledVector(spoke(120), 1.24),
      amideN,
      amideN.clone().addScaledVector(spoke(60), 1.01),
      amideN.clone().addScaledVector(spoke(-60), 1.01),
    ];
  };
  const landed = arm(v(1.5, 0, 0), outward, normal, -54.7, 1.1);
  const kept = (a: number, b: number, order: 1 | 2 | 4 = 1): ReactionBond => ({
    a,
    b,
    order,
    before: true,
    after: true,
  });
  /** A bond whose order changes is two entries that cross-fade. */
  const changed = (a: number, b: number, from: 1 | 2 | 4, to: 1 | 2 | 4): ReactionBond[] => [
    { a, b, order: from, before: true, after: false },
    { a, b, order: to, before: false, after: true },
  ];
  return {
    id: 'oxidation',
    elements: [C, C, O, H, H, H, H, H, H, C, C, C, N, C, C, H, H, H, H, C, O, N, H, H],
    bonds: [
      kept(0, 1),
      ...changed(0, 2, 1, 2),
      { a: 0, b: 3, order: 1, before: true, after: false },
      kept(0, 4),
      { a: 2, b: 5, order: 1, before: true, after: false },
      kept(1, 6),
      kept(1, 7),
      kept(1, 8),
      { a: 9, b: 3, order: 1, before: false, after: true },
      ...changed(9, 10, 4, 1),
      ...changed(10, 11, 4, 2),
      ...changed(11, 12, 4, 1),
      ...changed(12, 13, 4, 1),
      ...changed(13, 14, 4, 2),
      ...changed(14, 9, 4, 1),
      kept(9, 15),
      kept(11, 16),
      kept(13, 17),
      kept(14, 18),
      kept(10, 19),
      kept(19, 20, 2),
      kept(19, 21),
      kept(21, 22),
      kept(21, 23),
    ],
    reactants: [
      {
        formula: 'C2H6O',
        charge: 0,
        atoms: [0, 1, 2, 3, 4, 5, 6, 7, 8],
        direction: [-0.88, 0.3, 0.35],
        distance: 4.2,
      },
      {
        formula: 'C6H6N2O',
        charge: 1,
        atoms: [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23],
        direction: [0.9, -0.35, -0.2],
        distance: 2.6,
      },
    ],
    products: [
      {
        formula: 'C2H4O',
        charge: 0,
        atoms: [0, 1, 2, 4, 6, 7, 8],
        direction: [-0.9, -0.1, 0.4],
        distance: 2.8,
      },
      {
        formula: 'C6H7N2O',
        charge: 0,
        atoms: [3, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23],
        direction: [0.9, -0.2, -0.2],
        distance: 1.6,
      },
      { formula: 'H', charge: 1, atoms: [5], direction: [-0.35, 0.85, 0.3], distance: 2.6 },
    ],
    before: pack([...alcohol(-1.4, v(-0.3, 0, 0), 70.5, 1.512, 1.431, 1.1, 0.971), ...ring(1.9, 0)]),
    middle: pack([...alcohol(-1.32, v(0, 0, 0), 80, 1.506, 1.32, 1.1, 1.35), ...ring(1.34, 25)]),
    after: pack([...alcohol(-1.8, landed, 90, 1.501, 1.216, 1.114, 2.3), ...ring(1.5, 54.7)]),
    flow: [
      [0, 3],
      [3, 9],
      [2, 0],
    ],
    cloud: [
      [0, 0.8, 0.7],
      [2, 0.8, 0.9],
      [3, 0.6, 0.6],
      [9, 0.7, 0.9],
      [12, 0.5, 0.8],
    ],
  };
}

/** 2 Na + Cl₂ → 2 NaCl. Atoms: Na, Cl, Cl, Na; the picture is symmetric through the origin. */
function redox(): Reaction {
  const shape = (sodium: Point, chlorine: Point) => {
    const na = v(...sodium);
    const cl = v(...chlorine);
    return pack([na, cl, cl.clone().negate(), na.clone().negate()]);
  };
  const pair = v(-0.9, 1.7, 0);
  const sodium = pair.clone().addScaledVector(v(-0.9, 0.35, 0.2).normalize(), 2.361);
  return {
    id: 'redox',
    elements: [NA, CL, CL, NA],
    bonds: [
      { a: 1, b: 2, order: 1, before: true, after: false },
      { a: 0, b: 1, order: 1, before: false, after: true },
      { a: 3, b: 2, order: 1, before: false, after: true },
    ],
    reactants: [
      { formula: 'Cl2', charge: 0, atoms: [1, 2], direction: [0, 0, -1], distance: 0.6 },
      { formula: 'Na', charge: 0, atoms: [0], direction: [-0.9, -0.3, 0.3], distance: 2.8 },
      { formula: 'Na', charge: 0, atoms: [3], direction: [0.9, 0.3, 0.3], distance: 2.8 },
    ],
    products: [
      { formula: 'NaCl', charge: 0, atoms: [0, 1], direction: [-0.9, -0.1, 0.3], distance: 1.3 },
      { formula: 'NaCl', charge: 0, atoms: [2, 3], direction: [0.9, 0.1, 0.3], distance: 1.3 },
    ],
    before: shape([-3.2, 1.5, 0.5], [0, 0.994, 0]),
    middle: shape([-2.9, 1.85, 0.4], [-0.35, 1.3, 0]),
    after: shape([sodium.x, sodium.y, sodium.z], [pair.x, pair.y, pair.z]),
    flow: [
      [0, 1],
      [3, 2],
    ],
    // Sodium loses its only outer electron and shrinks; chlorine gains it and swells.
    resize: { 0: 0.58, 3: 0.58, 1: 1.3, 2: 1.3 },
    cloud: [
      [0, 0.75, 0.12],
      [1, 0.8, 1.25],
      [2, 0.8, 1.25],
      [3, 0.75, 0.12],
    ],
  };
}

export const REACTIONS: readonly Reaction[] = [acidBase(), oxidation(), redox()];

/** Beats of every reaction. */
export const BEATS = {
  approach: [0, 0.33],
  weaken: [0.3, 0.45],
  toMiddle: [0.42, 0.535],
  toProducts: [0.525, 0.68],
  form: [0.53, 0.7],
  leave: [0.66, 1],
} as const;

/** How the fragments of one showing turn while they are apart: axis times angle, one per fragment. */
export interface Tumble {
  reactants: readonly Vector3[];
  products: readonly Vector3[];
}

/** Atom positions at `beat`, in ångström. */
export function reactionPositions(
  reaction: Reaction,
  beat: number,
  tumble: Tumble,
  out: Float32Array,
): Float32Array {
  const toMiddle = ramp(beat, ...BEATS.toMiddle);
  const toProducts = ramp(beat, ...BEATS.toProducts);
  for (let i = 0; i < out.length; i++) {
    const a = reaction.before[i]!;
    const b = reaction.middle[i]!;
    const c = reaction.after[i]!;
    const start = a + (b - a) * toMiddle;
    out[i] = start + (c - start) * toProducts;
  }
  spread(reaction.reactants, tumble.reactants, 1 - ramp(beat, ...BEATS.approach), out);
  spread(reaction.products, tumble.products, ramp(beat, ...BEATS.leave), out);
  return out;
}

const centre = new Vector3();
const point = new Vector3();
const axis = new Vector3();
const turn = new Quaternion();

/** Moves whole fragments apart by the share `k` of their way. They stay rigid, so bonds keep their length. */
function spread(
  fragments: readonly Fragment[],
  tumble: readonly Vector3[],
  k: number,
  out: Float32Array,
): void {
  if (k === 0) return;
  for (const [f, { atoms, direction, distance }] of fragments.entries()) {
    centre.set(0, 0, 0);
    for (const atom of atoms) centre.add(point.fromArray(out, atom * 3));
    centre.divideScalar(atoms.length);
    const angle = tumble[f]!.length();
    turn.setFromAxisAngle(axis.copy(tumble[f]!).divideScalar(angle || 1), angle * k);
    for (const atom of atoms) {
      point
        .fromArray(out, atom * 3)
        .sub(centre)
        .applyQuaternion(turn)
        .add(centre)
        .addScaledVector(axis.fromArray(direction), distance * k)
        .toArray(out, atom * 3);
    }
  }
}
