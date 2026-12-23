import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import type { DesktopBridge } from '../../desktop/bridge';
import { gpuEnv } from '../support/gpu';

const electron = resolve('node_modules/electron/dist/electron');
let home: string;
let app: ElectronApplication | undefined;

test.beforeAll(() => {
  execFileSync('npx', ['vite', 'build', '--config', 'vite.desktop.config.ts'], { stdio: 'ignore' });
});
test.beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'mu-desktop-'));
});
test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  app = undefined;
  rmSync(home, { recursive: true, force: true });
});

/** Starts the app the way launch.sh does. */
async function start(profile: 'nvidia-gl' | 'default', ...args: string[]): Promise<Page> {
  const nvidia = profile === 'nvidia-gl';
  const flags = nvidia ? ['--use-angle=gl', '--ignore-gpu-blocklist'] : [];
  const env = nvidia ? gpuEnv() : (process.env as Record<string, string>);
  app = await _electron.launch({
    executablePath: electron,
    args: ['--no-sandbox', '--ozone-platform=x11', ...flags, '.', ...args],
    env: { ...env, XDG_CONFIG_HOME: home, MU_LAUNCHED: '1', MU_PROFILE: profile },
  });
  return app.firstWindow();
}

/** Stands in for the web app, so these tests hold whatever `dist/` contains. */
const probe = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const canvas = document.body.appendChild(document.createElement('canvas'));
    const gl = canvas.getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const name = gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : null;
    (window as { desktop?: DesktopBridge }).desktop?.reportRenderer(name);
    return name;
  });

const exitCode = (running: ElectronApplication): Promise<number | null> =>
  new Promise((done) => running.process().once('exit', done));

const windows = (): Promise<{ visible: boolean; fullscreen: boolean; onTop: boolean; bounds: object }[]> =>
  app!.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((win) => ({
      visible: win.isVisible(),
      fullscreen: win.isFullScreen(),
      onTop: win.isAlwaysOnTop(),
      bounds: win.getBounds(),
    })),
  );

test('serves the bundle and nothing outside it', async () => {
  const page = await start('nvidia-gl');
  expect(page.url()).toBe('app://bundle/');
  const answers = await page.evaluate(async () => {
    const get = async (url: string) => {
      const response = await fetch(url);
      return {
        status: response.status,
        type: response.headers.get('content-type'),
        csp: response.headers.get('content-security-policy'),
        text: await response.text(),
      };
    };
    const script = document.querySelector<HTMLScriptElement>('script[src]')?.src ?? '';
    return {
      index: await get('app://bundle/index.html'),
      script: await get(script),
      dots: await get('app://bundle/../package.json'),
      encoded: await get('app://bundle/..%2fpackage.json'),
      missing: await get('app://bundle/missing.js'),
    };
  });
  expect(answers.index.status).toBe(200);
  expect(answers.index.csp).toContain("default-src 'self'");
  expect(answers.script.type).toMatch(/javascript/);
  expect(answers.dots.status).toBe(404);
  expect(answers.encoded.status).toBe(403);
  expect(answers.dots.text + answers.encoded.text).not.toContain('molecular-universe');
  expect(answers.missing.status).toBe(404);
});

test('plays fullscreen on the NVIDIA GPU, with a context that lasts and hardware compositing', async () => {
  const page = await start('nvidia-gl');
  expect((await windows())[0]?.visible).toBe(false);
  await page.evaluate(() => {
    document.addEventListener('webglcontextlost', () => (document.title = 'lost'), true);
  });
  const name = await probe(page);
  console.log(`renderer: ${name}`);
  expect(name).toContain('NVIDIA');
  await expect.poll(windows).toMatchObject([{ visible: true, fullscreen: true, onTop: false }]);
  const desktop = await page.evaluate(() => {
    const bridge = (window as { desktop?: DesktopBridge }).desktop;
    return { keys: Object.keys(bridge ?? {}).toSorted(), mode: bridge?.mode };
  });
  expect(desktop).toEqual({ keys: ['exit', 'mode', 'reportRenderer', 'toggleFullscreen'], mode: 'manual' });
  // A profile that cannot present loses its context within the first few frames.
  await page.waitForTimeout(1500);
  expect(await page.title()).not.toBe('lost');
  const status = await app!.evaluate((electronApi) => electronApi.app.getGPUFeatureStatus().gpu_compositing);
  expect(status).toMatch(/^enabled/);
});

