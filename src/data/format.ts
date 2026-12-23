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

/** Array entry in the file header. `offset` is in bytes from the start of the payload, `length` in elements. */
export interface MubEntry {
  name: string;
  type: ArrayType;
  itemSize: number;
  offset: number;
  length: number;
}

const VIEWS = {
  f32: Float32Array,
  i16: Int16Array,
  u16: Uint16Array,
  u32: Uint32Array,
  i8: Int8Array,
  u8: Uint8Array,
} as const;

/** Bytes before the JSON header: the magic and the header length. */
const PREFIX = 8;
/** `MUB1` read as a little-endian uint32. */
const MAGIC = 0x3142554d;

const isCount = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;

export function readMub(buffer: ArrayBuffer): Baked {
  if (buffer.byteLength < PREFIX) throw new MubError('file is too short');
  const prefix = new DataView(buffer, 0, PREFIX);
  if (prefix.getUint32(0, true) !== MAGIC) throw new MubError('not a MUB1 file');
  const payload = PREFIX + prefix.getUint32(4, true);
  if (payload > buffer.byteLength) throw new MubError('header is truncated');

  let header: { meta: Record<string, unknown>; arrays: MubEntry[] };
  try {
    header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, PREFIX, payload - PREFIX)));
  } catch (cause) {
    throw new MubError('header is not valid JSON', { cause });
  }
  if (!header?.meta || !Array.isArray(header.arrays)) throw new MubError('header has no meta or arrays');

  const arrays: Record<string, BakedField> = {};
  for (const { name, type, itemSize, offset, length } of header.arrays) {
    const View = VIEWS[type];
    if (!View || !isCount(offset) || !isCount(length)) throw new MubError(`bad entry for ${name}`);
    const start = payload + offset;
    if (start % View.BYTES_PER_ELEMENT !== 0) throw new MubError(`${name} is not aligned`);
    if (start + length * View.BYTES_PER_ELEMENT > buffer.byteLength) {
      throw new MubError(`${name} lies outside the file`);
    }
    arrays[name] = { data: new View(buffer, start, length), itemSize };
  }
  return { meta: header.meta, arrays };
}
