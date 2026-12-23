import { expect, test } from 'vitest';
import { loadBaked } from '../../scripts/bake/mub';
import { buildRibbon, chainSegments } from '../../src/components/ribbon';
import { buildTubes } from '../../src/components/tubes';

const PROTEINS = ['1ubq', '1ema', '4hhb', '2hyy', '1n8z-fab', '1n8z-her2', '1hzh', '1kx5'];

test.each(PROTEINS)('ribbon of %s is finite and stays inside its chain pieces', async (id) => {
  const protein = await loadBaked(id);
  const segments = chainSegments(protein);
  const { param, section, range, index } = buildRibbon(protein, segments, 4);
  expect(segments.length).toBeGreaterThan(0);
  expect(section.every((x) => Number.isFinite(x) && x >= 0)).toBe(true);
  for (let v = 0; v < range.length / 2; v++) {
    const s = param[v * 3]!;
    if (!(s >= range[v * 2]! && s <= range[v * 2 + 1]!)) throw new Error(`vertex ${v} leaves its segment`);
  }
  expect(Math.max(...index.subarray(0, 60_000))).toBeLessThan(param.length / 3);
});

test('a ribbon never bridges a chain or a gap in it', async () => {
  const protein = await loadBaked('1hzh');
  const chain = protein.arrays.chain!.data;
  const breaks = protein.meta.chainBreaks as number[];
  for (const [first, last] of chainSegments(protein)) {
    expect(chain[first]).toBe(chain[last]);
    expect(breaks.some((b) => b > first && b <= last)).toBe(false);
  }
});

test('tubes measure distance along the path and keep unit normals', () => {
  const geometry = buildTubes(
    [
      { points: [0, 0, 0, 0, 2, 0, 0, 2, 3], radii: [0.5, 0.4, 0.3], distance: 10, branch: 7 },
      { points: [1, 1, 1, 1, 1, 1, 2, 1, 1], radii: [0.1, 0.1, 0.1] },
    ],
    6,
  );
  const distance = geometry.getAttribute('aDistance');
  expect(distance.getX(0)).toBe(10);
  expect(distance.getX(14)).toBeCloseTo(15);
  expect(geometry.getAttribute('aBranch').getX(3)).toBe(7);
  const normal = geometry.getAttribute('normal');
  for (let i = 0; i < normal.count; i++) {
    expect(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i))).toBeCloseTo(1);
  }
});