test('manual mode toggles fullscreen and exits on request', async () => {
  const page = await start('nvidia-gl');
  await probe(page);
  await expect.poll(windows).toMatchObject([{ fullscreen: true }]);
  await page.evaluate(() => (window as { desktop?: DesktopBridge }).desktop?.toggleFullscreen());
  await expect.poll(windows).toMatchObject([{ fullscreen: false }]);
  const code = exitCode(app!);
  await page.evaluate(() => (window as { desktop?: DesktopBridge }).desktop?.exit()).catch(() => undefined);
  expect(await code).toBe(0);
});

test('screensaver mode covers every display and cannot be left by the page', async () => {
  const page = await start('nvidia-gl', '--screensaver');
  await probe(page);
  const displays = await app!.evaluate(({ screen }) =>
    screen.getAllDisplays().map((display) => display.bounds),
  );
  await expect
    .poll(async () => (await windows()).filter((win) => win.visible && win.fullscreen && win.onTop).length)
    .toBe(displays.length);
  const sort = (list: object[]) => list.map((item) => JSON.stringify(item)).toSorted();
  await expect.poll(async () => sort((await windows()).map((win) => win.bounds))).toEqual(sort(displays));
  await page.evaluate(() => {
    const bridge = (window as { desktop?: DesktopBridge }).desktop;
    bridge?.toggleFullscreen();
    bridge?.exit();
  });
  await page.waitForTimeout(500);
  expect((await windows()).every((win) => win.fullscreen)).toBe(true);
  expect(await page.evaluate(() => getComputedStyle(document.body).cursor)).toBe('none');
});

for (const [profile, report, code] of [
  ['nvidia-gl', null, 75],
  ['nvidia-gl', 'AMD Radeon 890M', 75],
  ['default', null, 1],
] as const) {
  test(`exits ${code} when ${profile} reports ${report}`, async () => {
    const page = await start(profile, '--screensaver');
    const exited = exitCode(app!);
    await page
      .evaluate((name) => (window as { desktop?: DesktopBridge }).desktop?.reportRenderer(name), report)
      .catch(() => undefined);
    expect(await exited).toBe(code);
  });
}

test('exits 75 when the page never reports', async () => {
  await start('nvidia-gl', '--screensaver');
  expect(await exitCode(app!)).toBe(75);
});

test('a crashed page ends the screensaver with an error', async () => {
  const page = await start('nvidia-gl', '--screensaver');
  await probe(page);
  const exited = exitCode(app!);
  await app!
    .evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.webContents.getURL().startsWith('app:')) win.webContents.forcefullyCrashRenderer();
      }
    })
    .catch(() => undefined);
  expect(await exited).toBe(1);
});

test('autostart writes and removes the systemd unit', () => {
  const log = join(home, 'systemctl.log');
  writeFileSync(join(home, 'systemctl'), `#!/bin/sh\necho "$*" >> '${log}'\n`, { mode: 0o755 });
  const run = (flag: string) =>
    spawnSync(electron, ['--no-sandbox', '.', flag], {
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: join(home, 'config'),
        PATH: `${home}:${process.env.PATH}`,
      },
      encoding: 'utf8',
    });
  const unit = join(home, 'config/systemd/user/molecular-universe-idle.service');

  const enabled = run('--enable-autostart');
  expect(enabled.status).toBe(0);
  expect(enabled.stdout.trim().split('\n')).toHaveLength(1);
  const text = readFileSync(unit, 'utf8');
  expect(text).toContain(
    `ExecStart=/usr/bin/gjs -m "${resolve('desktop/idle/molecular-universe-idle.js')}"\n`,
  );
  expect(text).toContain('PartOf=graphical-session.target\nAfter=graphical-session.target\n');
  expect(text).toContain('Restart=on-failure\nRestartSec=5\n');
  expect(text).toContain('WantedBy=graphical-session.target\n');

  expect(run('--disable-autostart').status).toBe(0);
  expect(existsSync(unit)).toBe(false);
  expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
    '--user daemon-reload',
    '--user enable --now molecular-universe-idle.service',
    '--user disable --now molecular-universe-idle.service',
    '--user daemon-reload',
  ]);
});
