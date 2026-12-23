import { atomicNumber } from '../../src/data/elements';
import { type Cif, type CifAtom, readAtoms } from './cif';
import {
  add,
  centroid,
  cross,
  distance,
  dot,
  frame,
  midpoint,
  perpendicular,
  principalAxes,
  type Rigid,
  rotate,
  scale,
  sub,
  superpose,
  unit,
  type V3,
} from './math';
import type { Fields } from './mub';
import { bonded, type Placement } from './protein';

export const RISE = 3.38;
export const TWIST = 34.3;

const PAIR_KEYS = ['AT', 'TA', 'GC', 'CG'] as const;
export type PairKey = (typeof PAIR_KEYS)[number];
/**
 * Pairs of 1BNA (CGCGAATTCGCG) to copy, counted from the 5' end of strand A. Read from strand B, T·A is A·T
 * and C·G is G·C. Of all pairs these two stack on each other with the smallest gaps in the backbone.
 */
const TEMPLATES: Record<PairKey, { pair: number; fromB: boolean }> = {
  AT: { pair: 7, fromB: true },
  TA: { pair: 7, fromB: false },
  GC: { pair: 9, fromB: true },
  CG: { pair: 9, fromB: false },
};

/** Atoms every nucleotide has, whatever its base. */
const BACKBONE = ["C5'", "C4'", "O4'", "C3'", "O3'", "C2'", "C1'"];

type Nucleotide = CifAtom[];

const at = (nucleotide: Nucleotide, name: string): V3 => {
  const atom = nucleotide.find((a) => a.name === name);
  if (!atom) throw new Error(`Nucleotide without ${name}`);
  return atom.position;
};
const isPurine = (n: Nucleotide): boolean => n[0]!.comp === 'DA' || n[0]!.comp === 'DG';

/** Base pairs in 5'→3' order of the first strand. */
function readPairs(cif: Cif, first: string, second: string): [Nucleotide, Nucleotide][] {
  const atoms = readAtoms(cif).filter((a) => !Number.isNaN(a.seq));
  const strand = (chain: string): Nucleotide[] => [
    ...Map.groupBy(
      atoms.filter((a) => a.chain === chain),
      (a) => a.seq,
    ).values(),
  ];
  const back = strand(second).toReversed();
  return strand(first).map((n, i) => [n, back[i]!]);
}

/** Axis of the rotation and shift that carries one pair onto the next, along the shift. */
function screwAxis({ r, t }: Rigid): { point: V3; axis: V3 } {
  const axis = unit([r[7] - r[5], r[2] - r[6], r[3] - r[1]]);
  const angle = Math.acos(Math.min(1, Math.max(-1, (r[0] + r[4] + r[8] - 1) / 2)));
  const across = sub(t, scale(axis, dot(t, axis)));
  const point = scale(add(across, scale(cross(axis, across), 1 / Math.tan(angle / 2))), 0.5);
  return dot(t, axis) < 0 ? { point, axis: scale(axis, -1) } : { point, axis };
}

export interface PairTemplate {
  positions: V3[];
  elements: number[];
  bonds: [number, number][];
  strand: number[];
  /** 0 phosphate, 1 sugar, 2 base. */
  part: number[];
  /** Per strand: the O3' that bonds to the P of the next nucleotide, and the P. */
  links: [o3: number, p: number][];
}

const partOf = (name: string): number => (/^(P|OP\d)$/.test(name) ? 0 : name.endsWith("'") ? 1 : 2);

export function pairTemplates(cif: Cif): Record<PairKey, PairTemplate> {
  const pairs = readPairs(cif, 'A', 'B');
  const skeleton = (i: number): V3[] => pairs[i]!.flatMap((n) => BACKBONE.map((name) => at(n, name)));
  // One screw for all steps but the frayed ends: single steps differ too much to stack the pairs evenly.
  const inner = Array.from({ length: pairs.length - 3 }, (_, i) => i + 1);
  const screw = screwAxis(
    superpose(
      inner.flatMap(skeleton),
      inner.flatMap((i) => skeleton(i + 1)),
    ),
  );
  const template = (key: PairKey): PairTemplate => {
    const { pair: number, fromB } = TEMPLATES[key];
    const read = pairs[number - 1]!;
    const [first, second] = fromB ? [read[1], read[0]] : read;
    if (first[0]!.comp + second[0]!.comp !== `D${key[0]}D${key[1]}`) {
      throw new Error(`1BNA pair ${number} is not ${key}`);
    }
    const axis = fromB ? scale(screw.axis, -1) : screw.axis;
    const middle = midpoint(at(first, "C1'"), at(second, "C1'"));
    const origin = add(screw.point, scale(axis, dot(sub(middle, screw.point), axis)));
    // The C1'–C1' line is alike in all four pairs, so turning by the twist continues both strands.
    const z = perpendicular(sub(at(second, "C1'"), at(first, "C1'")), axis);
    const r = frame(cross(axis, z), axis, z);

    const atoms = [...first, ...second];
    const positions = atoms.map((a) => rotate(r, sub(a.position, origin)));
    const elements = atoms.map((a) => atomicNumber(a.element));
    const strand = atoms.map((_, i) => (i < first.length ? 0 : 1));
    const bonds: [number, number][] = [];
    for (let i = 0; i < atoms.length; i++) {
      for (let j = i + 1; j < atoms.length; j++) {
        if (strand[i] === strand[j] && bonded(elements[i]!, positions[i]!, elements[j]!, positions[j]!)) {
          bonds.push([i, j]);
        }
      }
    }
    const find = (name: string, s: number): number =>
      atoms.findIndex((a, n) => a.name === name && strand[n] === s);
    return {
      positions,
      elements,
      bonds,
      strand,
      part: atoms.map((a) => partOf(a.name)),
      links: [0, 1].map((s) => [find("O3'", s), find('P', s)]),
    };
  };
  return { AT: template('AT'), TA: template('TA'), GC: template('GC'), CG: template('CG') };
}

