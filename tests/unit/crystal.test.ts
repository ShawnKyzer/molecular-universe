import { Vector3, Vector4 } from 'three';
import { expect, test } from 'vitest';
import { clipHalfSpaces, type Polyhedron } from '../../src/components/crystal';

const cube = [
  new Vector4(1, 0, 0, 1),
  new Vector4(-1, 0, 0, 1),
  new Vector4(0, 1, 0, 1),
  new Vector4(0, -1, 0, 1),
  new Vector4(0, 0, 1, 1),
  new Vector4(0, 0, -1, 1),
];
const s = Math.sqrt(1 / 3);

/** Positive only when every loop runs counter-clockwise seen from outside. */
function volume({ vertices, faces }: Polyhedron): number {
  let sum = 0;
  for (const { loop } of faces) {
    for (let i = 2; i < loop.length; i++) {
      const [a, b, c] = [loop[0]!, loop[i - 1]!, loop[i]!].map((k) => vertices[k]!);
      sum += a!.dot(new Vector3().crossVectors(b!, c!)) / 6;
    }
  }
  return sum;
}

test('six planes make a cube', () => {
  const solid = clipHalfSpaces(cube);
  expect(solid.vertices).toHaveLength(8);
  expect(solid.faces.map((f) => f.loop.length)).toEqual([4, 4, 4, 4, 4, 4]);
  expect(volume(solid)).toBeCloseTo(8, 6);
});

test('cutting one corner replaces it with a triangle', () => {
  // Crosses the three edges at half their length: removes a corner of volume 1/6.
  const solid = clipHalfSpaces([...cube, new Vector4(s, s, s, 2 * s)]);
  expect(solid.vertices).toHaveLength(10);
  expect(solid.faces).toHaveLength(7);
  expect(solid.faces.at(-1)).toMatchObject({ plane: 6 });
  expect(solid.faces.at(-1)!.loop).toHaveLength(3);
  expect(volume(solid)).toBeCloseTo(8 - 1 / 6, 6);
});

test.each([
  ['far away', new Vector4(1, 0, 0, 5)],
  ['equal to a face', new Vector4(1, 0, 0, 1)],
  ['touching an edge', new Vector4(Math.SQRT1_2, Math.SQRT1_2, 0, Math.SQRT2)],
  ['touching a corner', new Vector4(s, s, s, 3 * s)],
])('a plane %s adds nothing', (_, plane) => {
  const solid = clipHalfSpaces([...cube, plane]);
  expect(solid.vertices).toHaveLength(8);
  expect(solid.faces.map((f) => f.plane)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(volume(solid)).toBeCloseTo(8, 6);
});
