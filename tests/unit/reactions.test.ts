import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { element } from '../../src/data/elements';
import { type Reaction, reactionPositions, REACTIONS } from '../../src/data/reactions';

/** Experimental lengths in ångström (CRC Handbook; NIST CCCBDB), by bond, order and side. */
const LITERATURE: Record<string, number> = {
  // HCl 1.275; NH₃ 1.012; NH₄⁺ 1.03. NaCl is the gas-phase molecule, 2.361; Cl₂ 1.988.
  'Cl-H 1': 1.275,
  'H-N 1': 1.02,
  'Cl-Na 1': 2.361,
  'Cl-Cl 1': 1.988,
  // Ethanol C–C 1.512, C–O 1.431, O–H 0.971; acetaldehyde C=O 1.216.
  'C-C 1': 1.51,
  'C-O 1': 1.431,
  'H-O 1': 0.971,
  'C-O 2': 1.216,
  'C-H 1': 1.1,
  // Nicotinamide ring: aromatic C–C 1.39 and C–N 1.34; dihydropyridine C=C 1.34; amide C–N 1.34.
  'C-C 4': 1.39,
  'C-N 4': 1.34,
  'C-C 2': 1.34,
  'C-N 1': 1.36,
};

const at = (positions: Float32Array, atom: number) => new Vector3().fromArray(positions, atom * 3);
const angle = (positions: Float32Array, a: number, middle: number, b: number) =>
  (at(positions, a)
    .sub(at(positions, middle))
    .angleTo(at(positions, b).sub(at(positions, middle))) *
    180) /
  Math.PI;

function count(symbols: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of symbols) out[s] = (out[s] ?? 0) + 1;
  return out;
}
function parse(formula: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [, symbol = '', n] of formula.matchAll(/([A-Z][a-z]?)(\d*)/g)) out[symbol] = Number(n || 1);
  return out;
}

const byId = (id: string) => REACTIONS.find((r) => r.id === id)!;

describe.each(REACTIONS.map((r) => [r.id, r] as const))('%s', (_, reaction: Reaction) => {
  const all = reaction.elements.map((_, i) => i);

  it.each(['reactants', 'products'] as const)('maps every atom to exactly one of the %s', (side) => {
    expect(reaction[side].flatMap((f) => f.atoms).toSorted((a, b) => a - b)).toEqual(all);
  });

  it.each(['reactants', 'products'] as const)('has the atoms that the formulas of its %s name', (side) => {
    for (const fragment of reaction[side]) {
      expect(count(fragment.atoms.map((i) => element(reaction.elements[i]!).symbol))).toEqual(
        parse(fragment.formula),
      );
    }
  });

  it('conserves charge', () => {
    const total = (side: Reaction['reactants']) => side.reduce((sum, f) => sum + f.charge, 0);
    expect(total(reaction.products)).toBe(total(reaction.reactants));
  });

  it.each([
    ['before', 'reactants'],
    ['after', 'products'],
  ] as const)('%s: bonds join atoms of one fragment at literature lengths', (when, side) => {
    const bonds = reaction.bonds.filter((bond) => bond[when]);
    for (const { a, b, order } of bonds) {
      expect(reaction[side].some((f) => f.atoms.includes(a) && f.atoms.includes(b))).toBe(true);
      const pair = [a, b].map((i) => element(reaction.elements[i]!).symbol).toSorted();
      let expected = LITERATURE[`${pair.join('-')} ${order}`]!;
      // Carbons that lose their aromatic bond keep a length near 1.45 beside a double bond.
      if (order === 1 && pair.join() === 'C,C' && Math.min(a, b) >= 9) expected = 1.47;
      const length = at(reaction[when], a).distanceTo(at(reaction[when], b));
      expect(Math.abs(length / expected - 1), `${pair} ${order}: ${length}`).toBeLessThan(0.15);
    }
  });

  it('keeps atoms apart at every beat', () => {
    const tumble = {
      reactants: reaction.reactants.map(() => new Vector3(0.4, 0.5, -0.3)),
      products: reaction.products.map(() => new Vector3(-0.3, 0.6, 0.2)),
    };
    const out = new Float32Array(reaction.elements.length * 3);
    for (let beat = 0; beat <= 1; beat += 0.01) {
      reactionPositions(reaction, beat, tumble, out);
      for (const a of all)
        for (const b of all) {
          if (a < b) expect(at(out, a).distanceTo(at(out, b))).toBeGreaterThan(0.75);
        }
    }
  });
});

it('turns pyramidal ammonia into tetrahedral ammonium', () => {
  const { before, after } = byId('acid-base');
  expect(angle(before, 1, 0, 2)).toBeCloseTo(107, 0);
  expect(angle(after, 1, 0, 2)).toBeCloseTo(109.5, 0);
  expect(angle(after, 1, 0, 4)).toBeCloseTo(109.5, 0);
});

it('flattens the alcohol carbon and folds the ring carbon', () => {
  const { before, after } = byId('oxidation');
  expect(angle(before, 1, 0, 2)).toBeCloseTo(109.5, 0);
  expect(angle(after, 1, 0, 2)).toBeCloseTo(120, 0);
  expect(angle(after, 15, 9, 3)).toBeCloseTo(109.5, 0);
});
