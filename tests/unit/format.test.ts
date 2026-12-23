import { expect, test } from 'vitest';
import { writeMub } from '../../scripts/bake/mub';
import { MubError, readMub } from '../../src/data/format';

const fields = {
  odd: { data: new Uint8Array([1, 2, 255]), itemSize: 1 },
  points: { data: new Float32Array([0.5, -1.25, 3]), itemSize: 3 },
  signed: { data: new Int16Array([-32767, 7]), itemSize: 2 },
  normal: { data: new Int8Array([-127, 0, 127]), itemSize: 3 },
  small: { data: new Uint16Array([65535]), itemSize: 1 },
  index: { data: new Uint32Array([4000000000, 1]), itemSize: 1 },
  none: { data: new Float32Array(0), itemSize: 3 },
};
const file = (): ArrayBuffer => writeMub({ name: 'Cα' }, fields);

/** Builds a file with a header that the writer would never produce. */
function withHeader(header: unknown, payloadBytes: number): ArrayBuffer {
  let json = JSON.stringify(header);
  json = json.padEnd(Math.ceil(json.length / 4) * 4);
  const out = new Uint8Array(8 + json.length + payloadBytes);
  out.set(new TextEncoder().encode(`MUB1`));
  new DataView(out.buffer).setUint32(4, json.length, true);
  out.set(new TextEncoder().encode(json), 8);
  return out.buffer;
}

test('every array type survives a round trip', () => {
  const baked = readMub(file());
  expect(baked.meta).toEqual({ name: 'Cα' });
  expect(baked.arrays).toEqual(fields);
});

test('arrays are views into the file, not copies', () => {
  const buffer = file();
  for (const { data } of Object.values(readMub(buffer).arrays)) expect(data.buffer).toBe(buffer);
});

test('rejects a file with other magic', () => {
  const buffer = file();
  new Uint8Array(buffer)[3] = 0x32;
  expect(() => readMub(buffer)).toThrow(MubError);
});

test('rejects a file cut at any of its parts', () => {
  const buffer = file();
  for (const size of [0, 6, 8, 40, buffer.byteLength - 4]) {
    expect(() => readMub(buffer.slice(0, size)), `${size} bytes`).toThrow(MubError);
  }
});

test('rejects entries outside the payload, misaligned, or of unknown type', () => {
  const entry = { name: 'a', type: 'f32', itemSize: 1, offset: 0, length: 2 };
  const read = (change: object) => () =>
    readMub(withHeader({ meta: {}, arrays: [{ ...entry, ...change }] }, 8));
  expect(read({})).not.toThrow();
  for (const change of [
    { length: 3 },
    { offset: 8 },
    { offset: -4 },
    { offset: 2, length: 1 },
    { type: 'f64' },
  ]) {
    expect(read(change), JSON.stringify(change)).toThrow(MubError);
  }
});
