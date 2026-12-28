import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIdleController, readIdleConfigFile } from '../../desktop/idle-daemon';
import {
  appEntryUrl,
  DISMISS_MOVE_THRESHOLD_PX,
  hasCursorMoved,
  idleConfigPaths,
  isScrExecutable,
  MAC_LAUNCH_AGENT_LABEL,
  macLaunchAgentPath,
  macLaunchAgentPlist,
  parseDesktopArgs,
  shouldDismissOnInput,
  shouldRelaunchViaShell,
  WIN_RUN_REGISTRY_KEY,
  WIN_RUN_REGISTRY_VALUE,
  winAutostartRegAddArgs,
  winAutostartRegDeleteArgs,
  winAutostartRegQueryArgs,
} from '../../desktop/platform';

describe('isScrExecutable', () => {
  it('recognizes .scr binaries case-insensitively and via portable wrapper env', () => {
    expect(isScrExecutable('C:\\Windows\\System32\\MolecularUniverse.scr')).toBe(true);
    expect(isScrExecutable('C:\\Screensavers\\MOLECULARUNIVERSE.SCR')).toBe(true);
    expect(isScrExecutable('C:\\App\\Molecular Universe.exe')).toBe(false);
    expect(
      isScrExecutable(
        'C:\\Users\\Alice\\AppData\\Local\\Temp\\Molecular Universe.exe',
        'D:\\Savers\\MolecularUniverse.scr',
      ),
    ).toBe(true);
  });
});

describe('parseDesktopArgs', () => {
  it.each(['/s', '/S', '-s', '-S', '--screensaver'])(
    'maps %s to screensaver mode with platform-appropriate input dismissal',
    (flag) => {
      const argv = [flag];
      expect(
        parseDesktopArgs({ argv, execPath: 'C:\\App\\MolecularUniverse.scr', platform: 'win32' }),
      ).toEqual({
        action: 'run',
        mode: 'screensaver',
        openSettings: false,
        dismissOnInput: true,
      });
      expect(
        parseDesktopArgs({
          argv,
          execPath: '/Applications/Molecular Universe.app/Contents/MacOS/Molecular Universe',
          platform: 'darwin',
        }),
      ).toEqual({
        action: 'run',
        mode: 'screensaver',
        openSettings: false,
        dismissOnInput: true,
      });
      expect(parseDesktopArgs({ argv, execPath: '/usr/bin/molecular-universe', platform: 'linux' })).toEqual({
        action: 'run',
        mode: 'screensaver',
        openSettings: false,
        dismissOnInput: false,
      });
    },
  );

  it('enables input dismissal on Linux only when --dismiss-on-input is passed', () => {
    expect(
      parseDesktopArgs({
        argv: ['--screensaver', '--dismiss-on-input'],
        execPath: '/usr/bin/molecular-universe',
        platform: 'linux',
      }),
    ).toEqual({
      action: 'run',
      mode: 'screensaver',
      openSettings: false,
      dismissOnInput: true,
    });
  });

  it.each(['/c', '/C', '/c:131942', '-c', '-c:9876', '--settings'])(
    'maps %s to manual mode with settings opened automatically',
    (flag) => {
      expect(
        parseDesktopArgs({ argv: [flag], execPath: 'C:\\App\\MolecularUniverse.scr', platform: 'win32' }),
      ).toEqual({
        action: 'run',
        mode: 'manual',
        openSettings: true,
        dismissOnInput: false,
      });
    },
  );

  it('opens settings when a .scr binary is invoked with no mode flags, while .exe runs manual mode', () => {
    expect(
      parseDesktopArgs({ argv: [], execPath: 'C:\\Windows\\MolecularUniverse.scr', platform: 'win32' }),
    ).toEqual({
      action: 'run',
      mode: 'manual',
      openSettings: true,
      dismissOnInput: false,
    });
    expect(
      parseDesktopArgs({
        argv: ['--no-sandbox'],
        execPath: 'C:\\Temp\\Molecular Universe.exe',
        portableExecPath: 'C:\\Users\\Alice\\MolecularUniverse.SCR',
        platform: 'win32',
      }),
    ).toEqual({
      action: 'run',
      mode: 'manual',
      openSettings: true,
      dismissOnInput: false,
    });
    expect(
      parseDesktopArgs({
        argv: [],
        execPath: 'C:\\Program Files\\Molecular Universe.exe',
        platform: 'win32',
      }),
    ).toEqual({
      action: 'run',
      mode: 'manual',
      openSettings: false,
      dismissOnInput: false,
    });
  });

  it.each([[['/p', '131942']], [['/P', '65536']], [['/p:131942']], [['-p', '131942']], [['-p:131942']]])(
    'maps %j to preview mode',
    (argv) => {
      expect(
        parseDesktopArgs({ argv, execPath: 'C:\\App\\MolecularUniverse.scr', platform: 'win32' }),
      ).toEqual({ action: 'preview' });
    },
  );

  it('does not confuse POSIX file paths with Windows /s /c /p flags', () => {
    expect(
      parseDesktopArgs({
        argv: ['--no-sandbox', '--ozone-platform=x11', '/c/Users/project'],
        execPath: '/usr/lib/electron/electron',
        platform: 'linux',
      }),
    ).toEqual({
      action: 'run',
      mode: 'manual',
      openSettings: false,
      dismissOnInput: false,
    });
  });

  it('parses autostart and idle-daemon flags', () => {
    expect(parseDesktopArgs({ argv: ['--enable-autostart'], execPath: 'app', platform: 'darwin' })).toEqual({
      action: 'enable-autostart',
    });
    expect(parseDesktopArgs({ argv: ['--disable-autostart'], execPath: 'app', platform: 'win32' })).toEqual({
      action: 'disable-autostart',
    });
    expect(parseDesktopArgs({ argv: ['--idle-daemon'], execPath: 'app', platform: 'win32' })).toEqual({
      action: 'idle-daemon',
    });
  });
});

