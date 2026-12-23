import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { add, cross, distance, dot, length, scale, type V3 } from '../../scripts/bake/math';
import { MOLECULES, type MoleculeKey } from '../../scripts/bake/molecules';
import { DATA_DIR, loadBaked } from '../../scripts/bake/mub';
import { composition, parseSdf } from '../../scripts/bake/sdf';
import { ELEMENTS } from '../../src/data/elements';

const SOURCES = join(import.meta.dirname, '../../data/sources');
const vectors = (data: ArrayLike<number>): V3[] =>
  Array.from({ length: data.length / 3 }, (_, i): V3 => [data[3 * i]!, data[3 * i + 1]!, data[3 * i + 2]!]);

const EXPECTED: Record<Exclude<MoleculeKey, 'alanine'>, [formula: string, mass: number]> = {
  caffeine: ['C₈H₁₀N₄O₂', 194.19],
  aspirin: ['C₉H₈O₄', 180.16],
  paracetamol: ['C₈H₉NO₂', 151.16],
  glucose: ['C₆H₁₂O₆', 180.16],
  dopamine: ['C₈H₁₁NO₂', 153.18],
  serotonin: ['C₁₀H₁₂N₂O', 176.21],
  atp: ['C₁₀H₁₆N₅O₁₃P₃', 507.18],
  cholesterol: ['C₂₇H₄₆O', 386.7],
  water: ['H₂O', 18.015],
  'vitamin-c': ['C₆H₈O₆', 176.12],
};

test.each(Object.entries(EXPECTED))('%s has its known formula and mass', (key, [formula, mass]) => {
  const source = composition(parseSdf(readFileSync(join(SOURCES, `${key}.sdf`), 'utf8')).elements);
  expect(source.formula).toBe(formula);
  expect(Math.abs(source.mass - mass)).toBeLessThanOrEqual(0.05);
  const baked = loadBaked('molecules');
  const meta = baked.meta.molecules as Record<string, object>;
  expect(meta[key]).toMatchObject({ ...source, cid: MOLECULES[key as MoleculeKey].cid });
  expect(composition(baked.arrays[`${key}.element`]!.data)).toEqual(source);
});

test('aromatic rings are marked, conjugated rings with a C=O are not', () => {
  const { arrays } = loadBaked('molecules');
  const aromatic = (key: string): number => arrays[`${key}.order`]!.data.filter((o) => o === 4).length;
  // Benzene ring 6; the two fused rings of indole and adenine share a bond; caffeine keeps its imidazole ring.
  expect(['paracetamol', 'serotonin', 'atp', 'caffeine', 'vitamin-c', 'glucose'].map(aromatic)).toEqual([
    6, 10, 10, 5, 0, 0,
  ]);
});

const PROTEINS = {
  '1ubq': { residues: 76, chains: 1 },
  '1ema': { residues: 228, chains: 1 },
  '4hhb': { residues: 574, chains: 4 },
  '1hzh': { residues: 1331, chains: 4 },
  '1n8z-fab': { residues: 434, chains: 2 },
  '1n8z-her2': { residues: 581, chains: 1 },
  '2hyy': { residues: 263, chains: 1 },
  '1kx5': { residues: 974, chains: 8 },
};

test.each(Object.entries(PROTEINS))('%s follows the data contract', (name, { residues, chains }) => {
  const { meta, arrays: a } = loadBaked(name);
  const ca = vectors(a.ca!.data);
  const atoms = vectors(a.atomPos!.data);
  const breaks = meta.chainBreaks as number[];
  expect(ca.length).toBe(residues);
  for (const key of ['ss', 'chain', 'hydropathy']) expect(a[key]!.data.length).toBe(residues);
  expect(new Set(a.chain!.data).size).toBe(chains);
  expect(a.atomElement!.data.length).toBe(atoms.length);
  expect(a.atomResidue!.data.length).toBe(atoms.length);
  expect(Math.max(...a.atomResidue!.data)).toBeLessThan(residues);
  expect([...a.atomElement!.data].every((z) => z in ELEMENTS)).toBe(true);
  expect(Math.max(...atoms.map(length))).toBeCloseTo(meta.radius as number, 3);

  // Breaks are exactly the chain starts and the gaps.
  const expected = ca.flatMap((p, i) =>
    i === 0 || a.chain!.data[i] !== a.chain!.data[i - 1] || distance(p, ca[i - 1]!) > 4.3 ? [i] : [],
  );
  expect(breaks).toEqual(expected);

  const guides = vectors(a.normal!.data);
  guides.forEach((n, i) => {
    expect(length(n)).toBeCloseTo(1, 4);
    if (!breaks.includes(i)) expect(dot(n, guides[i - 1]!)).toBeGreaterThanOrEqual(0);
  });

  const segment = (residue: number): number => breaks.findLastIndex((b) => b <= residue);
  const bonded = new Set<number>();
  const { data: bonds } = a.bonds!;
  for (let i = 0; i < bonds.length; i += 2) {
    const [p, q] = [bonds[i]!, bonds[i + 1]!];
    bonded.add(p).add(q);
    const [r, s] = [a.atomResidue!.data[p]!, a.atomResidue!.data[q]!];
    // Neighbours in number across a missing stretch must not be joined.
    if (Math.abs(r - s) === 1) expect(segment(r)).toBe(segment(s));
  }
  expect(bonded.size).toBe(atoms.length);
});