export function templateFields(templates: Record<PairKey, PairTemplate>): Fields {
  const fields: Fields = {};
  for (const key of PAIR_KEYS) {
    const t = templates[key];
    fields[`${key}.position`] = { data: new Float32Array(t.positions.flat()), itemSize: 3 };
    fields[`${key}.element`] = { data: new Uint8Array(t.elements), itemSize: 1 };
    fields[`${key}.bonds`] = { data: new Uint8Array(t.bonds.flat()), itemSize: 2 };
    fields[`${key}.strand`] = { data: new Uint8Array(t.strand), itemSize: 1 };
    fields[`${key}.part`] = { data: new Uint8Array(t.part), itemSize: 1 };
  }
  return fields;
}

export interface Superhelix {
  pairs: V3[];
  /** Unit direction from strand 0 to strand 1, at right angles to the tangent. */
  normals: V3[];
  tangents: V3[];
}

export function readSuperhelix(cif: Cif): Superhelix {
  const nucleotides = readPairs(cif, 'I', 'J');
  // C8 of the purine and C6 of the pyrimidine lie on either side of the double-helix axis.
  const pairs = nucleotides.map(([a, b]) =>
    midpoint(at(a, isPurine(a) ? 'C8' : 'C6'), at(b, isPurine(b) ? 'C8' : 'C6')),
  );
  const tangents = pairs.map((_, i) =>
    unit(sub(pairs[Math.min(i + 1, pairs.length - 1)]!, pairs[Math.max(i - 1, 0)]!)),
  );
  return {
    pairs,
    tangents,
    normals: nucleotides.map(([a, b], i) => perpendicular(sub(at(b, "C1'"), at(a, "C1'")), tangents[i]!)),
  };
}

/** Circle through points seen along `axis` (algebraic least squares): its centre in space and radial spread. */
export function fitCylinder(points: readonly V3[], axis: V3): { center: V3; radius: number; spread: number } {
  const x = perpendicular(Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], axis);
  const y = cross(axis, x);
  const middle = centroid(points);
  let [uu, uv, vv, uw, vw] = [0, 0, 0, 0, 0];
  const flat = points.map((p) => {
    const d = sub(p, middle);
    return [dot(d, x), dot(d, y)] as const;
  });
  const mean = flat.reduce((sum, [u, v]) => sum + u * u + v * v, 0) / flat.length;
  for (const [u, v] of flat) {
    const w = u * u + v * v - mean;
    uu += u * u;
    uv += u * v;
    vv += v * v;
    uw += u * w;
    vw += v * w;
  }
  const det = 2 * (uu * vv - uv * uv);
  const cu = (uw * vv - vw * uv) / det;
  const cv = (vw * uu - uw * uv) / det;
  const radii = flat.map(([u, v]) => Math.hypot(u - cu, v - cv));
  const radius = radii.reduce((a, b) => a + b) / radii.length;
  const spread = Math.sqrt(radii.reduce((sum, r) => sum + (r - radius) ** 2, 0) / radii.length);
  return { center: add(middle, add(scale(x, cu), scale(y, cv))), radius, spread };
}

/** Superhelix axis on +y, with the path climbing, and the middle base pair (the dyad) on +z. */
export function superhelixPlacement({ pairs }: Superhelix): Placement {
  let axis = principalAxes(pairs)[2];
  let best = fitCylinder(pairs, axis);
  for (let step = 0.1; step > 1e-5;) {
    const x = perpendicular(Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], axis);
    const y = cross(axis, x);
    const tries = [x, scale(x, -1), y, scale(y, -1)].map((d) => unit(add(axis, scale(d, step))));
    const better = tries.find((a) => fitCylinder(pairs, a).spread < best.spread);
    if (better) {
      axis = better;
      best = fitCylinder(pairs, axis);
    } else {
      step /= 2;
    }
  }
  if (dot(sub(pairs.at(-1)!, pairs[0]!), axis) < 0) axis = scale(axis, -1);
  const z = perpendicular(sub(pairs[(pairs.length - 1) / 2]!, best.center), axis);
  return { center: best.center, rotation: frame(cross(axis, z), axis, z) };
}

/** Longest O3'–P distance when any pair follows any other at the ideal rise and twist; a bond is 1.6 Å. */
export function longestLink(templates: Record<PairKey, PairTemplate>): number {
  const turn = (TWIST * Math.PI) / 180;
  const next = ([x, y, z]: V3): V3 => [
    x * Math.cos(turn) + z * Math.sin(turn),
    y + RISE,
    z * Math.cos(turn) - x * Math.sin(turn),
  ];
  let longest = 0;
  for (const lower of Object.values(templates)) {
    for (const upper of Object.values(templates)) {
      const [up, down] = [lower.links[0]!, lower.links[1]!];
      const forward = distance(lower.positions[up[0]]!, next(upper.positions[upper.links[0]![1]]!));
      const backward = distance(next(upper.positions[upper.links[1]![0]]!), lower.positions[down[1]]!);
      longest = Math.max(longest, forward, backward);
    }
  }
  return longest;
}
