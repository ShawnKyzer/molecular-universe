export type ArrayType = 'f32' | 'i16' | 'u16' | 'u32' | 'i8' | 'u8';
export type BakedArray = Float32Array | Int16Array | Uint16Array | Uint32Array | Int8Array | Uint8Array;

export interface BakedField {
  data: BakedArray;
  itemSize: number;
}

export class MubError extends Error {
  override name = 'MubError';
}

/** Parsed `.mub` file. `arrays` are views into the file's buffer. */
export interface Baked {
  meta: Record<string, unknown>;
  arrays: Record<string, BakedField>;
}

export function readMub(_buffer: ArrayBuffer): Baked {
  throw new MubError('not implemented');
}
