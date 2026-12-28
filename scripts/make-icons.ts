import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const ICNS_CHUNKS: readonly { readonly type: string; readonly size: number }[] = [
  { type: 'icp4', size: 16 },
  { type: 'icp5', size: 32 },
  { type: 'icp6', size: 64 },
  { type: 'ic07', size: 128 },
  { type: 'ic08', size: 256 },
  { type: 'ic09', size: 512 },
  { type: 'ic10', size: 1024 },
];

export const ICO_SIZES: readonly number[] = [16, 32, 48, 64, 128, 256];

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decodes an 8-bit non-interlaced RGBA PNG into raw RGBA pixels. */
export function decodePngRgba(png: Uint8Array): RgbaImage {
  const buf = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let seenIhdr = false;
  let seenIend = false;
  const idatChunks: Buffer[] = [];
  let offset = 8;

  while (offset < buf.length) {
    if (offset + 8 > buf.length) throw new Error('Truncated PNG chunk header');
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) throw new Error(`Truncated PNG chunk: ${type}`);

    const expectedCrc = buf.readUInt32BE(dataEnd);
    const actualCrc = crc32(buf.subarray(offset + 4, dataEnd));
    if (expectedCrc !== actualCrc) {
      throw new Error(`PNG CRC mismatch in ${type}`);
    }

    const chunk = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      if (length !== 13) throw new Error('Invalid IHDR length');
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      const bitDepth = chunk[8];
      const colorType = chunk[9];
      const compression = chunk[10];
      const filter = chunk[11];
      const interlace = chunk[12];
      if (bitDepth !== 8 || colorType !== 6 || compression !== 0 || filter !== 0 || interlace !== 0) {
        throw new Error(
          `Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`,
        );
      }
      seenIhdr = true;
    } else if (type === 'IDAT') {
      idatChunks.push(chunk);
    } else if (type === 'IEND') {
      seenIend = true;
      break;
    }

    offset = dataEnd + 4;
  }

  if (!seenIhdr || !seenIend || width <= 0 || height <= 0 || idatChunks.length === 0) {
    throw new Error('Incomplete PNG stream');
  }

  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * 4;
  const expectedBytes = height * (1 + stride);
  if (raw.length !== expectedBytes) {
    throw new Error(`Unexpected inflated PNG size: got ${raw.length}, expected ${expectedBytes}`);
  }

  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const filterType = raw[y * (1 + stride)]!;
    const srcRow = y * (1 + stride) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const byte = raw[srcRow + x]!;
      const left = x >= 4 ? out[dstRow + x - 4]! : 0;
      const up = y > 0 ? out[prevRow + x]! : 0;
      const upLeft = y > 0 && x >= 4 ? out[prevRow + x - 4]! : 0;

      let recon: number;
      switch (filterType) {
        case 0:
          recon = byte;
          break;
        case 1:
          recon = (byte + left) & 0xff;
          break;
        case 2:
          recon = (byte + up) & 0xff;
          break;
        case 3:
          recon = (byte + ((left + up) >> 1)) & 0xff;
          break;
        case 4:
          recon = (byte + paethPredictor(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG scanline filter: ${filterType}`);
      }
      out[dstRow + x] = recon;
    }
  }

  return { width, height, data: out };
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.allocUnsafe(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

/** Encodes raw 8-bit RGBA pixels into a compact, valid PNG buffer. */
export function encodePngRgba(image: RgbaImage): Buffer {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0 || data.length !== width * height * 4) {
    throw new Error('Invalid RGBA image dimensions');
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8 bits per channel
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (1 + stride));
  const candidate = new Uint8Array(stride);
  const best = new Uint8Array(stride);

  for (let y = 0; y < height; y++) {
    const rowOffset = y * stride;
    const prevOffset = (y - 1) * stride;
    let bestFilter = 0;
    let bestScore = Number.POSITIVE_INFINITY;

    for (let filter = 0; filter <= 4; filter++) {
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const cur = data[rowOffset + x]!;
        const left = x >= 4 ? data[rowOffset + x - 4]! : 0;
        const up = y > 0 ? data[prevOffset + x]! : 0;
        const upLeft = y > 0 && x >= 4 ? data[prevOffset + x - 4]! : 0;

        let filtered: number;
        switch (filter) {
          case 0:
            filtered = cur;
            break;
          case 1:
            filtered = (cur - left) & 0xff;
            break;
          case 2:
            filtered = (cur - up) & 0xff;
            break;
          case 3:
            filtered = (cur - ((left + up) >> 1)) & 0xff;
            break;
          default:
            filtered = (cur - paethPredictor(left, up, upLeft)) & 0xff;
            break;
        }
        candidate[x] = filtered;
        score += filtered < 128 ? filtered : 256 - filtered;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filter;
        best.set(candidate);
      }
    }

    const outOffset = y * (1 + stride);
    raw[outOffset] = bestFilter;
    Buffer.from(best.buffer, best.byteOffset, best.byteLength).copy(raw, outOffset + 1);
  }

  const compressed = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', new Uint8Array(0)),
  ]);
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function mitchellWeight(distance: number): number {
  const x = Math.abs(distance);
  const b = 1 / 3;
  const c = 1 / 3;
  if (x < 1) {
    return ((12 - 9 * b - 6 * c) * x * x * x + (-18 + 12 * b + 6 * c) * x * x + (6 - 2 * b)) / 6;
  }
  if (x < 2) {
    return (
      ((-b - 6 * c) * x * x * x + (6 * b + 30 * c) * x * x + (-12 * b - 48 * c) * x + (8 * b + 24 * c)) / 6
    );
  }
  return 0;
}

/**
 * Resizes a square or rectangular RGBA image to `targetSize x targetSize` in premultiplied-alpha space:
 * - exact area-integrated box filter for downscaling (clean anti-aliased silhouettes, no color bleed)
 * - Mitchell-Netravali bicubic filter for upscaling (smooth 1024x1024 Retina icon without ringing)
 */
export function resizeRgba(source: RgbaImage, targetSize: number): RgbaImage {
  if (targetSize <= 0 || !Number.isInteger(targetSize)) {
    throw new Error(`Invalid target icon size: ${targetSize}`);
  }
  if (source.width === targetSize && source.height === targetSize) {
    return { width: targetSize, height: targetSize, data: new Uint8Array(source.data) };
  }

  const out = new Uint8Array(targetSize * targetSize * 4);
  const srcW = source.width;
  const srcH = source.height;
  const src = source.data;

  if (targetSize < srcW || targetSize < srcH) {
    const scaleX = srcW / targetSize;
    const scaleY = srcH / targetSize;

    for (let dy = 0; dy < targetSize; dy++) {
      const sy0 = dy * scaleY;
      const sy1 = (dy + 1) * scaleY;
      const iy0 = Math.floor(sy0);
      const iy1 = Math.min(srcH - 1, Math.ceil(sy1) - 1);

      for (let dx = 0; dx < targetSize; dx++) {
        const sx0 = dx * scaleX;
        const sx1 = (dx + 1) * scaleX;
        const ix0 = Math.floor(sx0);
        const ix1 = Math.min(srcW - 1, Math.ceil(sx1) - 1);

        let sumPr = 0;
        let sumPg = 0;
        let sumPb = 0;
        let sumA = 0;
        let totalArea = 0;

        for (let sy = iy0; sy <= iy1; sy++) {
          const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
          if (wy <= 0) continue;
          for (let sx = ix0; sx <= ix1; sx++) {
            const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
            if (wx <= 0) continue;
            const area = wx * wy;
            const idx = (sy * srcW + sx) * 4;
            const a = src[idx + 3]! / 255;
            sumPr += src[idx]! * a * area;
            sumPg += src[idx + 1]! * a * area;
            sumPb += src[idx + 2]! * a * area;
            sumA += a * area;
            totalArea += area;
          }
        }

        const dstIdx = (dy * targetSize + dx) * 4;
        const alpha = totalArea > 0 ? sumA / totalArea : 0;
        if (alpha <= 1e-6) {
          out[dstIdx] = 0;
          out[dstIdx + 1] = 0;
          out[dstIdx + 2] = 0;
          out[dstIdx + 3] = 0;
        } else {
          const invPremult = 1 / sumA;
          out[dstIdx] = clampByte(sumPr * invPremult);
          out[dstIdx + 1] = clampByte(sumPg * invPremult);
          out[dstIdx + 2] = clampByte(sumPb * invPremult);
          out[dstIdx + 3] = clampByte(alpha * 255);
        }
      }
    }
    return { width: targetSize, height: targetSize, data: out };
  }

  // Upscaling via Mitchell-Netravali bicubic in premultiplied RGBA
  const scaleX = srcW / targetSize;
  const scaleY = srcH / targetSize;

  for (let dy = 0; dy < targetSize; dy++) {
    const centerY = (dy + 0.5) * scaleY - 0.5;
    const baseY = Math.floor(centerY);

    for (let dx = 0; dx < targetSize; dx++) {
      const centerX = (dx + 0.5) * scaleX - 0.5;
      const baseX = Math.floor(centerX);

      let sumPr = 0;
      let sumPg = 0;
      let sumPb = 0;
      let sumA = 0;
      let weightSum = 0;

      for (let ky = -1; ky <= 2; ky++) {
        const sy = Math.max(0, Math.min(srcH - 1, baseY + ky));
        const wy = mitchellWeight(centerY - (baseY + ky));
        for (let kx = -1; kx <= 2; kx++) {
          const sx = Math.max(0, Math.min(srcW - 1, baseX + kx));
          const w = wy * mitchellWeight(centerX - (baseX + kx));
          const idx = (sy * srcW + sx) * 4;
          const a = src[idx + 3]! / 255;
          sumPr += src[idx]! * a * w;
          sumPg += src[idx + 1]! * a * w;
          sumPb += src[idx + 2]! * a * w;
          sumA += a * w;
          weightSum += w;
        }
      }

      const dstIdx = (dy * targetSize + dx) * 4;
      const normA = weightSum !== 0 ? Math.max(0, Math.min(1, sumA / weightSum)) : 0;
      if (normA <= 1e-6 || sumA <= 1e-6) {
        out[dstIdx] = 0;
        out[dstIdx + 1] = 0;
        out[dstIdx + 2] = 0;
        out[dstIdx + 3] = 0;
      } else {
        out[dstIdx] = clampByte(sumPr / sumA);
        out[dstIdx + 1] = clampByte(sumPg / sumA);
        out[dstIdx + 2] = clampByte(sumPb / sumA);
        out[dstIdx + 3] = clampByte(normA * 255);
      }
    }
  }

  return { width: targetSize, height: targetSize, data: out };
}

/** Builds an Apple `.icns` container with PNG-encoded icon chunks (16x16 through 1024x1024). */
export function buildIcns(
  source: RgbaImage,
  chunks: readonly { readonly type: string; readonly size: number }[] = ICNS_CHUNKS,
): Buffer {
  const pngCache = new Map<number, Buffer>();
  const parts: Buffer[] = [];
  let totalLength = 8;

  for (const { type, size } of chunks) {
    if (Buffer.byteLength(type, 'ascii') !== 4) {
      throw new Error(`ICNS chunk type must be 4 ASCII bytes: ${type}`);
    }
    let png = pngCache.get(size);
    if (!png) {
      png = encodePngRgba(resizeRgba(source, size));
      pngCache.set(size, png);
    }
    const header = Buffer.allocUnsafe(8);
    header.write(type, 0, 4, 'ascii');
    header.writeUInt32BE(8 + png.length, 4);
    parts.push(header, png);
    totalLength += 8 + png.length;
  }

  const fileHeader = Buffer.allocUnsafe(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(totalLength, 4);
  return Buffer.concat([fileHeader, ...parts], totalLength);
}

/** Builds a Windows `.ico` container with multi-resolution 32-bit PNG frames. */
export function buildIco(source: RgbaImage, sizes: readonly number[] = ICO_SIZES): Buffer {
  if (sizes.length === 0) throw new Error('ICO requires at least one frame size');

  const frames = sizes.map((size) => {
    if (size < 1 || size > 256 || !Number.isInteger(size)) {
      throw new Error(`ICO frame size must be an integer between 1 and 256: ${size}`);
    }
    return { size, png: encodePngRgba(resizeRgba(source, size)) };
  });

  const headerSize = 6 + frames.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // Type 1 = ICON
  header.writeUInt16LE(frames.length, 4);

  let dataOffset = headerSize;
  frames.forEach(({ size, png }, index) => {
    const entryOffset = 6 + index * 16;
    header[entryOffset] = size === 256 ? 0 : size;
    header[entryOffset + 1] = size === 256 ? 0 : size;
    header[entryOffset + 2] = 0; // Palette count (0 for >= 8bpp)
    header[entryOffset + 3] = 0; // Reserved
    header.writeUInt16LE(1, entryOffset + 4); // Color planes
    header.writeUInt16LE(32, entryOffset + 6); // Bits per pixel
    header.writeUInt32LE(png.length, entryOffset + 8);
    header.writeUInt32LE(dataOffset, entryOffset + 12);
    dataOffset += png.length;
  });

  return Buffer.concat([header, ...frames.map((frame) => frame.png)], dataOffset);
}

export interface GenerateIconsOptions {
  readonly inputPath?: string;
  readonly icnsPath?: string;
  readonly icoPath?: string;
}

export function generateIcons(options: GenerateIconsOptions = {}): {
  readonly icnsBytes: number;
  readonly icoBytes: number;
} {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const inputPath = options.inputPath ?? join(root, 'desktop/icon.png');
  const icnsPath = options.icnsPath ?? join(root, 'desktop/icon.icns');
  const icoPath = options.icoPath ?? join(root, 'desktop/icon.ico');

  const source = decodePngRgba(readFileSync(inputPath));
  const icns = buildIcns(source);
  const ico = buildIco(source);

  writeFileSync(icnsPath, icns);
  writeFileSync(icoPath, ico);

  return { icnsBytes: icns.length, icoBytes: ico.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { icnsBytes, icoBytes } = generateIcons();
  console.log(
    `generated desktop/icon.icns (${Math.round(icnsBytes / 1024)} kB) and desktop/icon.ico (${Math.round(icoBytes / 1024)} kB)`,
  );
}
