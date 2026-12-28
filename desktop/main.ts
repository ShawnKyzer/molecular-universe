import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as setTimeoutAsync } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  type IpcMainEvent,
  ipcMain,
  Menu,
  net,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  screen,
  session,
} from 'electron';
import { startIdleDaemon } from './idle-daemon';
import {
  appEntryUrl,
  DISMISS_GRACE_MS,
  type DesktopMode,
  hasCursorMoved,
  MAC_LAUNCH_AGENT_LABEL,
  macLaunchAgentPath,
  macLaunchAgentPlist,
  parseDesktopArgs,
  type ScreenPoint,
  shouldRelaunchViaShell,
  winAutostartRegAddArgs,
  winAutostartRegDeleteArgs,
  winAutostartRegQueryArgs,
} from './platform';

/** Tells launch.sh to try the next GPU profile. */
const EXIT_NEXT_PROFILE = 75;
const REPORT_TIMEOUT_MS = 20_000;
const CURSOR_POLL_MS = 100;
const UNIT = 'molecular-universe-idle.service';
const BACKGROUND = '#030812';
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:";

const parsed = parseDesktopArgs({
  argv: process.argv.slice(1),
  execPath: process.execPath,
  portableExecPath: process.env.PORTABLE_EXECUTABLE_FILE,
  platform: process.platform,
});
const profile = process.env.MU_PROFILE ?? 'default';
// Tests serve a stub page instead of the web app; an installed app ignores this.
const dist = (!app.isPackaged && process.env.MU_DIST) || join(app.getAppPath(), 'dist');
const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'desktop');

function setAutostart(enable: boolean): void {
  try {
    if (process.platform === 'darwin') setMacAutostart(enable);
    else if (process.platform === 'win32') setWindowsAutostart(enable);
    else setLinuxAutostart(enable);
    console.log(`Molecular Universe ${enable ? 'starts' : 'no longer starts'} by itself when you are away.`);
    app.exit(0);
  } catch (error) {
    console.error(`Could not change autostart: ${error instanceof Error ? error.message : String(error)}`);
    app.exit(1);
  }
}

