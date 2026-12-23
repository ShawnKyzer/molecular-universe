import { expect, test } from 'vitest';
import { distance, dot, unit, type V3 } from '../../scripts/bake/math';
import { loadBaked } from '../../scripts/bake/mub';
import { buildSurface, type Mesh, openEdges, signedVolume } from '../../scripts/bake/surface';

const carbon = (positions: V3[], partner?: V3[]) =>
  buildSurface({
    positions,
    elements: positions.map(() => 6),
    residues: positions.map((_, i) => i),
    spacing: 0.5,
    partner,
  });
const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;

test('one atom becomes a closed sphere of its van der Waals radius, facing outward', () => {
  const s = carbon([[3, -2, 1]]);
  expect(openEdges(s)).toBe(0);
  const sphere = (4 / 3) * Math.PI * 1.7 ** 3;
  expect(signedVolume(s) / sphere).toBeGreaterThan(0.9);
  expect(signedVolume(s) / sphere).toBeLessThan(1.05);
  s.positions.forEach((p, i) => {
    const out = unit([p[0] - 3, p[1] + 2, p[2] - 1]);
    expect(dot(out, s.normals[i]!)).toBeGreaterThan(0.999);
  });
  expect(Math.min(...s.ao)).toBe(1);
});

test('openEdges finds a missing triangle', () => {
  const s = carbon([[0, 0, 0]]);
  expect(openEdges({ ...s, index: s.index.slice(3) })).toBe(3);
});

/** Atoms spread over a sphere of radius 7, optionally without a cap around +y. */
const shell = (open: boolean): V3[] =>
  Array.from({ length: 220 }, (_, i): V3 => {
    const y = 1 - (2 * i + 1) / 220;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.399963;
    return [7 * r * Math.cos(a), 7 * y, 7 * r * Math.sin(a)];
  }).filter((p) => !open || p[1] < 5.5);

test('sealed cavities are filled, and pockets with a mouth stay and are dark', () => {
  const inner = (m: Mesh): number[] => m.positions.flatMap((p, i) => (distance(p, [0, 0, 0]) < 6 ? [i] : []));
  expect(inner(carbon(shell(false)))).toEqual([]);

  const cup = carbon(shell(true));
  const pocket = inner(cup);
  expect(openEdges(cup)).toBe(0);
  expect(pocket.length).toBeGreaterThan(100);
  const outer = cup.ao.filter((_, i) => distance(cup.positions[i]!, [0, 0, 0]) > 8);
  expect(mean(pocket.map((i) => cup.ao[i]!))).toBeLessThan(mean(outer) / 2);
});

test('vertices know their nearest residue and whether the partner is near', () => {
  const s = carbon(
    [
      [0, 0, 0],
      [20, 0, 0],
    ],
    [[24, 0, 0]],
  );
  s.positions.forEach((p, i) => {
    expect(s.residues[i]).toBe(p[0] < 10 ? 0 : 1);
    expect(s.tags[i]).toBe(distance(p, [24, 0, 0]) <= 5 ? 1 : 0);
  });
  expect(s.tags).toContain(1);
});

const NAMES = ['1ubq', '1ema', '4hhb', '1hzh', '1n8z-fab', '1n8z-her2', '2hyy', '1kx5'];

test.each(NAMES)('the baked surface of %s is closed and faces outward', (name) => {
  const { meta, arrays } = loadBaked(`${name}-surface`);
  const k = (meta.extent as number) / 32767;
  const q = arrays.position!.data;
  const mesh: Mesh = {
    positions: Array.from({ length: q.length / 3 }, (_, i): V3 => [
      q[3 * i]! * k,
      q[3 * i + 1]! * k,
      q[3 * i + 2]! * k,
    ]),
    index: [...arrays.index!.data],
  };
  expect(openEdges(mesh)).toBe(0);
  expect(signedVolume(mesh)).toBeGreaterThan(0);
});

test('the imatinib pocket is much darker than the rest of the kinase', () => {
  const { ao, tag } = loadBaked('2hyy-surface').arrays;
  const shade = (t: number): number => mean([...ao!.data].filter((_, i) => tag!.data[i] === t));
  expect(shade(1)).toBeLessThan(shade(0) / 2);
});
