import { expect, test } from 'vitest';
import { distance, dot, length, rmsd, type V3 } from '../../scripts/bake/math';
import { loadBaked } from '../../scripts/bake/mub';
import { closestApproach, dihedral, extend, gyration } from '../../scripts/bake/unfold';

const vectors = (data: ArrayLike<number>): V3[] =>
  Array.from({ length: data.length / 3 }, (_, i): V3 => [data[3 * i]!, data[3 * i + 1]!, data[3 * i + 2]!]);

const native = loadBaked('1ubq').arrays;
const unfold = loadBaked('1ubq-unfold').arrays;
const frames = (name: 'ca' | 'normal'): V3[][] => {
  const all = vectors(unfold[name]!.data);
  return Array.from({ length: 32 }, (_, f) => all.slice(f * 76, (f + 1) * 76));
};

test('extend places an atom at the dihedral that dihedral measures', () => {
  const [a, b, c]: V3[] = [
    [0, 1, 0.2],
    [0, 0, 0],
    [1.5, 0.1, 0],
  ];
  for (const twist of [-2.5, -1, 0.3, 3]) {
    const d = extend(a!, b!, c!, 1.4, 1.9, twist);
    expect(dihedral(a!, b!, c!, d)).toBeCloseTo(twist, 6);
    expect(distance(c!, d)).toBeCloseTo(1.4, 6);
  }
});

test('frame 0 is the crystal structure', () => {
  expect(unfold.ca!.data.length).toBe(32 * 76 * 3);
  expect(rmsd(frames('ca')[0]!, vectors(native.ca!.data))).toBeLessThan(0.3);
  frames('normal')[0]!.forEach((n, i) =>
    expect(dot(n, vectors(native.normal!.data)[i]!)).toBeGreaterThan(0.99),
  );
});

test('neighbouring Cα atoms keep their distance in every frame', () => {
  // Ubiquitin has no cis-proline, so the strict range holds everywhere.
  for (const frame of frames('ca')) {
    for (let i = 1; i < frame.length; i++) {
      const d = distance(frame[i - 1]!, frame[i]!);
      expect(d).toBeGreaterThan(3.6);
      expect(d).toBeLessThan(4);
    }
  }
});

test('it ends as a coil and never passes through itself on the way', () => {
  const ca = frames('ca');
  expect(gyration(ca[0]!)).toBeLessThan(13);
  expect(gyration(ca[31]!)).toBeGreaterThan(22);
  expect(gyration(ca[31]!)).toBeLessThan(28);
  for (const frame of ca) expect(closestApproach(frame)).toBeGreaterThan(3);
});

test('guides are unit vectors that turn without flipping between frames', () => {
  const guides = frames('normal');
  guides.forEach((frame, f) =>
    frame.forEach((n, i) => {
      expect(length(n)).toBeCloseTo(1, 4);
      if (f > 0) expect(dot(n, guides[f - 1]![i]!)).toBeGreaterThan(0.5);
    }),
  );
});
