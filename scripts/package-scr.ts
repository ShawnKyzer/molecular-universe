import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';

export interface PackageScrOptions {
  releaseDir?: string;
  version?: string;
  productName?: string;
}

export interface PackageScrResult {
  unpackedScrPath: string | null;
  installCmdPath: string | null;
  readmePath: string | null;
  screensaverZipPath: string | null;
  standaloneScrPath: string | null;
}

export interface ZipEntry {
  name: string;
  data: Buffer;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds a standard PKZIP archive in memory using raw DEFLATE (method 8),
 * avoiding external zip binary dependencies across Linux, macOS, and Windows.
 */
export function createZipArchive(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name.replaceAll('\\', '/'), 'utf8');
    const uncompressed = entry.data;
    const deflated = deflateRawSync(uncompressed);
    const useDeflate = deflated.length < uncompressed.length;
    const payload = useDeflate ? deflated : uncompressed;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x21, 12); // mod date (1980-01-01)
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBytes, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x21, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(localOffset, 42);

    centralParts.push(centralHeader, nameBytes);
    localOffset += localHeader.length + nameBytes.length + payload.length;
  }

  const centralSize = centralParts.reduce((sum, buf) => sum + buf.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

export function installScreensaverScript(): string {
  return [
    '@echo off',
    'setlocal',
    'set "SRC=%~dp0"',
    'set "DEST=%LOCALAPPDATA%\\MolecularUniverse\\screensaver"',
    'echo Installing Molecular Universe screensaver to "%DEST%"...',
    'robocopy "%SRC%." "%DEST%" /MIR /NFL /NDL /NJH /NJS /NC /NS >nul',
    'if %ERRORLEVEL% GEQ 8 (',
    '  echo Failed to copy screensaver files ^(robocopy exit %ERRORLEVEL%^).',
    '  exit /b 1',
    ')',
    'rundll32.exe desk.cpl,InstallScreenSaver "%DEST%\\MolecularUniverse.scr"',
    '',
  ].join('\r\n');
}

export function screensaverReadmeText(): string {
  return [
    'Molecular Universe — Windows Screensaver (.scr)',
    '================================================',
    '',
    'Windows screensavers are standard PE executables with the .scr extension.',
    'Because Electron applications exist in two packaging forms, two .scr options exist:',
    '',
    '1. Unpacked folder (this directory)',
    '   - Run install-screensaver.cmd to copy this folder into',
    '     %LOCALAPPDATA%\\MolecularUniverse\\screensaver and open Windows Screen Saver Settings.',
    '   - Or leave MolecularUniverse.scr inside this folder (alongside resources\\ and the .dll',
    '     files it requires) and right-click MolecularUniverse.scr -> Install.',
    '   - Do not copy MolecularUniverse.scr out of this folder by itself; an unpacked Electron',
    '     executable depends on its sibling resources\\ directory and runtime DLLs.',
    '',
    '2. Standalone single-file MolecularUniverse.scr (release asset)',
    '   - Built from the electron-builder NSIS portable executable.',
    '   - The NSIS portable wrapper extracts the runtime bundle on demand, sets',
    '     PORTABLE_EXECUTABLE_APP_FILENAME, and forwards Windows screensaver flags',
    '     (/s, /c, /c:<hwnd>, /p <hwnd>) directly to the inner Electron binary.',
    '   - Right-click the standalone MolecularUniverse.scr -> Install from any folder.',
    '',
  ].join('\r\n');
}

function collectDirectoryFiles(dir: string, prefix: string): ZipEntry[] {
  const entries: ZipEntry[] = [];
  const names = readdirSync(dir).toSorted();
  for (const name of names) {
    const fullPath = join(dir, name);
    const zipPath = posix.join(prefix, name);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      entries.push(...collectDirectoryFiles(fullPath, zipPath));
    } else if (stats.isFile()) {
      entries.push({ name: zipPath, data: readFileSync(fullPath) });
    }
  }
  return entries;
}

export function findPortableExe(releaseDir: string, version?: string): string | null {
  if (!existsSync(releaseDir)) return null;
  if (version) {
    const exact = join(releaseDir, `molecular-universe_${version}_x64_portable.exe`);
    if (existsSync(exact) && statSync(exact).isFile()) return exact;
  }
  const candidates = readdirSync(releaseDir)
    .filter((name) => /^molecular-universe_.*_portable\.exe$/i.test(name))
    .toSorted();
  const match = candidates.at(-1);
  return match ? join(releaseDir, match) : null;
}

function readPackageVersion(): string {
  try {
    const pkgPath = join(import.meta.dirname, '../package.json');
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.length > 0) {
      return parsed.version;
    }
  } catch {
    // Fall back when run outside the repo root without an explicit version.
  }
  return '0.0.0';
}

export function packageScr(options: PackageScrOptions = {}): PackageScrResult {
  const releaseDir = resolve(options.releaseDir ?? 'release');
  const productName = options.productName ?? 'Molecular Universe';
  const version = options.version ?? readPackageVersion();

  let unpackedScrPath: string | null = null;
  let installCmdPath: string | null = null;
  let readmePath: string | null = null;
  let screensaverZipPath: string | null = null;
  let standaloneScrPath: string | null = null;

  const unpackedDir = join(releaseDir, 'win-unpacked');
  const unpackedExe = join(unpackedDir, `${productName}.exe`);
  if (existsSync(unpackedExe) && statSync(unpackedExe).isFile()) {
    unpackedScrPath = join(unpackedDir, 'MolecularUniverse.scr');
    copyFileSync(unpackedExe, unpackedScrPath);

    installCmdPath = join(unpackedDir, 'install-screensaver.cmd');
    writeFileSync(installCmdPath, installScreensaverScript(), 'utf8');

    readmePath = join(unpackedDir, 'README-SCREENSAVER.txt');
    writeFileSync(readmePath, screensaverReadmeText(), 'utf8');

    const zipEntries = collectDirectoryFiles(unpackedDir, 'MolecularUniverse-Screensaver');
    screensaverZipPath = join(releaseDir, `molecular-universe_${version}_x64_win-screensaver.zip`);
    writeFileSync(screensaverZipPath, createZipArchive(zipEntries));
  }

  const portableExe = findPortableExe(releaseDir, options.version ?? version);
  if (portableExe) {
    standaloneScrPath = join(releaseDir, 'MolecularUniverse.scr');
    copyFileSync(portableExe, standaloneScrPath);
  }

  return {
    unpackedScrPath,
    installCmdPath,
    readmePath,
    screensaverZipPath,
    standaloneScrPath,
  };
}

function parseCliArgs(argv: string[]): { releaseDir?: string } {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dir' && argv[i + 1]) {
      return { releaseDir: argv[i + 1] };
    }
    if (arg && !arg.startsWith('-')) {
      return { releaseDir: arg };
    }
  }
  return {};
}

const isMain = Boolean(process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename));

if (isMain) {
  const { releaseDir } = parseCliArgs(process.argv.slice(2));
  const result = packageScr({ releaseDir });
  if (!result.unpackedScrPath && !result.standaloneScrPath) {
    throw new Error(
      `No Windows build artifacts found in ${resolve(releaseDir ?? 'release')}. Run electron-builder --win first.`,
    );
  }
  if (result.unpackedScrPath) {
    console.log(`packaged unpacked screensaver: ${result.unpackedScrPath}`);
  }
  if (result.screensaverZipPath) {
    console.log(`packaged screensaver archive: ${result.screensaverZipPath}`);
  }
  if (result.standaloneScrPath) {
    console.log(`packaged standalone screensaver: ${result.standaloneScrPath}`);
  }
}
