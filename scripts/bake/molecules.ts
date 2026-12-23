import { centroid, sub, type V3 } from './math';
import type { Fields } from './mub';
import { radiusOf } from './protein';
import { composition, markAromatic, type Molecule, parseSdf } from './sdf';

/** PubChem compound per baked molecule. */
export const MOLECULES = {
  caffeine: { cid: 2519 },
  aspirin: { cid: 2244 },
  paracetamol: { cid: 1983 },
  glucose: { cid: 5793 },
  dopamine: { cid: 681 },
  serotonin: { cid: 5202 },
  atp: { cid: 5957 },
  cholesterol: { cid: 5997 },
  water: { cid: 962 },
  'vitamin-c': { cid: 54670067 },
  alanine: { cid: 5950 },
} as const;
export type MoleculeKey = keyof typeof MOLECULES;

/** The four arrays of a small molecule, named with an optional prefix. */
export function moleculeFields(prefix: string, { positions, elements, bonds, orders }: Molecule): Fields {
  return {
    [`${prefix}position`]: { data: new Float32Array(positions.flat()), itemSize: 3 },
    [`${prefix}element`]: { data: new Uint8Array(elements), itemSize: 1 },
    [`${prefix}bonds`]: { data: new Uint8Array(bonds.flat()), itemSize: 2 },
    [`${prefix}order`]: { data: new Uint8Array(orders), itemSize: 1 },
  };
}

export function bakeMolecules(sdf: (key: MoleculeKey) => string): {
  meta: Record<string, unknown>;
  fields: Fields;
} {
  const fields: Fields = {};
  const molecules: Record<string, { cid: number; formula: string; mass: number; radius: number }> = {};
  for (const key of Object.keys(MOLECULES) as MoleculeKey[]) {
    const raw = markAromatic(parseSdf(sdf(key)));
    const center = centroid(raw.positions);
    const positions = raw.positions.map((p): V3 => sub(p, center));
    Object.assign(fields, moleculeFields(`${key}.`, { ...raw, positions }));
    molecules[key] = {
      cid: MOLECULES[key].cid,
      ...composition(raw.elements),
      radius: radiusOf(positions),
    };
  }
  const radius = Math.max(...Object.values(molecules).map((m) => m.radius));
  return { meta: { center: [0, 0, 0], radius, molecules }, fields };
}
