import { describe, expect, it } from 'vitest';
import { CARDS } from '../../src/data/cards';
import { CARD_IDS } from '../../src/types';

// IUPAC abridged standard atomic weights.
const WEIGHTS: Record<string, number> = {
  H: 1.008,
  C: 12.011,
  N: 14.007,
  O: 15.999,
  P: 30.974,
  Na: 22.99,
  Cl: 35.45,
};

function formulaMass(formula: string): number {
  const ascii = formula.replace(/[₀-₉]/g, (digit) => String(digit.charCodeAt(0) - 0x2080));
  if (!/^(?:[A-Z][a-z]?\d*)+$/.test(ascii)) throw new Error(`Cannot parse formula ${formula}`);
  let mass = 0;
  for (const [, element = '', count] of ascii.matchAll(/([A-Z][a-z]?)(\d*)/g)) {
    const weight = WEIGHTS[element];
    if (weight === undefined) throw new Error(`No atomic weight for ${element}`);
    mass += weight * Number(count || 1);
  }
  return mass;
}

const MOLECULES = [
  'caffeine',
  'aspirin',
  'paracetamol',
  'glucose',
  'dopamine',
  'serotonin',
  'atp',
  'cholesterol',
  'water',
  'vitamin-c',
  'alanine',
] as const;

describe('CARDS', () => {
  it('has exactly one card per id', () => {
    expect(Object.keys(CARDS).toSorted()).toEqual([...CARD_IDS].toSorted());
  });

  it.each(CARD_IDS)('%s is complete', (id) => {
    const card = CARDS[id];
    expect(card.id).toBe(id);
    expect(card.title.trim()).not.toBe('');
    expect(card.discipline.trim()).not.toBe('');
    expect(card.fidelity.trim()).not.toBe('');
    expect(card.fact.trim()).not.toBe('');
    expect(card.fact.length).toBeLessThanOrEqual(90);
    expect(new URL(card.source).protocol).toBe('https:');
  });

  it.each(MOLECULES)('%s has a formula, a mass and its PubChem model', (id) => {
    const card = CARDS[id];
    expect(card.formula).toBeDefined();
    expect(card.mass).toBeDefined();
    expect(card.fidelity).toMatch(/^Computed 3D model · PubChem CID \d+$/);
  });

  it.each(CARD_IDS.filter((id) => CARDS[id].mass !== undefined))('%s mass matches its formula', (id) => {
    const { formula = '', mass = Number.NaN } = CARDS[id];
    expect(Math.abs(formulaMass(formula) - mass)).toBeLessThanOrEqual(0.05);
  });
});