test('secondary structure: haemoglobin has helices and no sheets, GFP is mostly sheet', () => {
  const count = (name: string, code: number): number =>
    loadBaked(name).arrays.ss!.data.filter((s) => s === code).length;
  expect(count('4hhb', 1)).toBeGreaterThan(400);
  expect(count('4hhb', 2)).toBe(0);
  expect(count('1ema', 2)).toBeGreaterThan(100);
});

test('haemoglobin carries four haems, each iron bound to four nitrogens and a histidine', () => {
  const { atomElement, bonds } = loadBaked('4hhb').arrays;
  const irons = [...atomElement!.data].flatMap((z, i) => (z === 26 ? [i] : []));
  expect(irons.length).toBe(4);
  for (const iron of irons) {
    const partners: number[] = [];
    for (let i = 0; i < bonds!.data.length; i += 2) {
      const pair = [bonds!.data[i]!, bonds!.data[i + 1]!];
      if (pair.includes(iron)) partners.push(atomElement!.data[pair[0] === iron ? pair[1]! : pair[0]!]!);
    }
    expect(partners).toEqual([7, 7, 7, 7, 7]);
  }
});

test('imatinib has 37 heavy atoms and its known hydrogen bonds', () => {
  const { meta, arrays } = loadBaked('imatinib');
  expect(arrays.element!.data.length).toBe(37);
  expect(arrays.bonds!.data.length).toBe(41 * 2);
  const names = meta.contacts as string[];
  expect(names).toEqual(expect.arrayContaining(['Met318 N', 'Thr315 OG1', 'Glu286 OE2', 'Asp381 N']));
  const ends = vectors(arrays.contacts!.data);
  expect(ends.length).toBe(names.length * 2);
  // Both ends are atoms of the two files, so ligand and kinase share one frame.
  const ligand = vectors(arrays.position!.data);
  const kinase = vectors(loadBaked('2hyy').arrays.atomPos!.data);
  names.forEach((_, i) => {
    const [l, p] = [ends[2 * i]!, ends[2 * i + 1]!];
    expect(distance(l, p)).toBeLessThan(3.5);
    expect(Math.min(...ligand.map((a) => distance(a, l)))).toBeLessThan(1e-3);
    expect(Math.min(...kinase.map((a) => distance(a, p)))).toBeLessThan(1e-3);
  });
});

test('stacked base pairs continue both strands of a right-handed helix', () => {
  const { meta, arrays } = loadBaked('dna');
  expect(meta).toMatchObject({ rise: 3.38, twist: 34.3 });
  const links = meta.links as Record<string, [number, number][]>;
  const turn = (34.3 * Math.PI) / 180;
  const up = ([x, y, z]: V3): V3 => [
    x * Math.cos(turn) + z * Math.sin(turn),
    y + 3.38,
    z * Math.cos(turn) - x * Math.sin(turn),
  ];
  const atom = (pair: string, i: number): V3 => vectors(arrays[`${pair}.position`]!.data)[i]!;
  for (const [low, a] of Object.entries(links)) {
    for (const [high, b] of Object.entries(links)) {
      expect(distance(atom(low, a[0]![0]), up(atom(high, b[0]![1])))).toBeLessThan(2.5);
      expect(distance(up(atom(high, b[1]![0])), atom(low, a[1]![1]))).toBeLessThan(2.5);
    }
  }
});

