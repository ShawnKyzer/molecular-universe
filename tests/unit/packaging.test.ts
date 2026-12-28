import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  crc32,
  createZipArchive,
  findPortableExe,
  installScreensaverScript,
  packageScr,
  screensaverReadmeText,
} from '../../scripts/package-scr';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml') as { load: (input: string) => unknown };
const { DebugLogger } = require('builder-util') as {
  DebugLogger: new (isEnabled?: boolean) => unknown;
};
const { getConfig, validateConfiguration } = require('app-builder-lib/out/util/config/config') as {
  getConfig: (projectDir: string, configPath: string | null, configFromOptions: null) => Promise<unknown>;
  validateConfiguration: (config: unknown, debugLogger: unknown) => Promise<void>;
};

const ROOT = resolve(import.meta.dirname, '../..');

interface ParsedZipEntry {
  name: string;
  data: Buffer;
}

/** Reads entries from a PKZIP buffer via its End of Central Directory and Central Directory headers. */
function readZipEntries(archive: Buffer): ParsedZipEntry[] {
  expect(archive.readUInt32LE(archive.length - 22)).toBe(0x06054b50);
  const entryCount = archive.readUInt16LE(archive.length - 14);
  const centralSize = archive.readUInt32LE(archive.length - 10);
  const centralOffset = archive.readUInt32LE(archive.length - 6);
  expect(centralOffset + centralSize).toBe(archive.length - 22);

  const entries: ParsedZipEntry[] = [];
  let cursor = centralOffset;
  for (let i = 0; i < entryCount; i++) {
    expect(archive.readUInt32LE(cursor)).toBe(0x02014b50);
    const method = archive.readUInt16LE(cursor + 10);
    const expectedCrc = archive.readUInt32LE(cursor + 16);
    const compressedSize = archive.readUInt32LE(cursor + 20);
    const uncompressedSize = archive.readUInt32LE(cursor + 24);
    const nameLen = archive.readUInt16LE(cursor + 28);
    const extraLen = archive.readUInt16LE(cursor + 30);
    const commentLen = archive.readUInt16LE(cursor + 32);
    const localOffset = archive.readUInt32LE(cursor + 42);
    const name = archive.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');

    expect(archive.readUInt32LE(localOffset)).toBe(0x04034b50);
    const localNameLen = archive.readUInt16LE(localOffset + 26);
    const localExtraLen = archive.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const rawPayload = archive.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? inflateRawSync(rawPayload) : Buffer.from(rawPayload);

    expect(data.length).toBe(uncompressedSize);
    expect(crc32(data)).toBe(expectedCrc);
    entries.push({ name, data });
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

describe('scripts/package-scr.ts', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'mu-package-scr-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('packages win-unpacked into MolecularUniverse.scr, helper files, and a valid screensaver zip', () => {
    const unpackedDir = join(tempDir, 'win-unpacked');
    const resourcesDir = join(unpackedDir, 'resources');
    mkdirSync(resourcesDir, { recursive: true });

    const fakePeBinary = Buffer.from('MZ-unpacked-electron-binary-payload-'.repeat(12), 'utf8');
    writeFileSync(join(unpackedDir, 'Molecular Universe.exe'), fakePeBinary);
    writeFileSync(join(unpackedDir, 'ffmpeg.dll'), 'ffmpeg-stub');
    writeFileSync(join(resourcesDir, 'app.asar'), 'asar-bundle-stub');

    const result = packageScr({ releaseDir: tempDir, version: '1.2.3' });

    expect(result.unpackedScrPath).toBe(join(unpackedDir, 'MolecularUniverse.scr'));
    expect(result.installCmdPath).toBe(join(unpackedDir, 'install-screensaver.cmd'));
    expect(result.readmePath).toBe(join(unpackedDir, 'README-SCREENSAVER.txt'));
    expect(result.screensaverZipPath).toBe(join(tempDir, 'molecular-universe_1.2.3_x64_win-screensaver.zip'));
    expect(result.standaloneScrPath).toBeNull();

    expect(readFileSync(result.unpackedScrPath!)).toEqual(fakePeBinary);

    const cmdText = readFileSync(result.installCmdPath!, 'utf8');
    expect(cmdText).toBe(installScreensaverScript());
    expect(cmdText).toContain('InstallScreenSaver');
    expect(cmdText).toContain('MolecularUniverse.scr');
    expect(cmdText).toContain('\r\n');

    const readmeText = readFileSync(result.readmePath!, 'utf8');
    expect(readmeText).toBe(screensaverReadmeText());
    expect(readmeText).toContain('PORTABLE_EXECUTABLE_APP_FILENAME');

    const zipEntries = readZipEntries(readFileSync(result.screensaverZipPath!));
    const entryNames = zipEntries.map((entry) => entry.name);
    expect(entryNames).toContain('MolecularUniverse-Screensaver/MolecularUniverse.scr');
    expect(entryNames).toContain('MolecularUniverse-Screensaver/install-screensaver.cmd');
    expect(entryNames).toContain('MolecularUniverse-Screensaver/README-SCREENSAVER.txt');
    expect(entryNames).toContain('MolecularUniverse-Screensaver/ffmpeg.dll');
    expect(entryNames).toContain('MolecularUniverse-Screensaver/resources/app.asar');

    const zippedScr = zipEntries.find(
      (entry) => entry.name === 'MolecularUniverse-Screensaver/MolecularUniverse.scr',
    );
    expect(zippedScr?.data).toEqual(fakePeBinary);
  });

  it('copies the portable single-file executable to release/MolecularUniverse.scr', () => {
    const portableBytes = Buffer.from('MZ-nsis-portable-single-file-exe', 'utf8');
    const portablePath = join(tempDir, 'molecular-universe_1.0.1_x64_portable.exe');
    writeFileSync(portablePath, portableBytes);

    expect(findPortableExe(tempDir, '1.0.1')).toBe(portablePath);
    expect(findPortableExe(tempDir)).toBe(portablePath);

    const result = packageScr({ releaseDir: tempDir, version: '1.0.1' });
    expect(result.unpackedScrPath).toBeNull();
    expect(result.screensaverZipPath).toBeNull();
    expect(result.standaloneScrPath).toBe(join(tempDir, 'MolecularUniverse.scr'));
    expect(readFileSync(result.standaloneScrPath!)).toEqual(portableBytes);
  });

  it('packages both unpacked and portable screensavers when both exist and handles empty dirs cleanly', () => {
    const emptyResult = packageScr({ releaseDir: join(tempDir, 'missing'), version: '1.0.1' });
    expect(emptyResult).toEqual({
      unpackedScrPath: null,
      installCmdPath: null,
      readmePath: null,
      screensaverZipPath: null,
      standaloneScrPath: null,
    });

    const unpackedDir = join(tempDir, 'win-unpacked');
    mkdirSync(unpackedDir, { recursive: true });
    writeFileSync(join(unpackedDir, 'Molecular Universe.exe'), 'MZ-unpacked');
    writeFileSync(join(tempDir, 'molecular-universe_1.0.1_x64_portable.exe'), 'MZ-portable');

    const both = packageScr({ releaseDir: tempDir, version: '1.0.1' });
    expect(readFileSync(both.unpackedScrPath!, 'utf8')).toBe('MZ-unpacked');
    expect(readFileSync(both.standaloneScrPath!, 'utf8')).toBe('MZ-portable');
    expect(both.screensaverZipPath).toBe(join(tempDir, 'molecular-universe_1.0.1_x64_win-screensaver.zip'));
  });

  it('round-trips stored and deflated entries in createZipArchive and verifies portable.nsi flag forwarding', () => {
    const archive = createZipArchive([
      { name: 'tiny.bin', data: Buffer.from([1, 2, 3, 4]) },
      { name: 'compressible.txt', data: Buffer.from('A'.repeat(2048), 'utf8') },
    ]);
    const parsed = readZipEntries(archive);
    expect(parsed).toEqual([
      { name: 'tiny.bin', data: Buffer.from([1, 2, 3, 4]) },
      { name: 'compressible.txt', data: Buffer.from('A'.repeat(2048), 'utf8') },
    ]);

    const portableNsi = readFileSync(
      join(ROOT, 'node_modules/app-builder-lib/templates/nsis/portable.nsi'),
      'utf8',
    );
    expect(portableNsi).toContain('PORTABLE_EXECUTABLE_APP_FILENAME');
    expect(portableNsi).toContain('${StdUtils.GetAllParameters} $R0 0');
    expect(portableNsi).toContain('ExecWait "$INSTDIR\\${APP_EXECUTABLE_FILENAME} $R0"');
  });

  it('runs cleanly via the CLI entrypoint and exits non-zero if no Windows artifacts exist', () => {
    const tsxBin = join(ROOT, 'node_modules/.bin/tsx');
    const scriptPath = join(ROOT, 'scripts/package-scr.ts');

    expect(() => execFileSync(tsxBin, [scriptPath, '--dir', tempDir], { stdio: 'pipe' })).toThrow(
      /No Windows build artifacts found/,
    );

    writeFileSync(join(tempDir, 'molecular-universe_1.0.1_x64_portable.exe'), 'MZ-cli-test');
    const stdout = execFileSync(tsxBin, [scriptPath, '--dir', tempDir], { encoding: 'utf8' });
    expect(stdout).toContain('packaged standalone screensaver');
    expect(readFileSync(join(tempDir, 'MolecularUniverse.scr'), 'utf8')).toBe('MZ-cli-test');
  });
});

