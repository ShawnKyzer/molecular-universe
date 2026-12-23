import { atomicNumber, element } from '../../src/data/elements';
import { type Cif, type CifAtom, column, type ComponentBond, componentBonds, readAtoms } from './cif';
import {
  centroid,
  cross,
  distance,
  dot,
  frame,
  length,
  type M3,
  perpendicular,
  PointGrid,
  principalAxes,
  rotate,
  scale,
  sub,
  unit,
  type V3,
} from './math';
import type { Fields } from './mub';

/** Kyte–Doolittle hydropathy. */
const HYDROPATHY: Record<string, number> = {
  ALA: 1.8,
  ARG: -4.5,
  ASN: -3.5,
  ASP: -3.5,
  CYS: 2.5,
  GLN: -3.5,
  GLU: -3.5,
  GLY: -0.4,
  HIS: -3.2,
  ILE: 4.5,
  LEU: 3.8,
  LYS: -3.9,
  MET: 1.9,
  // Selenomethionine, which replaces methionine to help solve the structure.
  MSE: 1.9,
  PHE: 2.8,
  PRO: -1.6,
  SER: -0.8,
  THR: -0.7,
  TRP: -0.9,
  TYR: -1.3,
  VAL: 4.2,
};

/** Consecutive Cα atoms further apart than this have residues missing between them. */
const BREAK = 4.3;
const BOND_TOLERANCE = 0.45;

export interface Residue {
  chain: number;
  comp: string;
  authSeq: number;
  /** 0 coil, 1 helix, 2 sheet. */
  ss: number;
  n: V3;
  ca: V3;
  c: V3;
  o: V3;
}

export interface Protein {
  chains: string[];
  residues: Residue[];
  /** Indices of the residues that start a segment. */
  breaks: number[];
  positions: V3[];
  elements: number[];
  names: string[];
  atomResidue: number[];
  bonds: [number, number][];
}

export interface Selection {
  /** Author chain names, in output order. */
  chains: string[];
  /** Ligands to keep as atoms, for example haem. */
  ligands?: string[];
}

/** The GFP chromophore is one entry made from Thr65, Tyr66 and Gly67; split it again so the ribbon runs on. */
const CHROMOPHORE: { comp: string; n: string; ca: string; c: string; o: string; atoms: string[] }[] = [
  // O of residue 65 is lost in the reaction; N3 takes its place on C1.
  { comp: 'THR', n: 'N1', ca: 'CA1', c: 'C1', o: 'N3', atoms: ['N1', 'CA1', 'CB1', 'CG1', 'OG1', 'C1'] },
  { comp: 'TYR', n: 'N2', ca: 'CA2', c: 'C2', o: 'O2', atoms: [] },
  { comp: 'GLY', n: 'N3', ca: 'CA3', c: 'C3', o: 'O3', atoms: ['N3', 'CA3', 'C3', 'O3'] },
];

/** Unique per atom, also between copies of one ligand; `_struct_conn` names atoms the same way. */
const atomKey = (asym: string, authSeq: string | number, name: string): string =>
  `${asym}|${authSeq}|${name}`;

function secondaryStructure(cif: Cif): (asym: string, seq: number) => number {
  const ranges: { asym: string; from: number; to: number; code: number }[] = [];
  const read = (category: string, code: number, keep: (row: number) => boolean): void => {
    const from = cif.get(`${category}.beg_label_seq_id`);
    if (!from) return;
    const asym = column(cif, `${category}.beg_label_asym_id`);
    const to = column(cif, `${category}.end_label_seq_id`);
    from.forEach((start, i) => {
      if (keep(i)) ranges.push({ asym: asym[i]!, from: Number(start), to: Number(to[i]), code });
    });
  };
  const type = cif.get('_struct_conf.conf_type_id');
  read('_struct_conf', 1, (i) => type?.[i]?.startsWith('HELX_P') ?? false);
  read('_struct_sheet_range', 2, () => true);
  return (asym, seq) => ranges.find((r) => r.asym === asym && seq >= r.from && seq <= r.to)?.code ?? 0;
}

