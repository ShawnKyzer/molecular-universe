import type { Baked, BakedArray } from '../data/format';

/** Array of a baked file by name. */
export function field(baked: Baked, name: string): BakedArray {
  const entry = baked.arrays[name];
  if (!entry) throw new Error(`Baked data has no array ${name}`);
  return entry.data;
}
