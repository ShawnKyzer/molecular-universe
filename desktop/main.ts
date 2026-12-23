import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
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
  powerSaveBlocker,
  protocol,
  screen,
  session,
} from 'electron';

/** Tells launch.sh to try the next GPU profile. */
const EXIT_NEXT_PROFILE = 75;
const REPORT_TIMEOUT_MS = 20_000;
const UNIT = 'molecular-universe-idle.service';
const BACKGROUND = '#030812';
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:";

const mode = process.argv.includes('--screensaver') ? 'screensaver' : 'manual';
const profile = process.env.MU_PROFILE ?? 'default';
// Tests serve a stub page instead of the web app; an installed app ignores this.
const dist = (!app.isPackaged && process.env.MU_DIST) || join(app.getAppPath(), 'dist');
const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'desktop');

function setAutostart(enable: boolean): void {
  const dir = join(app.getPath('appData'), 'systemd/user');
  const unit = join(dir, UNIT);
  const systemctl = (...args: string[]) =>
    execFileSync('systemctl', ['--user', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
  try {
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
    console.log(`Molecular Universe ${enable ? 'starts' : 'no longer starts'} by itself when you are away.`);
    app.exit(0);
  } catch (error) {
    console.error(`Could not change autostart: ${error instanceof Error ? error.message : String(error)}`);
    app.exit(1);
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

function play(): void {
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
    const wanted = state === 'playing' && win.isFullScreen() && !win.isMinimized();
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

  // Runs only after a good report, so a profile that fails never flashes a window.
  const present = async () => {
    win.show();
    // A window with a title bar loses the fullscreen request if it is sent before the window manager has framed it.
    // Focus shows that it has; the delay is for when focus is refused.
    if (!saver) await Promise.race([once(win, 'focus'), setTimeoutAsync(300)]);
    if (win.isDestroyed()) return;
    win.setFullScreen(true);
    if (saver) {
      win.moveTop();
      win.focus();
      coverOtherDisplays(win);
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
    contents.on('before-input-event', (event) => event.preventDefault());
    contents.on('dom-ready', () => void contents.insertCSS('* { cursor: none !important }'));
  } else {
    app.on('second-instance', () => {
      if (win.isMinimized()) win.restore();
      win.focus();
    });
  }
  win.on('closed', () => app.quit());
  void win.loadURL('app://bundle/');
}

function coverOtherDisplays(main: BrowserWindow): void {
  let covers: BrowserWindow[] = [];
  const cover = () => {
    for (const old of covers) old.destroy();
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
          backgroundColor: '#000000',
          webPreferences: { sandbox: true },
        });
        void win.loadURL('data:text/html,<style>html{height:100%25;background:%23000;cursor:none}</style>');
        win.showInactive();
        win.setFullScreen(true);
        return win;
      });
  };
  cover();
  screen.on('display-added', cover);
  screen.on('display-removed', cover);
}

if (process.argv.includes('--enable-autostart')) {
  setAutostart(true);
} else if (process.argv.includes('--disable-autostart')) {
  setAutostart(false);
} else if (!process.env.MU_LAUNCHED) {
  relaunch();
} else if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
  void app.whenReady().then(() => {
    lockDown();
    protocol.handle('app', serve);
    play();
  });
}
