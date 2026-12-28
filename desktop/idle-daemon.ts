import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { App, PowerMonitor } from 'electron';
import { type IdleConfig, parseConfig, shouldStart } from './idle/logic.js';
import { idleConfigPaths } from './platform';

const POLL_INTERVAL_MS = 2000;
const KILL_AFTER_MS = 3000;
const DAEMON_LOCK_DIR = 'mu-idle-daemon';

export interface DaemonIdleConfig extends IdleConfig {
  stopAfterMinutes: number;
}

export interface RunningScreensaver {
  stop(): void;
}

export interface IdleControllerDeps {
  readConfig(): DaemonIdleConfig;
  getIdleSeconds(): number;
  isOnBattery(): boolean;
  spawnScreensaver(onExit: () => void): RunningScreensaver;
}

export interface IdleController {
  tick(): void;
  onBattery(): void;
  onLockScreen(): void;
  onUnlockScreen(): void;
  dispose(): void;
}

/** Reads the first existing `idle.json` from the candidate paths, falling back to defaults. */
export function readIdleConfigFile(paths: readonly string[]): DaemonIdleConfig {
  for (const file of paths) {
    if (!existsSync(file)) continue;
    try {
      return parseConfig(readFileSync(file, 'utf8')) as DaemonIdleConfig;
    } catch {
      return parseConfig('') as DaemonIdleConfig;
    }
  }
  return parseConfig('') as DaemonIdleConfig;
}

/** Pure state machine driving the cross-platform idle watcher. */
export function createIdleController(deps: IdleControllerDeps): IdleController {
  let locked = false;
  let running: RunningScreensaver | null = null;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let launchedInEpisode = false;
  let lastIdleSeconds = 0;

  const clearStopTimer = () => {
    if (stopTimer !== undefined) {
      clearTimeout(stopTimer);
      stopTimer = undefined;
    }
  };

  const stopRunning = () => {
    clearStopTimer();
    running?.stop();
  };

  return {
    tick() {
      const config = deps.readConfig();
      const idleSeconds = deps.getIdleSeconds();
      const onBattery = deps.isOnBattery();

      if (idleSeconds < config.startAfterSeconds || idleSeconds < lastIdleSeconds) {
        launchedInEpisode = false;
      }
      lastIdleSeconds = idleSeconds;

      if (running && onBattery && !config.runOnBattery) {
        stopRunning();
        return;
      }

      if (idleSeconds < config.startAfterSeconds || launchedInEpisode) return;
      if (!shouldStart({ onBattery, runOnBattery: config.runOnBattery, locked, running: running !== null })) {
        return;
      }

      launchedInEpisode = true;
      let finished = false;
      const handle = deps.spawnScreensaver(() => {
        if (finished) return;
        finished = true;
        clearStopTimer();
        if (running === handle) running = null;
      });
      if (!finished) {
        running = handle;
        if (config.stopAfterMinutes > 0) {
          stopTimer = setTimeout(() => stopRunning(), config.stopAfterMinutes * 60_000);
        }
      }
    },

    onBattery() {
      if (running && !deps.readConfig().runOnBattery) stopRunning();
    },

    onLockScreen() {
      locked = true;
      stopRunning();
    },

    onUnlockScreen() {
      locked = false;
    },

    dispose() {
      stopRunning();
    },
  };
}

/** Runs the headless background Electron idle watcher for macOS LaunchAgent and Windows Run autostart. */
export function startIdleDaemon({ app, powerMonitor }: { app: App; powerMonitor: PowerMonitor }): void {
  const appUserData = app.getPath('userData');
  // Separate userData directory gives the daemon its own single-instance lock so `--screensaver` never collides with it.
  app.setPath('userData', join(appUserData, DAEMON_LOCK_DIR));
  if (!app.requestSingleInstanceLock()) {
    app.exit(0);
    return;
  }

  if (process.platform === 'darwin') app.dock?.hide();
  app.on('window-all-closed', () => {});

  void app.whenReady().then(() => {
    if (process.platform === 'darwin') app.dock?.hide();
    const configPaths = idleConfigPaths(app.getPath('home'), appUserData, process.env.XDG_CONFIG_HOME);

    const controller = createIdleController({
      readConfig: () => readIdleConfigFile(configPaths),
      getIdleSeconds: () => powerMonitor.getSystemIdleTime(),
      isOnBattery: () => powerMonitor.isOnBatteryPower(),
      spawnScreensaver: (onExit) => {
        const args = app.isPackaged ? ['--screensaver'] : [app.getAppPath(), '--screensaver'];
        const child = spawn(process.execPath, args, { stdio: 'ignore' });
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          if (killTimer !== undefined) clearTimeout(killTimer);
          onExit();
        };
        child.once('exit', finish);
        child.once('error', finish);
        return {
          stop() {
            if (done || child.exitCode !== null) return;
            try {
              child.kill();
            } catch {
              finish();
              return;
            }
            if (process.platform !== 'win32') {
              killTimer = setTimeout(() => {
                try {
                  child.kill('SIGKILL');
                } catch {
                  // Already exited.
                }
              }, KILL_AFTER_MS);
              killTimer.unref();
            }
          },
        };
      },
    });

    powerMonitor.on('on-battery', () => controller.onBattery());
    powerMonitor.on('lock-screen', () => controller.onLockScreen());
    powerMonitor.on('unlock-screen', () => controller.onUnlockScreen());

    const timer = setInterval(() => controller.tick(), POLL_INTERVAL_MS);
    controller.tick();

    const shutdown = () => {
      clearInterval(timer);
      controller.dispose();
    };
    app.on('before-quit', shutdown);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => {
        shutdown();
        app.exit(0);
      });
    }
  });
}