describe('electron-builder.yml, package.json, and GitHub Actions workflows', () => {
  it('validates electron-builder.yml schema and isolates Linux extraResources from macOS and Windows', async () => {
    const raw = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8');
    const config = yaml.load(raw) as Record<string, unknown>;

    const resolvedConfig = await getConfig(ROOT, join(ROOT, 'electron-builder.yml'), null);
    await expect(validateConfiguration(resolvedConfig, new DebugLogger(false))).resolves.toBeUndefined();

    expect(config.appId).toBe('com.shawnkyzer.molecularuniverse');
    expect(config.productName).toBe('Molecular Universe');
    expect(config.directories).toEqual({ output: 'release' });
    expect(config.files).toEqual(['dist/**', 'dist-desktop/**', '!node_modules/**']);

    // Linux shell/GNOME idle helpers must only be bundled on Linux, never top-level or on Mac/Win.
    expect(config.extraResources).toBeUndefined();
    const linux = config.linux as Record<string, unknown>;
    expect(linux.extraResources).toEqual([
      { from: 'desktop/launch.sh', to: 'launch.sh' },
      { from: 'desktop/idle', to: 'idle', filter: ['**/*.js'] },
    ]);
    expect(linux.target).toEqual([{ target: 'deb', arch: 'x64' }]);

    const mac = config.mac as Record<string, unknown>;
    expect(mac.extraResources).toBeUndefined();
    expect(mac.category).toBe('public.app-category.education');
    expect(mac.icon).toBe('desktop/icon.icns');
    expect(mac.darkModeSupport).toBe(true);
    expect(mac.target).toEqual([
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ]);

    const win = config.win as Record<string, unknown>;
    expect(win.extraResources).toBeUndefined();
    expect(win.icon).toBe('desktop/icon.ico');
    expect(win.target).toEqual([
      { target: 'nsis', arch: 'x64' },
      { target: 'portable', arch: 'x64' },
      { target: 'zip', arch: 'x64' },
    ]);

    expect(config.nsis).toEqual({
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
    });
    expect(config.portable).toEqual({
      artifactName: 'molecular-universe_${version}_${arch}_portable.exe',
    });
  });

  it('preserves existing package.json scripts and defines cross-platform icon and dist scripts', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    for (const preserved of [
      'dev',
      'build',
      'build:desktop',
      'typecheck',
      'lint',
      'format',
      'test',
      'e2e',
      'fetch-sources',
      'bake',
      'shots',
      'soak',
      'desktop',
      'dist',
    ]) {
      expect(pkg.scripts[preserved], `missing script ${preserved}`).toBeTruthy();
    }

    expect(pkg.scripts.icons).toBe('tsx scripts/make-icons.ts');
    expect(pkg.scripts['dist:linux']).toBe(
      'npm run build && npm run build:desktop && electron-builder --linux deb --publish never',
    );
    expect(pkg.scripts['dist:mac']).toBe(
      'npm run build && npm run build:desktop && electron-builder --mac dmg zip --publish never',
    );
    expect(pkg.scripts['dist:mac-saver']).toBe('npm run build && sh macos/build-saver.sh');
    expect(pkg.scripts['dist:win']).toBe(
      'npm run build && npm run build:desktop && electron-builder --win nsis portable zip --publish never && tsx scripts/package-scr.ts',
    );
  });

  it('configures multi-OS CI matrix with macOS .saver compilation and tag/manual Release workflow', () => {
    const ci = yaml.load(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
      jobs: {
        check: {
          strategy: { matrix: { os: string[] } };
          steps: { run?: string; if?: string }[];
        };
      };
    };

    expect(ci.jobs.check.strategy.matrix.os).toEqual(['ubuntu-24.04', 'macos-latest', 'windows-latest']);
    const ciRuns = ci.jobs.check.steps.map((step) => step.run).filter(Boolean);
    expect(ciRuns).toContain('npm run typecheck');
    expect(ciRuns).toContain('npm run lint');
    expect(ciRuns).toContain('npm test');
    expect(ciRuns).toContain('npm run build');
    expect(ciRuns).toContain('npm run build:desktop');
    expect(ciRuns).toContain('npm run dist:mac-saver');

    const macSaverStep = ci.jobs.check.steps.find((step) => step.run === 'npm run dist:mac-saver');
    expect(macSaverStep?.if).toContain('macos-latest');

    const release = yaml.load(readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8')) as {
      on: { workflow_dispatch?: unknown; push?: { tags?: string[] } };
      jobs: Record<
        string,
        {
          'runs-on': string;
          steps: { uses?: string; run?: string; with?: Record<string, unknown> }[];
        }
      >;
    };

    expect(release.on).toHaveProperty('workflow_dispatch');
    expect(release.on.push?.tags).toContain('v*');

    expect(release.jobs.linux?.['runs-on']).toBe('ubuntu-24.04');
    expect(release.jobs.macos?.['runs-on']).toBe('macos-latest');
    expect(release.jobs.windows?.['runs-on']).toBe('windows-latest');
    expect(release.jobs.publish).toBeDefined();

    const linuxUpload = release.jobs.linux?.steps.find((s) => s.uses === 'actions/upload-artifact@v4');
    expect(String(linuxUpload?.with?.path)).toContain('.deb');

    const macUpload = release.jobs.macos?.steps.find((s) => s.uses === 'actions/upload-artifact@v4');
    expect(String(macUpload?.with?.path)).toContain('MolecularUniverse.saver.zip');
    expect(String(macUpload?.with?.path)).toContain('.dmg');
    expect(String(macUpload?.with?.path)).toContain('.zip');

    const winUpload = release.jobs.windows?.steps.find((s) => s.uses === 'actions/upload-artifact@v4');
    expect(String(winUpload?.with?.path)).toContain('MolecularUniverse.scr');
    expect(String(winUpload?.with?.path)).toContain('.exe');
    expect(String(winUpload?.with?.path)).toContain('.zip');
  });
});