export function readProtein(cif: Cif, { chains, ligands = [] }: Selection): Protein {
  const all = readAtoms(cif);
  const ssOf = secondaryStructure(cif);
  const residues: Residue[] = [];
  const atoms: CifAtom[] = [];
  const atomResidue: number[] = [];
  /** Atoms of one residue or ligand copy. */
  const units: { comp: string; atoms: number[] }[] = [];

  chains.forEach((chain, chainIndex) => {
    const bySeq = Map.groupBy(
      all.filter((a) => a.chain === chain && !Number.isNaN(a.seq)),
      (a) => a.seq,
    );
    if (bySeq.size === 0) throw new Error(`No residues in chain ${chain}`);
    for (const group of bySeq.values()) {
      const { comp, asym, seq, authSeq } = group[0]!;
      const byName = new Map(group.map((a) => [a.name, a.position]));
      const at = (name: string): V3 => {
        const p = byName.get(name);
        if (!p) throw new Error(`${comp} ${chain}${authSeq} has no ${name}`);
        return p;
      };
      const parts = comp === 'CRO' ? CHROMOPHORE : [{ comp, n: 'N', ca: 'CA', c: 'C', o: 'O', atoms: [] }];
      const first = residues.length;
      for (const [i, p] of parts.entries()) {
        residues.push({
          chain: chainIndex,
          comp: p.comp,
          authSeq: comp === 'CRO' ? authSeq - 1 + i : authSeq,
          ss: ssOf(asym, seq),
          n: at(p.n),
          ca: at(p.ca),
          c: at(p.c),
          o: at(p.o),
        });
      }
      units.push({ comp, atoms: group.map((_, i) => atoms.length + i) });
      for (const atom of group) {
        const part = parts.findIndex((p) => p.atoms.includes(atom.name));
        // Everything the outer two parts do not claim belongs to the tyrosine.
        atomResidue.push(first + (part >= 0 ? part : parts.length > 1 ? 1 : 0));
        atoms.push(atom);
      }
    }
  });

  const grid = new PointGrid(
    atoms.map((a) => a.position),
    5,
  );
  const ligandUnits = Map.groupBy(
    all.filter((a) => Number.isNaN(a.seq) && ligands.includes(a.comp)),
    (a) => `${a.asym}|${a.authSeq}`,
  );
  for (const group of ligandUnits.values()) {
    units.push({ comp: group[0]!.comp, atoms: group.map((_, i) => atoms.length + i) });
    for (const atom of group) {
      const near = grid.nearest(atom.position, 60);
      if (near < 0) throw new Error(`${atom.comp} is not near the protein`);
      atomResidue.push(atomResidue[near]!);
      atoms.push(atom);
    }
  }

  const breaks = residues.flatMap((r, i) => {
    const previous = residues[i - 1];
    return !previous || previous.chain !== r.chain || distance(previous.ca, r.ca) > BREAK ? [i] : [];
  });
  return {
    chains,
    residues,
    breaks,
    positions: atoms.map((a) => a.position),
    elements: atoms.map((a) => atomicNumber(a.element)),
    names: atoms.map((a) => a.name),
    atomResidue,
    bonds: findBonds(cif, atoms, atomResidue, units, new Set(breaks)),
  };
}

export const bonded = (za: number, a: V3, zb: number, b: V3): boolean =>
  distance(a, b) < element(za).covalent + element(zb).covalent + BOND_TOLERANCE;

/**
 * Inside a residue the entry's own component dictionary decides: 4HHB has side chains stretched past any
 * distance rule, which would leave loose atoms. Distance decides along the backbone. Between other residues,
 * low-resolution structures have contacts as short as bonds, so only links the entry lists count.
 */