describe('platform helpers', () => {
  it('relaunches via launch.sh only on Linux when MU_LAUNCHED is unset', () => {
    expect(shouldRelaunchViaShell('linux', {})).toBe(true);
    expect(shouldRelaunchViaShell('linux', { MU_LAUNCHED: '1' })).toBe(false);
    expect(shouldRelaunchViaShell('darwin', {})).toBe(false);
    expect(shouldRelaunchViaShell('win32', {})).toBe(false);
  });

  it('computes dismiss-on-input rules and Euclidean cursor threshold', () => {
    expect(shouldDismissOnInput('linux', false)).toBe(false);
    expect(shouldDismissOnInput('linux', true)).toBe(true);
    expect(shouldDismissOnInput('darwin', false)).toBe(true);
    expect(shouldDismissOnInput('win32', false)).toBe(true);

    expect(DISMISS_MOVE_THRESHOLD_PX).toBe(16);
    expect(hasCursorMoved({ x: 100, y: 100 }, { x: 109, y: 112 })).toBe(false); // 15 px
    expect(hasCursorMoved({ x: 100, y: 100 }, { x: 116, y: 100 })).toBe(true); // 16 px
    expect(hasCursorMoved({ x: 100, y: 100 }, { x: 112, y: 112 })).toBe(true); // ~16.97 px
  });

  it('builds app entry URLs with and without ?settings=1', () => {
    expect(appEntryUrl(false)).toBe('app://bundle/');
    expect(appEntryUrl(true)).toBe('app://bundle/?settings=1');
  });

  it('builds macOS LaunchAgent plist with XML-escaped ProgramArguments', () => {
    expect(macLaunchAgentPath('/Users/alice')).toBe(
      `/Users/alice/Library/LaunchAgents/${MAC_LAUNCH_AGENT_LABEL}.plist`,
    );
    const plist = macLaunchAgentPlist(
      '/Applications/Molecular & "Universe".app/Contents/MacOS/Molecular Universe',
    );
    expect(plist).toContain(`<string>${MAC_LAUNCH_AGENT_LABEL}</string>`);
    expect(plist).toContain(
      '<string>/Applications/Molecular &amp; &quot;Universe&quot;.app/Contents/MacOS/Molecular Universe</string>',
    );
    expect(plist).toContain('<string>--idle-daemon</string>');
    expect(plist).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(plist).toContain('<key>KeepAlive</key>\n  <true/>');
  });

  it('builds Windows Run registry arguments', () => {
    const exec = 'C:\\Program Files\\Molecular Universe\\Molecular Universe.exe';
    expect(winAutostartRegAddArgs(exec)).toEqual([
      'add',
      WIN_RUN_REGISTRY_KEY,
      '/v',
      WIN_RUN_REGISTRY_VALUE,
      '/t',
      'REG_SZ',
      '/d',
      `"${exec}" --idle-daemon`,
      '/f',
    ]);
    expect(winAutostartRegDeleteArgs()).toEqual([
      'delete',
      WIN_RUN_REGISTRY_KEY,
      '/v',
      WIN_RUN_REGISTRY_VALUE,
      '/f',
    ]);
    expect(winAutostartRegQueryArgs()).toEqual(['query', WIN_RUN_REGISTRY_KEY, '/v', WIN_RUN_REGISTRY_VALUE]);
  });
});

