import { atomicNumber } from '../../src/data/elements';
import { type Cif, cifNumber, column } from './cif';
import { add, centroid, cross, dot, length, scale, sub, unit, type V3 } from './math';
import type { Fields } from './mub';
import { bonded } from './protein';
import { smallRings } from './sdf';

/** Forms seen on paracetamol form I crystals. */
const FORMS: V3[] = [
  [1, 1, 0],
  [0, 0, 1],
  [0, 1, 1],
  [1, 0, -1],
];

export interface Crystal {
  /** Lattice vectors a, b, c. */
  cell: [V3, V3, V3];
  positions: V3[];
  elements: number[];
  molecule: number[];
  bonds: [number, number][];
  orders: number[];
  faces: { hkl: V3; normal: V3; distance: number }[];
}

interface Operation {
  rows: [V3, V3, V3];
  shift: V3;
}

/** Reads an operation such as `-x+1/2, y+1/2, -z+1/2`. */
export function parseOperation(text: string): Operation {
  const parts = text.toLowerCase().replaceAll(' ', '').split(',');
  if (parts.length !== 3) throw new Error(`Bad symmetry operation: ${text}`);
  const shift: V3 = [0, 0, 0];
  const rows = parts.map((part, axis) => {
    const row: V3 = [0, 0, 0];
    for (const [, sign, letter, top, bottom] of part.matchAll(/([+-]?)(?:([xyz])|(\d+)(?:\/(\d+))?)/g)) {
      const s = sign === '-' ? -1 : 1;
      if (letter) row['xyz'.indexOf(letter)] = s;
      else shift[axis]! += (s * Number(top)) / Number(bottom ?? 1);
    }
    return row;
  }) as [V3, V3, V3];
  return { rows, shift };
}

const applyRows = (rows: readonly V3[], p: V3): V3 => rows.map((row) => dot(row, p)) as V3;

/** One unit cell of whole molecules, centred on the origin, and the crystal faces. */
export function buildCrystal(cif: Cif): Crystal {
  const value = (tag: string): number => cifNumber(column(cif, tag)[0]!);
  const [a, b, c] = ['a', 'b', 'c'].map((axis) => value(`_cell_length_${axis}`)) as V3;
  const angles = ['alpha', 'beta', 'gamma'].map((name) => value(`_cell_angle_${name}`)) as V3;
  if (angles[0] !== 90 || angles[2] !== 90) throw new Error('Only monoclinic cells are supported');
  const beta = (angles[1] * Math.PI) / 180;
  const cell: [V3, V3, V3] = [
    [a, 0, 0],
    [0, b, 0],
    [c * Math.cos(beta), 0, c * Math.sin(beta)],
  ];
  const toCartesian = (f: V3): V3 =>
    add(scale(cell[0], f[0]), add(scale(cell[1], f[1]), scale(cell[2], f[2])));

  const axes = ['x', 'y', 'z'].map((axis) => column(cif, `_atom_site_fract_${axis}`));
  const unique = axes[0]!.map((_, i) => axes.map((values) => cifNumber(values[i]!)) as V3);
  const symbols = column(cif, '_atom_site_type_symbol').map(atomicNumber);
  const operations = column(cif, '_symmetry_equiv_pos_as_xyz').map(parseOperation);

  const crystal: Crystal = {
    cell,
    positions: [],
    elements: [],
    molecule: [],
    bonds: [],
    orders: [],
    faces: faces(cell, operations),
  };
  const middle = toCartesian([0.5, 0.5, 0.5]);
  operations.forEach(({ rows, shift }, m) => {
    const copy = unique.map((p) => add(applyRows(rows, p), shift));
    // Move the molecule as a whole, so that its centre, not each atom, lies in the cell.
    const home = centroid(copy).map(Math.floor) as V3;
    crystal.positions.push(...copy.map((p) => sub(toCartesian(sub(p, home)), middle)));
    crystal.elements.push(...symbols);
    crystal.molecule.push(...copy.map(() => m));
  });
  addBonds(crystal);
  return crystal;
}

function addBonds({ positions, elements, molecule, bonds, orders }: Crystal): void {
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      if (molecule[i] !== molecule[j]) continue;
      if (bonded(elements[i]!, positions[i]!, elements[j]!, positions[j]!)) bonds.push([i, j]);
    }
  }
  const degree = elements.map(() => 0);
  for (const bond of bonds) for (const atom of bond) degree[atom]!++;
  const ringed = new Set(smallRings(elements.length, bonds).flat());
  for (const [i, j] of bonds) {
    // Paracetamol has one benzene ring and one C=O, whose oxygen has no other neighbour.
    const carbonyl = [i, j].some((atom) => elements[atom] === 8 && degree[atom] === 1);
    orders.push(ringed.has(i) && ringed.has(j) ? 4 : carbonyl ? 2 : 1);
  }
}

/** All symmetry-equivalent faces with growth distances after Bravais, Friedel, Donnay and Harker: 1/d(hkl). */
function faces([a, b, c]: [V3, V3, V3], operations: readonly Operation[]): Crystal['faces'] {
  const volume = dot(a, cross(b, c));
  const reciprocal = [cross(b, c), cross(c, a), cross(a, b)].map((v) => scale(v, 1 / volume));
  const all = new Map<string, { hkl: V3; g: V3 }>();
  for (const form of FORMS) {
    for (const { rows } of operations) {
      // Indices transform as a row vector: h' = h·R.
      const hkl = [0, 1, 2].map(
        (k) => form[0] * rows[0][k]! + form[1] * rows[1][k]! + form[2] * rows[2][k]! + 0,
      ) as V3;
      const g = hkl.reduce<V3>((sum, h, k) => add(sum, scale(reciprocal[k]!, h)), [0, 0, 0]);
      all.set(hkl.join(), { hkl, g });
    }
  }
  const slowest = Math.min(...[...all.values()].map(({ g }) => length(g)));
  return [...all.values()].map(({ hkl, g }) => ({ hkl, normal: unit(g), distance: length(g) / slowest }));
}

export function crystalFields(crystal: Crystal): Fields {
  return {
    position: { data: new Float32Array(crystal.positions.flat()), itemSize: 3 },
    element: { data: new Uint8Array(crystal.elements), itemSize: 1 },
    molecule: { data: new Uint8Array(crystal.molecule), itemSize: 1 },
    bonds: { data: new Uint16Array(crystal.bonds.flat()), itemSize: 2 },
    order: { data: new Uint8Array(crystal.orders), itemSize: 1 },
    faces: { data: new Float32Array(crystal.faces.flatMap((f) => [...f.normal, f.distance])), itemSize: 4 },
  };
}
