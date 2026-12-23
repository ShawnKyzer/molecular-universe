import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type ArrayType,
  type Baked,
  type BakedArray,
  type BakedField,
  type MubEntry,
  readMub,
} from '../../src/data/format';

/** Where the baked files live; the app serves them from here. */
export const DATA_DIR = join(import.meta.dirname, '../../public/data');

export function loadBaked(name: string): Baked {
  return readMub(new Uint8Array(readFileSync(join(DATA_DIR, `${name}.mub`))).buffer);
}

export type Fields = Record<string, BakedField>;

const align4 = (n: number): number => (n + 3) & ~3;

function typeOf(data: BakedArray): ArrayType {
  if (data instanceof Float32Array) return 'f32';
  if (data instanceof Int16Array) return 'i16';
  if (data instanceof Uint16Array) return 'u16';
  if (data instanceof Uint32Array) return 'u32';
  return data instanceof Int8Array ? 'i8' : 'u8';
}

export function writeMub(meta: Record<string, unknown>, fields: Fields): ArrayBuffer {
  let size = 0;
  const arrays = Object.entries(fields).map(([name, { data, itemSize }]): MubEntry => {
    if (data.length % itemSize !== 0)
      throw new Error(`${name}: ${data.length} is not a multiple of ${itemSize}`);
    const offset = size;
    size = align4(size + data.byteLength);
    return { name, type: typeOf(data), itemSize, offset, length: data.length };
  });
  const json = new TextEncoder().encode(JSON.stringify({ meta, arrays }));
  const headerLength = align4(json.length);
  const out = new Uint8Array(8 + headerLength + size);
  out.set(new TextEncoder().encode('MUB1'));
  new DataView(out.buffer).setUint32(4, headerLength, true);
  // Trailing spaces keep the padded header valid JSON.
  out.fill(0x20, 8, 8 + headerLength).set(json, 8);
  for (const { name, offset } of arrays) {
    const { data } = fields[name]!;
    out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 8 + headerLength + offset);
  }
  return out.buffer;
}