describe('idle daemon config & controller', () => {
  let tempDir: string | undefined;

  afterEach(() => {
    vi.useRealTimers();
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('reads ~/.config/molecular-universe/idle.json first and falls back to userData/idle.json', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'mu-idle-cfg-'));
    const home = join(tempDir, 'home');
    const userData = join(tempDir, 'userData');
    mkdirSync(userData, { recursive: true });
    writeFileSync(
      join(userData, 'idle.json'),
      JSON.stringify({ startAfterSeconds: 45, stopAfterMinutes: 5, runOnBattery: true }),
    );

    const paths = idleConfigPaths(home, userData);
    expect(readIdleConfigFile(paths)).toEqual({
      startAfterSeconds: 45,
      stopAfterMinutes: 5,
      runOnBattery: true,
    });

    mkdirSync(join(home, '.config', 'molecular-universe'), { recursive: true });
    writeFileSync(
      join(home, '.config', 'molecular-universe', 'idle.json'),
      JSON.stringify({ startAfterSeconds: 90, stopAfterMinutes: 20, runOnBattery: false }),
    );
    expect(readIdleConfigFile(paths)).toEqual({
      startAfterSeconds: 90,
      stopAfterMinutes: 20,
      runOnBattery: false,
    });
  });

  it('starts on idle, stops after stopAfterMinutes without re-spawning until user activity, and respects battery & lock', () => {
    vi.useFakeTimers();
    let idleSeconds = 0;
    let onBattery = false;
    let starts = 0;
    let stops = 0;
    let exitCallback: (() => void) | undefined;

    const controller = createIdleController({
      readConfig: () => ({ startAfterSeconds: 60, stopAfterMinutes: 1, runOnBattery: false }),
      getIdleSeconds: () => idleSeconds,
      isOnBattery: () => onBattery,
      spawnScreensaver: (onExit) => {
        starts++;
        exitCallback = onExit;
        return {
          stop() {
            stops++;
            onExit();
          },
        };
      },
    });

    idleSeconds = 30;
    controller.tick();
    expect(starts).toBe(0);

    // Reaches idle threshold on AC power -> starts once.
    idleSeconds = 60;
    controller.tick();
    expect(starts).toBe(1);

    // Still idle -> does not duplicate while running.
    idleSeconds = 70;
    controller.tick();
    expect(starts).toBe(1);

    // stopAfterMinutes (1 min) expires -> stops child, and does not re-launch during the same idle episode.
    vi.advanceTimersByTime(60_000);
    expect(stops).toBe(1);
    idleSeconds = 130;
    controller.tick();
    expect(starts).toBe(1);

    // User returns (idle resets), then goes idle again -> launches again.
    idleSeconds = 2;
    controller.tick();
    idleSeconds = 65;
    controller.tick();
    expect(starts).toBe(2);

    // Switching to battery stops the running screensaver when runOnBattery is false.
    onBattery = true;
    controller.onBattery();
    expect(stops).toBe(2);

    // Locked screen prevents starting and stops if locked mid-run.
    onBattery = false;
    idleSeconds = 0;
    controller.tick();
    controller.onLockScreen();
    idleSeconds = 100;
    controller.tick();
    expect(starts).toBe(2);

    controller.onUnlockScreen();
    idleSeconds = 0;
    controller.tick();
    idleSeconds = 100;
    controller.tick();
    expect(starts).toBe(3);

    exitCallback?.();
    controller.dispose();
  });
});
