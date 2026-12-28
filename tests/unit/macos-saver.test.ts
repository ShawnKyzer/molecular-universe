import { execFileSync } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildIcns,
  buildIco,
  decodePngRgba,
  encodePngRgba,
  ICNS_CHUNKS,
  ICO_SIZES,
  resizeRgba,
} from '../../scripts/make-icons';
import { PALETTE_CHOICES, QUALITY_CHOICES, SETTINGS_KEY } from '../../src/settings';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngIhdr(png: Buffer): {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
} {
  expect(png.length).toBeGreaterThanOrEqual(33);
  expect(png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
  expect(png.readUInt32BE(8)).toBe(13);
  expect(png.toString('ascii', 12, 16)).toBe('IHDR');
  return {
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
    bitDepth: png[24]!,
    colorType: png[25]!,
  };
}

function parsePlistDict(xml: string): Map<string, string> {
  const entries = new Map<string, string>();
  const pattern = /<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/g;
  for (const match of xml.matchAll(pattern)) {
    entries.set(match[1]!, match[2]!);
  }
  return entries;
}

describe('cross-platform desktop icons', () => {
  it('desktop/icon.icns has a valid icns header, standard PNG chunks, and matching IHDR dimensions', () => {
    const icns = readFileSync(resolve('desktop/icon.icns'));
    expect(icns.length).toBeGreaterThan(16);
    expect(icns.toString('ascii', 0, 4)).toBe('icns');
    expect(icns.readUInt32BE(4)).toBe(icns.length);

    const found = new Map<string, { width: number; height: number; nonTransparent: number }>();
    let offset = 8;
    while (offset < icns.length) {
      expect(offset + 8).toBeLessThanOrEqual(icns.length);
      const type = icns.toString('ascii', offset, offset + 4);
      const chunkLength = icns.readUInt32BE(offset + 4);
      expect(chunkLength).toBeGreaterThan(8);
      expect(offset + chunkLength).toBeLessThanOrEqual(icns.length);

      const payload = icns.subarray(offset + 8, offset + chunkLength);
      const ihdr = readPngIhdr(payload);
      expect(ihdr.bitDepth).toBe(8);
      expect(ihdr.colorType).toBe(6);

      const decoded = decodePngRgba(payload);
      let nonTransparent = 0;
      for (let i = 3; i < decoded.data.length; i += 4) {
        if (decoded.data[i]! > 0) nonTransparent++;
      }
      found.set(type, { width: ihdr.width, height: ihdr.height, nonTransparent });
      offset += chunkLength;
    }

    expect(offset).toBe(icns.length);
    for (const { type, size } of ICNS_CHUNKS) {
      const entry = found.get(type);
      expect(entry, `chunk ${type}`).toBeDefined();
      expect(entry!.width).toBe(size);
      expect(entry!.height).toBe(size);
      expect(entry!.nonTransparent).toBeGreaterThan(0);
    }
    expect(found.get('ic07')).toMatchObject({ width: 128, height: 128 });
    expect(found.get('ic08')).toMatchObject({ width: 256, height: 256 });
    expect(found.get('ic09')).toMatchObject({ width: 512, height: 512 });
    expect(found.get('ic10')).toMatchObject({ width: 1024, height: 1024 });
  });

  it('desktop/icon.ico has a valid ICONDIR header, ICONDIRENTRY table, and PNG frames up to 256x256', () => {
    const ico = readFileSync(resolve('desktop/icon.ico'));
    expect(ico.length).toBeGreaterThan(22);
    expect(ico.readUInt16LE(0)).toBe(0); // idReserved
    expect(ico.readUInt16LE(2)).toBe(1); // idType = ICON
    const count = ico.readUInt16LE(4);
    expect(count).toBe(ICO_SIZES.length);

    const headerEnd = 6 + count * 16;
    let expectedOffset = headerEnd;
    const seenSizes: number[] = [];

    for (let i = 0; i < count; i++) {
      const entryOffset = 6 + i * 16;
      const widthByte = ico[entryOffset]!;
      const heightByte = ico[entryOffset + 1]!;
      const colorCount = ico[entryOffset + 2]!;
      const reserved = ico[entryOffset + 3]!;
      const planes = ico.readUInt16LE(entryOffset + 4);
      const bitCount = ico.readUInt16LE(entryOffset + 6);
      const bytesInRes = ico.readUInt32LE(entryOffset + 8);
      const imageOffset = ico.readUInt32LE(entryOffset + 12);

      const width = widthByte === 0 ? 256 : widthByte;
      const height = heightByte === 0 ? 256 : heightByte;
      expect(width).toBe(height);
      expect(colorCount).toBe(0);
      expect(reserved).toBe(0);
      expect(planes).toBe(1);
      expect(bitCount).toBe(32);
      expect(imageOffset).toBe(expectedOffset);
      expect(imageOffset + bytesInRes).toBeLessThanOrEqual(ico.length);

      const frame = ico.subarray(imageOffset, imageOffset + bytesInRes);
      const ihdr = readPngIhdr(frame);
      expect(ihdr.width).toBe(width);
      expect(ihdr.height).toBe(height);
      expect(ihdr.bitDepth).toBe(8);
      expect(ihdr.colorType).toBe(6);

      seenSizes.push(width);
      expectedOffset += bytesInRes;
    }

    expect(expectedOffset).toBe(ico.length);
    for (const required of [16, 32, 48, 256]) {
      expect(seenSizes).toContain(required);
    }
  });

  it('PNG codec and resizer round-trip synthetic RGBA pixels cleanly', () => {
    const synthetic = {
      width: 4,
      height: 4,
      data: new Uint8Array([
        255, 40, 20, 255, 20, 200, 120, 255, 10, 80, 240, 128, 0, 0, 0, 0, 240, 180, 30, 255, 90, 30, 200,
        255, 255, 255, 255, 64, 0, 0, 0, 0, 12, 34, 56, 255, 78, 90, 123, 200, 210, 140, 70, 255, 0, 0, 0, 0,
        0, 0, 0, 0, 50, 100, 150, 180, 200, 100, 50, 255, 255, 255, 255, 255,
      ]),
    };
    const decoded = decodePngRgba(encodePngRgba(synthetic));
    expect(decoded).toEqual(synthetic);

    const down = resizeRgba(synthetic, 2);
    expect(down.width).toBe(2);
    expect(down.height).toBe(2);

    const up = resizeRgba(synthetic, 8);
    expect(up.width).toBe(8);
    expect(up.height).toBe(8);

    expect(buildIcns(synthetic, [{ type: 'icp4', size: 16 }]).toString('ascii', 0, 4)).toBe('icns');
    expect(buildIco(synthetic, [16, 256]).readUInt16LE(4)).toBe(2);
  });
});

describe('macOS native ScreenSaver bundle sources', () => {
  it('macos/Info.plist defines required bundle metadata matching MolecularUniverseSaver.swift', () => {
    const plistXml = readFileSync(resolve('macos/Info.plist'), 'utf8');
    const swiftSrc = readFileSync(resolve('macos/MolecularUniverseSaver.swift'), 'utf8');
    const plist = parsePlistDict(plistXml);

    expect(plist.get('CFBundleIdentifier')).toBe('com.shawnkyzer.molecularuniverse.saver');
    expect(plist.get('CFBundleName')).toBe('Molecular Universe');
    expect(plist.get('CFBundleDisplayName')).toBe('Molecular Universe');
    expect(plist.get('CFBundleExecutable')).toBe('MolecularUniverse');
    expect(plist.get('CFBundlePackageType')).toBe('BNDL');
    expect(plist.get('LSMinimumSystemVersion')).toBe('13.0');
    expect(plist.get('CFBundleIconFile')).toBe('icon.icns');

    const principalClass = plist.get('NSPrincipalClass');
    expect(principalClass).toBe('MolecularUniverseView');
    expect(swiftSrc).toContain(`@objc(${principalClass})`);
    expect(swiftSrc).toMatch(
      new RegExp(`public\\s+final\\s+class\\s+${principalClass}\\s*:\\s*ScreenSaverView`),
    );
  });

  it('MolecularUniverseSaver.swift wires app://bundle scheme handling, preview clean mode, hitTest, teardown, and settings sync', () => {
    const swiftSrc = readFileSync(resolve('macos/MolecularUniverseSaver.swift'), 'utf8');

    expect(swiftSrc).toContain('WKURLSchemeHandler');
    expect(swiftSrc).toContain('app://bundle/index.html?clean');
    expect(swiftSrc).toContain('app://bundle/index.html');
    expect(swiftSrc).toContain('about:blank');
    expect(swiftSrc).toContain('drawsBackground');
    expect(swiftSrc).toContain('public override func hitTest(_ point: NSPoint) -> NSView?');
    expect(swiftSrc).toContain('public override var hasConfigureSheet: Bool');
    expect(swiftSrc).toContain('public override var configureSheet: NSWindow?');
    expect(swiftSrc).toContain('ScreenSaverDefaults(forModuleWithName:');
    expect(swiftSrc).toContain(SETTINGS_KEY);

    for (const quality of QUALITY_CHOICES) {
      expect(swiftSrc).toContain(`"${quality}"`);
    }
    for (const palette of PALETTE_CHOICES) {
      expect(swiftSrc).toContain(`"${palette}"`);
    }
  });

  it('macos/build-saver.sh is executable, passes POSIX sh -n syntax check, and succeeds with --verify-only', () => {
    const scriptPath = resolve('macos/build-saver.sh');
    accessSync(scriptPath, constants.X_OK);

    execFileSync('sh', ['-n', scriptPath], { stdio: 'pipe' });
    const output = execFileSync('sh', [scriptPath, '--verify-only'], { encoding: 'utf8' });
    expect(output).toContain('Verified macOS ScreenSaver sources');

    expect(() => execFileSync('sh', [scriptPath, '--unknown-flag'], { stdio: 'pipe' })).toThrow();
  });
});