function setLinuxAutostart(enable: boolean): void {
  const dir = join(app.getPath('appData'), 'systemd/user');
  const unit = join(dir, UNIT);
  const systemctl = (...args: string[]) =>
    execFileSync('systemctl', ['--user', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
  if (enable) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(unit, unitFile(join(resources, 'idle/molecular-universe-idle.js')));
    systemctl('daemon-reload');
    systemctl('enable', '--now', UNIT);
  } else if (existsSync(unit)) {
    // Disabled first: systemd cannot disable a unit whose file is gone.
    systemctl('disable', '--now', UNIT);
    rmSync(unit);
    systemctl('daemon-reload');
  }
}

function setMacAutostart(enable: boolean): void {
  const plist = macLaunchAgentPath(app.getPath('home'));
  const domain = `gui/${process.getuid?.() ?? 501}`;
  const tryLaunchctl = (...args: string[]): boolean => {
    try {
      execFileSync('launchctl', args, { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  if (enable) {
    mkdirSync(dirname(plist), { recursive: true });
    writeFileSync(plist, macLaunchAgentPlist(process.execPath));
    tryLaunchctl('bootout', domain, plist);
    if (!tryLaunchctl('bootstrap', domain, plist)) {
      execFileSync('launchctl', ['load', '-w', plist], { stdio: ['ignore', 'ignore', 'inherit'] });
    }
  } else if (existsSync(plist)) {
    if (!tryLaunchctl('bootout', domain, plist)) {
      tryLaunchctl('unload', '-w', plist);
    }
    rmSync(plist, { force: true });
  } else {
    tryLaunchctl('bootout', `${domain}/${MAC_LAUNCH_AGENT_LABEL}`);
  }
}

function setWindowsAutostart(enable: boolean): void {
  if (enable) {
    execFileSync('reg.exe', winAutostartRegAddArgs(process.execPath), {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const daemonArgs = app.isPackaged ? ['--idle-daemon'] : [app.getAppPath(), '--idle-daemon'];
    const child = spawn(process.execPath, daemonArgs, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } else {
    try {
      execFileSync('reg.exe', winAutostartRegDeleteArgs(), { stdio: 'ignore' });
    } catch (error) {
      let stillPresent = false;
      try {
        execFileSync('reg.exe', winAutostartRegQueryArgs(), { stdio: 'ignore' });
        stillPresent = true;
      } catch {
        stillPresent = false;
      }
      if (stillPresent || (error as NodeJS.ErrnoException)?.code === 'ENOENT') throw error;
    }
  }
}

function unitFile(helper: string): string {
  // systemd expands % and $ even inside quotes.
  const quoted = helper.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%').replaceAll('$', '$$$$');
  return `[Unit]
Description=Starts the Molecular Universe screensaver when idle
PartOf=graphical-session.target
After=graphical-session.target

[Service]
ExecStart=/usr/bin/gjs -m "${quoted}"
Restart=on-failure
RestartSec=5

[Install]
WantedBy=graphical-session.target
`;
}

/** The app-grid icon starts the bare binary; launch.sh picks the GPU and starts it again. */
function relaunch(): void {
  const args = process.argv.slice(app.isPackaged ? 1 : 2);
  const child = spawn('/bin/sh', [join(resources, 'launch.sh'), ...args], {
    detached: true,
    stdio: 'ignore',
  });
  child.once('error', (error) => {
    console.error(error);
    app.exit(1);
  });
  child.once('spawn', () => app.exit(0));
}

async function serve(request: Request): Promise<Response> {
  const root = resolve(dist);
  const { host, pathname } = new URL(request.url);
  let file: string;
  try {
    file = resolve(root, `.${decodeURIComponent(pathname)}`);
  } catch {
    return new Response('Bad request', { status: 400 });
  }
  if (host !== 'bundle' || (file !== root && relative(root, file).startsWith('..'))) {
    return new Response('Forbidden', { status: 403 });
  }
  if (file === root) file = join(root, 'index.html');
  try {
    const found = await net.fetch(pathToFileURL(file).href);
    const headers = new Headers(found.headers);
    headers.set('Content-Security-Policy', CSP);
    return new Response(found.body, { status: found.status, headers });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

function lockDown(): void {
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_contents, permission, done) =>
    done(permission === 'fullscreen'),
  );
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'fullscreen');
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-frame-navigate', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}

function elevateScreensaverWindow(win: BrowserWindow): void {
  if (process.platform === 'darwin') {
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } else if (process.platform === 'win32') {
    win.setAlwaysOnTop(true, 'screen-saver');
  }
}

function enterScreensaverFullscreen(win: BrowserWindow): void {
  if (process.platform === 'darwin') {
    win.setSimpleFullScreen(true);
    elevateScreensaverWindow(win);
  } else {
    win.setFullScreen(true);
    elevateScreensaverWindow(win);
  }
}

function play(options: { mode: DesktopMode; openSettings: boolean; dismissOnInput: boolean }): void {
  const { mode, openSettings, dismissOnInput } = options;
  const saver = mode === 'screensaver';
  const { bounds } = saver
    ? screen.getPrimaryDisplay()
    : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  // In manual mode this is the size the window returns to when it leaves fullscreen.
  const width = saver ? bounds.width : Math.round(bounds.width * 0.7);
  const height = saver ? bounds.height : Math.round(bounds.height * 0.7);
  const win = new BrowserWindow({
    x: bounds.x + Math.round((bounds.width - width) / 2),
    y: bounds.y + Math.round((bounds.height - height) / 2),
    width,
    height,
    show: false,
    frame: !saver,
    skipTaskbar: saver,
    alwaysOnTop: saver,
    fullscreenable: true,
    backgroundColor: BACKGROUND,
    title: 'Molecular Universe',
    webPreferences: {
      preload: join(app.getAppPath(), 'dist-desktop/preload.cjs'),
      additionalArguments: [`--mu-mode=${mode}`],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  const contents = win.webContents;
  let state: 'probing' | 'playing' | 'failed' = 'probing';

  let blocker: number | undefined;
  const holdDisplay = () => {
    const fullscreen = win.isFullScreen() || win.isSimpleFullScreen();
    const wanted = state === 'playing' && fullscreen && !win.isMinimized();
    if (wanted && blocker === undefined) blocker = powerSaveBlocker.start('prevent-display-sleep');
    if (!wanted && blocker !== undefined) {
      powerSaveBlocker.stop(blocker);
      blocker = undefined;
    }
  };
  win.on('enter-full-screen', holdDisplay);
  win.on('leave-full-screen', holdDisplay);
  win.on('minimize', holdDisplay);
  win.on('restore', holdDisplay);

  let dismissArmed = false;
  let dismissing = false;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let mouseOrigin: ScreenPoint | undefined;

  const stopDismissTimers = () => {
    if (graceTimer !== undefined) {
      clearTimeout(graceTimer);
      graceTimer = undefined;
    }
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  };

  const dismiss = () => {
    if (!dismissArmed || dismissing) return;
    dismissing = true;
    stopDismissTimers();
    app.quit();
  };

  const wireScreensaverInput = (target: BrowserWindow) => {
    const wc = target.webContents;
    wc.on('before-input-event', (event, input) => {
      event.preventDefault();
      if (dismissOnInput && dismissArmed && input.type === 'keyDown') dismiss();
    });
    if (dismissOnInput) {
      wc.on('input-event', (_event, input) => {
        if (!dismissArmed) return;
        if (
          input.type === 'keyDown' ||
          input.type === 'rawKeyDown' ||
          input.type === 'mouseDown' ||
          input.type === 'mouseWheel' ||
          input.type === 'touchStart'
        ) {
          dismiss();
        } else if (input.type === 'mouseMove' && 'x' in input && 'y' in input) {
          const point = { x: Number(input.x), y: Number(input.y) };
          if (!mouseOrigin) mouseOrigin = point;
          else if (hasCursorMoved(mouseOrigin, point)) dismiss();
        }
      });
    }
  };

  let removeCoverListeners: (() => void) | undefined;

  // Runs only after a good report, so a profile that fails never flashes a window.
  const present = async () => {
    if (saver) elevateScreensaverWindow(win);
    win.show();
    // A window with a title bar loses the fullscreen request if it is sent before the window manager has framed it.
    // Focus shows that it has; the delay is for when focus is refused.
    if (!saver) await Promise.race([once(win, 'focus'), setTimeoutAsync(300)]);
    if (win.isDestroyed()) return;
    if (saver) {
      enterScreensaverFullscreen(win);
      win.moveTop();
      win.focus();
      removeCoverListeners = coverOtherDisplays(win, wireScreensaverInput);
      if (dismissOnInput) {
        graceTimer = setTimeout(() => {
          if (win.isDestroyed()) return;
          dismissArmed = true;
          mouseOrigin = undefined;
          const screenOrigin = screen.getCursorScreenPoint();
          pollTimer = setInterval(() => {
            if (win.isDestroyed()) {
              stopDismissTimers();
              return;
            }
            if (hasCursorMoved(screenOrigin, screen.getCursorScreenPoint())) dismiss();
          }, CURSOR_POLL_MS);
        }, DISMISS_GRACE_MS);
      }
    } else {
      win.setFullScreen(true);
    }
    holdDisplay();
  };

  const fail = async (reason: string) => {
    if (state !== 'probing') return;
    state = 'failed';
    clearTimeout(timeout);
    console.error(`Molecular Universe (${profile}): ${reason}`);
    if (profile !== 'default') return app.exit(EXIT_NEXT_PROFILE);
    if (!saver) {
      await dialog.showMessageBox({
        type: 'error',
        title: 'Molecular Universe',
        message: 'Molecular Universe needs WebGL 2',
        detail: `${reason}. Update the graphics driver and try again.`,
      });
    }
    app.exit(1);
  };
  const timeout = setTimeout(
    () => void fail('The page did not report its graphics renderer'),
    REPORT_TIMEOUT_MS,
  );

  const fromApp = (event: IpcMainEvent) =>
    event.senderFrame === contents.mainFrame && event.senderFrame.url.startsWith('app://bundle/');

  ipcMain.on('mu:renderer', (event, name: unknown) => {
    if (!fromApp(event) || state !== 'probing' || (typeof name !== 'string' && name !== null)) return;
    if (name === null) return void fail('WebGL 2 is not available');
    if (profile !== 'default' && !/nvidia/i.test(name)) return void fail(`Rendering landed on ${name}`);
    state = 'playing';
    clearTimeout(timeout);
    void present();
  });
  ipcMain.on('mu:toggle-fullscreen', (event) => {
    if (fromApp(event) && !saver) win.setFullScreen(!win.isFullScreen());
  });
  ipcMain.on('mu:exit', (event) => {
    if (fromApp(event) && !saver) app.quit();
  });

  contents.on('render-process-gone', (_event, { reason }) => {
    if (state === 'probing') void fail(`The page stopped (${reason})`);
    else if (state === 'playing' && reason !== 'clean-exit') app.exit(1);
  });
  if (saver) {
    wireScreensaverInput(win);
    contents.on('dom-ready', () => void contents.insertCSS('* { cursor: none !important }'));
  } else {
    app.on('second-instance', () => {
      if (win.isMinimized()) win.restore();
      win.focus();
    });
  }
  win.on('closed', () => {
    stopDismissTimers();
    removeCoverListeners?.();
    app.quit();
  });
  void win.loadURL(appEntryUrl(openSettings));
}

function coverOtherDisplays(main: BrowserWindow, wireInput: (win: BrowserWindow) => void): () => void {
  let covers: BrowserWindow[] = [];
  const cover = () => {
    for (const old of covers) old.destroy();
    if (main.isDestroyed()) {
      covers = [];
      return;
    }
    const shown = screen.getDisplayMatching(main.getBounds()).id;
    covers = screen
      .getAllDisplays()
      .filter((display) => display.id !== shown)
      .map((display) => {
        const win = new BrowserWindow({
          ...display.bounds,
          show: false,
          frame: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          focusable: false,
          fullscreenable: true,
          backgroundColor: '#000000',
          webPreferences: { sandbox: true },
        });
        wireInput(win);
        void win.loadURL('data:text/html,<style>html{height:100%25;background:%23000;cursor:none}</style>');
        elevateScreensaverWindow(win);
        win.showInactive();
        enterScreensaverFullscreen(win);
        return win;
      });
  };
  cover();
  screen.on('display-added', cover);
  screen.on('display-removed', cover);
  return () => {
    screen.off('display-added', cover);
    screen.off('display-removed', cover);
    for (const old of covers) old.destroy();
    covers = [];
  };
}

if (parsed.action === 'enable-autostart') {
  setAutostart(true);
} else if (parsed.action === 'disable-autostart') {
  setAutostart(false);
} else if (parsed.action === 'preview') {
  app.exit(0);
} else if (parsed.action === 'idle-daemon') {
  startIdleDaemon({ app, powerMonitor });
} else if (shouldRelaunchViaShell(process.platform, process.env)) {
  relaunch();
} else if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  if (parsed.mode === 'screensaver' && process.platform === 'darwin') app.dock?.hide();
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
  void app.whenReady().then(() => {
    if (parsed.mode === 'screensaver' && process.platform === 'darwin') app.dock?.hide();
    lockDown();
    protocol.handle('app', serve);
    play(parsed);
  });
}
