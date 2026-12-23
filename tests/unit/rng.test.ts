import { expect, test } from 'vitest';
import { Rng } from '../../src/engine/rng';

test('the same seed gives the same sequence and another seed does not', () => {
  const draw = (seed: number) => {
    const rng = new Rng(seed);
    return Array.from({ length: 8 }, () => rng.next());
  };
  expect(draw(7)).toEqual(draw(7));
  expect(draw(7)).not.toEqual(draw(8));
});