test('nucleosomal DNA winds left-handed about 1.8 turns around +y at 42 Å', () => {
  const pairs = vectors(loadBaked('1kx5-dna').arrays.pairs!.data);
  expect(pairs.length).toBe(147);
  let turns = 0;
  let mean = 0;
  pairs.forEach((p, i) => {
    const radius = Math.hypot(p[0], p[2]);
    mean += radius / 147;
    // The two ends of the DNA come loose from the histones and lean outward.
    expect(Math.abs(radius - 42)).toBeLessThan(i < 10 || i > 136 ? 8 : 5);
    if (i === 0) return;
    const q = pairs[i - 1]!;
    turns += Math.atan2(p[0] * q[2] - p[2] * q[0], p[0] * q[0] + p[2] * q[2]) / (2 * Math.PI);
  });
  expect(Math.abs(mean - 42)).toBeLessThan(1);
  expect(pairs[146]![1]).toBeGreaterThan(pairs[0]![1]);
  expect(turns).toBeLessThan(-1.6);
  expect(turns).toBeGreaterThan(-1.9);
});

test('the crystal cell holds four whole, separate paracetamol molecules', () => {
  const { meta, arrays } = loadBaked('paracetamol-crystal');
  const { element, molecule, order } = arrays;
  const atoms = vectors(arrays.position!.data);
  const cell = meta.cell as [V3, V3, V3];
  expect(cell.map(length).map((x) => x.toFixed(4))).toEqual(['7.0939', '9.2625', '11.6570']);
  for (let m = 0; m < 4; m++) {
    expect(composition([...element!.data].filter((_, i) => molecule!.data[i] === m)).formula).toBe('C₈H₉NO₂');
  }
  expect(arrays.bonds!.data.length).toBe(4 * 20 * 2);
  expect([1, 2, 4].map((o) => order!.data.filter((x) => x === o).length)).toEqual([4 * 13, 4, 4 * 6]);

  // Packing: atoms of different molecules, also in neighbouring cells, never come closer than a hydrogen bond.
  let closest = Infinity;
  for (let shift = 0; shift < 27; shift++) {
    const s = [(shift % 3) - 1, (Math.floor(shift / 3) % 3) - 1, Math.floor(shift / 9) - 1];
    const offset = [0, 1, 2].map(
      (k) => s[0]! * cell[0][k]! + s[1]! * cell[1][k]! + s[2]! * cell[2][k]!,
    ) as V3;
    atoms.forEach((p, i) =>
      atoms.forEach((q, j) => {
        if (shift === 13 && molecule!.data[i] === molecule!.data[j]) return;
        closest = Math.min(closest, distance(p, [q[0] + offset[0], q[1] + offset[1], q[2] + offset[2]]));
      }),
    );
  }
  expect(closest).toBeGreaterThan(1.7);
});

test('all twelve crystal faces are present and bound a closed form', () => {
  const { data } = loadBaked('paracetamol-crystal').arrays.faces!;
  const faces = Array.from({ length: data.length / 4 }, (_, i) => ({
    n: [data[4 * i]!, data[4 * i + 1]!, data[4 * i + 2]!] as V3,
    d: data[4 * i + 3]!,
  }));
  expect(faces.length).toBe(12);
  for (const { n, d } of faces) {
    expect(length(n)).toBeCloseTo(1, 5);
    // Paracetamol is centrosymmetric: every face has its opposite.
    expect(faces.some((f) => dot(f.n, n) < -0.9999 && Math.abs(f.d - d) < 1e-5)).toBe(true);
  }

  // Corners are points where three planes meet and that no other plane cuts off.
  const corners = faces.map(() => 0);
  for (let i = 0; i < 12; i++) {
    for (let j = i + 1; j < 12; j++) {
      for (let k = j + 1; k < 12; k++) {
        const [a, b, c] = [faces[i]!, faces[j]!, faces[k]!];
        const det = dot(a.n, cross(b.n, c.n));
        if (Math.abs(det) < 1e-6) continue;
        const p = scale(
          add(scale(cross(b.n, c.n), a.d), add(scale(cross(c.n, a.n), b.d), scale(cross(a.n, b.n), c.d))),
          1 / det,
        );
        if (faces.every((f) => dot(f.n, p) < f.d + 1e-6)) for (const f of [i, j, k]) corners[f]!++;
      }
    }
  }
  expect(Math.min(...corners)).toBeGreaterThanOrEqual(3);
});

test('baked data stays within 25 MB', () => {
  const bytes = readdirSync(DATA_DIR).reduce((sum, file) => sum + statSync(join(DATA_DIR, file)).size, 0);
  expect(bytes).toBeLessThan(25 * 2 ** 20);
});