function findBonds(
  cif: Cif,
  atoms: readonly CifAtom[],
  atomResidue: readonly number[],
  units: readonly { comp: string; atoms: number[] }[],
  breaks: ReadonlySet<number>,
): [number, number][] {
  const index = new Map(atoms.map((a, i) => [atomKey(a.asym, a.authSeq, a.name), i]));
  const bonds = new Map<string, [number, number]>();
  const link = (a: number, b: number): void => {
    bonds.set(a < b ? `${a}-${b}` : `${b}-${a}`, a < b ? [a, b] : [b, a]);
  };

  const dictionary = new Map<string, ComponentBond[]>();
  for (const { comp, atoms: members } of units) {
    let listed = dictionary.get(comp);
    if (!listed) dictionary.set(comp, (listed = componentBonds(cif, comp)));
    const byName = new Map(members.map((i) => [atoms[i]!.name, i]));
    for (const { a, b } of listed) {
      const i = byName.get(a);
      const j = byName.get(b);
      if (i !== undefined && j !== undefined) link(i, j);
    }
  }

  const nitrogen = new Map<number, number>();
  atoms.forEach((a, i) => {
    if (a.name === 'N') nitrogen.set(atomResidue[i]!, i);
  });
  atoms.forEach((a, i) => {
    if (a.name !== 'C' || Number.isNaN(a.seq)) return;
    const next = atomResidue[i]! + 1;
    const j = nitrogen.get(next);
    if (j !== undefined && !breaks.has(next) && bonded(6, a.position, 7, atoms[j]!.position)) link(i, j);
  });

  const conn = (name: string): string[] => column(cif, `_struct_conn.${name}`);
  if (cif.has('_struct_conn.id')) {
    const type = conn('conn_type_id');
    const symmetry = [conn('ptnr1_symmetry'), conn('ptnr2_symmetry')];
    const partner = [1, 2].map((n) => ({
      asym: conn(`ptnr${n}_label_asym_id`),
      seq: conn(`ptnr${n}_auth_seq_id`),
      name: conn(`ptnr${n}_label_atom_id`),
    }));
    type.forEach((t, row) => {
      if (!/^(covale|disulf|metalc)/.test(t) || symmetry[0]![row] !== symmetry[1]![row]) return;
      const [i, j] = partner.map((p) => index.get(atomKey(p.asym[row]!, p.seq[row]!, p.name[row]!)));
      if (i !== undefined && j !== undefined) link(i, j);
    });
  }
  return [...bonds.values()].toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/**
 * Ribbon guide per residue: the direction from Cα towards the carbonyl oxygen, at right angles to the chain.
 * It points across the ribbon's width, and flips where it would oppose the residue before it.
 */
export function guideNormals(
  residues: readonly Pick<Residue, 'ca' | 'o'>[],
  breaks: readonly number[],
): V3[] {
  const starts = new Set(breaks);
  const guides: V3[] = [];
  residues.forEach(({ ca, o }, i) => {
    const next = residues[i + 1];
    const previous = residues[i - 1];
    const forward = next && !starts.has(i + 1);
    const along = forward ? sub(next.ca, ca) : previous && !starts.has(i) ? sub(ca, previous.ca) : undefined;
    const guide = along ? perpendicular(sub(o, ca), unit(along)) : unit(sub(o, ca));
    const last = guides[i - 1];
    guides.push(last && !starts.has(i) && dot(guide, last) < 0 ? scale(guide, -1) : guide);
  });
  return guides;
}

/** Position of the structure in the show: `p` becomes `rotation · (p - center)`. */
export interface Placement {
  center: V3;
  rotation: M3;
}

export const place = ({ center, rotation }: Placement, p: V3): V3 => rotate(rotation, sub(p, center));

/** Longest principal axis on +y, next on +x. The first residue has positive x and y, which fixes the signs. */
export function principalPlacement(protein: Protein, center = centroid(protein.positions)): Placement {
  const [longest, middle] = principalAxes(protein.positions);
  const start = sub(protein.residues[0]!.ca, centroid(protein.positions));
  const y = dot(start, longest) < 0 ? scale(longest, -1) : longest;
  const x = dot(start, middle) < 0 ? scale(middle, -1) : middle;
  return { center, rotation: frame(x, y, cross(x, y)) };
}

export function placeProtein(protein: Protein, placement: Placement): Protein {
  const to = (p: V3): V3 => place(placement, p);
  return {
    ...protein,
    positions: protein.positions.map(to),
    residues: protein.residues.map((r) => ({ ...r, n: to(r.n), ca: to(r.ca), c: to(r.c), o: to(r.o) })),
  };
}

export const radiusOf = (points: Iterable<V3>): number => {
  let radius = 0;
  for (const p of points) radius = Math.max(radius, length(p));
  return radius;
};

export function proteinFields({ residues, breaks, ...p }: Protein): Fields {
  const Index = p.positions.length > 65535 ? Uint32Array : Uint16Array;
  return {
    ca: { data: new Float32Array(residues.flatMap((r) => r.ca)), itemSize: 3 },
    normal: { data: new Float32Array(guideNormals(residues, breaks).flat()), itemSize: 3 },
    ss: { data: new Uint8Array(residues.map((r) => r.ss)), itemSize: 1 },
    chain: { data: new Uint8Array(residues.map((r) => r.chain)), itemSize: 1 },
    hydropathy: { data: new Float32Array(residues.map((r) => hydropathy(r.comp))), itemSize: 1 },
    atomPos: { data: new Float32Array(p.positions.flat()), itemSize: 3 },
    atomElement: { data: new Uint8Array(p.elements), itemSize: 1 },
    atomResidue: { data: new Uint16Array(p.atomResidue), itemSize: 1 },
    bonds: { data: new Index(p.bonds.flat()), itemSize: 2 },
  };
}

function hydropathy(comp: string): number {
  const value = HYDROPATHY[comp];
  if (value === undefined) throw new Error(`No hydropathy for ${comp}`);
  return value;
}

export interface Ligand {
  positions: V3[];
  elements: number[];
  names: string[];
  bonds: [number, number][];
  orders: number[];
}

/** One ligand copy with the bond orders of the component dictionary. */
export function readLigand(cif: Cif, comp: string, chain: string): Ligand {
  const atoms = readAtoms(cif).filter((a) => a.comp === comp && a.chain === chain && a.element !== 'H');
  if (atoms.length === 0) throw new Error(`No ${comp} in chain ${chain}`);
  const index = new Map(atoms.map((a, i) => [a.name, i]));
  const ligand: Ligand = {
    positions: atoms.map((a) => a.position),
    elements: atoms.map((a) => atomicNumber(a.element)),
    names: atoms.map((a) => a.name),
    bonds: [],
    orders: [],
  };
  for (const { a, b, order } of componentBonds(cif, comp)) {
    const i = index.get(a);
    const j = index.get(b);
    if (i === undefined || j === undefined) continue; // hydrogen
    ligand.bonds.push([i, j]);
    ligand.orders.push(order);
  }
  return ligand;
}

export interface Contact {
  /** Protein atom, for example `Met318 N`. */
  name: string;
  ligand: V3;
  protein: V3;
}

/** Nitrogen and oxygen pairs close enough for a hydrogen bond, shortest first. */
export function polarContacts(ligand: Ligand, protein: Protein, limit = 3.5): Contact[] {
  const polar = (z: number): boolean => z === 7 || z === 8;
  const found: (Contact & { d: number })[] = [];
  ligand.positions.forEach((l, i) => {
    if (!polar(ligand.elements[i]!)) return;
    protein.positions.forEach((p, j) => {
      const d = distance(l, p);
      if (!polar(protein.elements[j]!) || d >= limit) return;
      const { comp, authSeq } = protein.residues[protein.atomResidue[j]!]!;
      const name = `${comp[0]}${comp.slice(1).toLowerCase()}${authSeq} ${protein.names[j]}`;
      found.push({ name, ligand: l, protein: p, d });
    });
  });
  return found
    .toSorted((a, b) => a.d - b.d)
    .map(({ name, ligand: l, protein: p }) => ({ name, ligand: l, protein: p }));
}
