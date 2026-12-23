import { expect, test } from 'vitest';
import { orbitalDensity } from '../../src/components/orbital';

/** Midpoint sum over a cube of half width `reach` Bohr radii. */
function integrate(n: number, l: number, m: number, reach: number, cells = 96): number {
  const step = (2 * reach) / cells;
  let sum = 0;
  for (let i = 0; i < cells; i++) {
    for (let j = 0; j < cells; j++) {
      for (let k = 0; k < cells; k++) {
        const [x, y, z] = [i, j, k].map((c) => (c + 0.5) * step - reach) as [number, number, number];
        sum += orbitalDensity(n, l, m, x, y, z);
      }
    }
  }
  return sum * step ** 3;
}

test.each<[string, number, number, number]>([
  ['1s', 1, 0, 0],
  ['2s', 2, 0, 0],
  ['3p x', 3, 1, 1],
  ...[-1, 0, 1].map((m): [string, number, number, number] => [`2p m=${m}`, 2, 1, m]),
  ...[-2, -1, 0, 1, 2].map((m): [string, number, number, number] => [`3d m=${m}`, 3, 2, m]),
  ...[-3, -2, -1, 0, 1, 2, 3].map((m): [string, number, number, number] => [`4f m=${m}`, 4, 3, m]),
])('%s holds one electron', (_, n, l, m) => {
  const total = integrate(n, l, m, [0, 8, 17, 28, 42][n]!);
  expect(Math.abs(total - 1)).toBeLessThan(0.03);
});

test('matches textbook values', () => {
  expect(orbitalDensity(1, 0, 0, 0, 0, 0)).toBeCloseTo(1 / Math.PI, 10);
  // 2s has a spherical node at two Bohr radii, 2p z a nodal plane at z = 0.
  expect(orbitalDensity(2, 0, 0, 0, 2, 0)).toBeCloseTo(0, 12);
  expect(orbitalDensity(2, 1, 0, 1, 1, 0)).toBe(0);
  expect(orbitalDensity(2, 1, 0, 0, 0, 2)).toBeCloseTo((4 * Math.exp(-2)) / (32 * Math.PI), 10);
});

test('rejects impossible quantum numbers', () => {
  expect(() => orbitalDensity(2, 2, 0, 0, 0, 0)).toThrow(RangeError);
  expect(() => orbitalDensity(3, 1, 2, 0, 0, 0)).toThrow(RangeError);
});
