import { atomicNumber, element } from '../../src/data/elements';
import type { V3 } from './math';

export interface Molecule {
  positions: V3[];
  elements: number[];
  bonds: [number, number][];
  /** 1, 2, 3; 4 aromatic. */
  orders: number[];
}

/** Reads the first record of an SDF V2000 file, bond orders as written. */
export function parseSdf(text: string): Molecule {
  const lines = text.split(/\r?\n/);
  const counts = lines[3] ?? '';
  if (!counts.includes('V2000')) throw new Error('SDF: not a V2000 record');
  // Columns are fixed width and touch once numbers reach three digits.
  const atomCount = Number(counts.slice(0, 3));
  const bondCount = Number(counts.slice(3, 6));
  const molecule: Molecule = { positions: [], elements: [], bonds: [], orders: [] };
  for (const line of lines.slice(4, 4 + atomCount)) {
    molecule.positions.push([0, 10, 20].map((at) => Number(line.slice(at, at + 10))) as V3);
    molecule.elements.push(atomicNumber(line.slice(31, 34).trim()));
  }
  for (const line of lines.slice(4 + atomCount, 4 + atomCount + bondCount)) {
    const [a, b, order] = [0, 3, 6].map((at) => Number(line.slice(at, at + 3))) as V3;
    if (!(a >= 1 && a <= atomCount && b >= 1 && b <= atomCount)) throw new Error(`SDF: bad bond: ${line}`);
    molecule.bonds.push([a - 1, b - 1]);
    molecule.orders.push(order);
  }
  if (molecule.positions.flat().some(Number.isNaN) || molecule.bonds.length !== bondCount) {
    throw new Error('SDF: truncated or malformed record');
  }
  return molecule;
}

/** Hill formula with Unicode subscripts, and molecular mass in g/mol. */
export function composition(elements: Iterable<number>): { formula: string; mass: number } {
  const counts = new Map<string, number>();
  let mass = 0;
  for (const z of elements) {
    const { symbol, mass: weight } = element(z);
    counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
    mass += weight;
  }
  const rank = (s: string): string => (counts.has('C') && 'CH'.includes(s) ? ` ${s}` : s);
  const formula = [...counts.keys()]
    .toSorted((a, b) => (rank(a) < rank(b) ? -1 : 1))
    .map((s) => s + (counts.get(s) === 1 ? '' : subscript(counts.get(s)!)))
    .join('');
  return { formula, mass: Math.round(mass * 1000) / 1000 };
}

const subscript = (n: number): string => [...String(n)].map((d) => '₀₁₂₃₄₅₆₇₈₉'[Number(d)]).join('');

/** Rings of five or six atoms, as atom lists in ring order. */
export function smallRings(atomCount: number, bonds: readonly (readonly [number, number])[]): number[][] {
  const neighbours: number[][] = Array.from({ length: atomCount }, () => []);
  for (const [a, b] of bonds) {
    neighbours[a]!.push(b);
    neighbours[b]!.push(a);
  }
  const rings: number[][] = [];
  const walk = (path: number[]): void => {
    const [start] = path as [number];
    for (const next of neighbours[path.at(-1)!]!) {
      // Each ring is found once: from its lowest atom, in one of its two directions.
      if (next === start && path.length >= 5 && path[1]! < path.at(-1)!) rings.push([...path]);
      else if (next > start && path.length < 6 && !path.includes(next)) walk([...path, next]);
    }
  };
  for (let i = 0; i < atomCount; i++) walk([i]);
  return rings;
}

/** Marks bonds in rings with six π electrons as order 4. Rings with an exocyclic C=O stay Kekulé. */
export function markAromatic(molecule: Molecule): Molecule {
  const { elements, bonds, orders } = molecule;
  const rings = smallRings(elements.length, bonds);
  const inRing = new Set(rings.flat());
  /** π electrons the atom gives to a ring, or NaN when it breaks conjugation. */
  const electrons = elements.map((z, atom) => {
    const doubles = bonds.filter((b, i) => orders[i] === 2 && b.includes(atom)).flat();
    if (doubles.length > 0) return doubles.every((a) => inRing.has(a)) ? 1 : NaN;
    return z === 7 || z === 8 || z === 16 ? 2 : NaN;
  });
  const aromatic = [...orders];
  for (const ring of rings) {
    if (ring.reduce((sum, atom) => sum + electrons[atom]!, 0) !== 6) continue;
    bonds.forEach(([a, b], i) => {
      const gap = Math.abs(ring.indexOf(a) - ring.indexOf(b));
      if (ring.includes(a) && ring.includes(b) && (gap === 1 || gap === ring.length - 1)) aromatic[i] = 4;
    });
  }
  return { ...molecule, orders: aromatic };
}
