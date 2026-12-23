import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const launcher = resolve('desktop/launch.sh');

/** Logs one line per start, then acts out the outcome its profile was given. */
const STUB = `#!/bin/sh
echo "$MU_PROFILE|$MU_LAUNCHED|\${__GLX_VENDOR_LIBRARY_NAME-}|$*" >> "$STUB_DIR/log"
case " $STUB_RETRY " in *" $MU_PROFILE "*) exit 75 ;; esac
[ -n "$STUB_HANG" ] || exit "\${STUB_EXIT:-0}"
if [ "$STUB_HANG" = deaf ]; then trap '' TERM; else trap 'echo TERM >> "$STUB_DIR/log"; exit 0' TERM; fi
echo $$ > "$STUB_DIR/pid"
while :; do sleep 0.05; done
`;

let dir: string;
let running: ChildProcess | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mu launch '));
  writeFileSync(join(dir, 'app'), STUB, { mode: 0o755 });
});

afterEach(() => {
  running?.kill('SIGKILL');
  running = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function machine({ nvidia = true, ac = true as boolean | null } = {}): void {
  const supply = join(dir, 'sys/class/power_supply');
  mkdirSync(join(supply, 'BAT0'), { recursive: true });
  writeFileSync(join(supply, 'BAT0/type'), 'Battery\n');
  if (ac !== null) {
    mkdirSync(join(supply, 'AC0'));
    writeFileSync(join(supply, 'AC0/type'), 'Mains\n');
    writeFileSync(join(supply, 'AC0/online'), ac ? '1\n' : '0\n');
  }
  if (nvidia) {
    mkdirSync(join(dir, 'proc/driver/nvidia'), { recursive: true });
    writeFileSync(join(dir, 'proc/driver/nvidia/version'), 'NVRM\n');
  }
}

function launch(args: string[], env: Record<string, string> = {}): Promise<number | null> {
  const child = spawn('/bin/sh', [launcher, ...args], {
    env: { PATH: process.env.PATH, MU_BINARY: join(dir, 'app'), MU_SYSROOT: dir, STUB_DIR: dir, ...env },
    stdio: 'ignore',
  });
  running = child;
  return new Promise((done) => child.once('exit', done));
}

const starts = (): string[] => readFileSync(join(dir, 'log'), 'utf8').trim().split('\n');
const profiles = (): string[] => starts().map((line) => line.split('|')[0] ?? '');

async function untilHanging(): Promise<number> {
  const file = join(dir, 'pid');
  while (!existsSync(file) || readFileSync(file, 'utf8') === '') await new Promise((r) => setTimeout(r, 10));
  return Number(readFileSync(file, 'utf8'));
}

function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

describe('launch.sh', () => {
  it('stops at the first profile that runs, with its environment and flags', async () => {
    machine();
    expect(await launch(['--screensaver', 'two words'])).toBe(0);
    expect(starts()).toEqual([
      'nvidia-gl|1|nvidia|--ozone-platform=x11 --use-angle=gl --ignore-gpu-blocklist --screensaver two words',
    ]);
  });

  it('moves to the next profile on exit 75 and leaves no NVIDIA settings behind', async () => {
    machine();
    expect(await launch([], { STUB_RETRY: 'nvidia-gl nvidia-egl nvidia-vulkan' })).toBe(0);
    expect(starts()).toEqual([
      'nvidia-gl|1|nvidia|--ozone-platform=x11 --use-angle=gl --ignore-gpu-blocklist',
      'nvidia-egl|1|nvidia|--ozone-platform=x11 --use-angle=gl-egl --ignore-gpu-blocklist',
      'nvidia-vulkan|1|nvidia|--ozone-platform=x11 --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist',
      'default|1||--ozone-platform=x11',
    ]);
  });

  it('does not retry after any other failure, and passes the code on', async () => {
    machine();
    expect(await launch([], { STUB_EXIT: '1' })).toBe(1);
    expect(profiles()).toEqual(['nvidia-gl']);
  });

  it.each([
    ['on battery', { ac: false }, ['default']],
    ['without the NVIDIA driver', { nvidia: false }, ['default']],
    ['on a desktop with no mains entry', { ac: null }, ['nvidia-gl']],
  ])('%s it tries %j', async (_name, hardware, expected) => {
    machine(hardware);
    expect(await launch([])).toBe(0);
    expect(profiles()).toEqual(expected);
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('%s ends the app and starts no other profile', async (signal) => {
    machine();
    const exit = launch([], { STUB_HANG: 'yes' });
    const pid = await untilHanging();
    running?.kill(signal);
    expect(await exit).toBe(0);
    expect(starts()).toHaveLength(2);
    expect(starts()[1]).toBe('TERM');
    expect(alive(pid)).toBe(false);
  });

  // The idle helper kills the launcher 3 s after TERM; the app must be gone before that or it is orphaned.
  it('kills an app that ignores TERM within 3 s', async () => {
    machine();
    const exit = launch([], { STUB_HANG: 'deaf' });
    const pid = await untilHanging();
    const start = Date.now();
    running?.kill('SIGTERM');
    await exit;
    expect(Date.now() - start).toBeLessThan(3000);
    expect(alive(pid)).toBe(false);
  });
});
