import { join, posix } from 'node:path';

export const DISMISS_GRACE_MS = 750;
export const DISMISS_MOVE_THRESHOLD_PX = 16;
export const MAC_LAUNCH_AGENT_LABEL = 'com.shawnkyzer.molecularuniverse.idle';
export const WIN_RUN_REGISTRY_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
export const WIN_RUN_REGISTRY_VALUE = 'MolecularUniverseIdle';

export type DesktopMode = 'manual' | 'screensaver';

export type ParsedDesktopArgs =
  | { readonly action: 'enable-autostart' }
  | { readonly action: 'disable-autostart' }
  | { readonly action: 'idle-daemon' }
  | { readonly action: 'preview' }
  | {
      readonly action: 'run';
      readonly mode: DesktopMode;
      readonly openSettings: boolean;
      readonly dismissOnInput: boolean;
    };

export interface ParseDesktopArgsOptions {
  /** CLI arguments after argv[0] (the executable path). */
  readonly argv: readonly string[];
  readonly execPath: string;
  readonly platform: NodeJS.Platform;
  /** Outer executable path when started by an NSIS portable wrapper. */
  readonly portableExecPath?: string;
}

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

const WIN_SCREENSAVER_FLAG = /^[/-]s$/i;
const WIN_CONFIGURE_FLAG = /^[/-]c(?::.*)?$/i;
const WIN_PREVIEW_FLAG = /^[/-]p(?::.*)?$/i;

/** True when the launched binary (or outer portable wrapper) is a Windows `.scr` screensaver. */
export function isScrExecutable(execPath: string, portableExecPath?: string): boolean {
  return (
    execPath.trim().toLowerCase().endsWith('.scr') ||
    (portableExecPath?.trim().toLowerCase().endsWith('.scr') ?? false)
  );
}

/**
 * On Linux GNOME, `molecular-universe-idle.js` holds the window over the desktop for up to 1.5 s while
 * `org.gnome.ScreenSaver.Lock` engages, so Linux only self-dismisses when `--dismiss-on-input` is passed.
 * On macOS and Windows, screensaver mode always self-dismisses on user input.
 */
export function shouldDismissOnInput(platform: NodeJS.Platform, explicitFlag: boolean): boolean {
  return platform === 'darwin' || platform === 'win32' || explicitFlag;
}

/** Only Linux uses `/bin/sh launch.sh` to probe PRIME NVIDIA offload profiles. */
export function shouldRelaunchViaShell(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return platform === 'linux' && !env.MU_LAUNCHED;
}

/** Parses cross-platform Electron and Windows `.scr` flags into a startup action. */
export function parseDesktopArgs({
  argv,
  execPath,
  platform,
  portableExecPath,
}: ParseDesktopArgsOptions): ParsedDesktopArgs {
  if (argv.includes('--enable-autostart')) return { action: 'enable-autostart' };
  if (argv.includes('--disable-autostart')) return { action: 'disable-autostart' };
  if (argv.includes('--idle-daemon')) return { action: 'idle-daemon' };

  let explicitDismiss = false;
  let chosen: 'screensaver' | 'settings' | null = null;

  for (const arg of argv) {
    if (WIN_PREVIEW_FLAG.test(arg)) return { action: 'preview' };
    if (arg === '--dismiss-on-input') {
      explicitDismiss = true;
    } else if (arg === '--screensaver' || WIN_SCREENSAVER_FLAG.test(arg)) {
      chosen = 'screensaver';
    } else if (arg === '--settings' || WIN_CONFIGURE_FLAG.test(arg)) {
      chosen = 'settings';
    }
  }

  // Standard Windows .scr convention: invoking a .scr with no mode flag opens configuration (/c).
  if (chosen === null && isScrExecutable(execPath, portableExecPath)) {
    chosen = 'settings';
  }

  const mode: DesktopMode = chosen === 'screensaver' ? 'screensaver' : 'manual';
  const openSettings = chosen === 'settings';
  const dismissOnInput = mode === 'screensaver' && shouldDismissOnInput(platform, explicitDismiss);

  return { action: 'run', mode, openSettings, dismissOnInput };
}

export function appEntryUrl(openSettings: boolean): string {
  return openSettings ? 'app://bundle/?settings=1' : 'app://bundle/';
}

export function hasCursorMoved(
  origin: ScreenPoint,
  current: ScreenPoint,
  thresholdPx = DISMISS_MOVE_THRESHOLD_PX,
): boolean {
  const dx = current.x - origin.x;
  const dy = current.y - origin.y;
  return dx * dx + dy * dy >= thresholdPx * thresholdPx;
}

export function escapePlistXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function macLaunchAgentPath(homeDir: string): string {
  return posix.join(homeDir, 'Library', 'LaunchAgents', `${MAC_LAUNCH_AGENT_LABEL}.plist`);
}

export function macLaunchAgentPlist(execPath: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MAC_LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapePlistXml(execPath)}</string>
    <string>--idle-daemon</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
</dict>
</plist>
`;
}

export function winAutostartCommand(execPath: string): string {
  return `"${execPath}" --idle-daemon`;
}

export function winAutostartRegAddArgs(execPath: string): string[] {
  return [
    'add',
    WIN_RUN_REGISTRY_KEY,
    '/v',
    WIN_RUN_REGISTRY_VALUE,
    '/t',
    'REG_SZ',
    '/d',
    winAutostartCommand(execPath),
    '/f',
  ];
}

export function winAutostartRegDeleteArgs(): string[] {
  return ['delete', WIN_RUN_REGISTRY_KEY, '/v', WIN_RUN_REGISTRY_VALUE, '/f'];
}

export function winAutostartRegQueryArgs(): string[] {
  return ['query', WIN_RUN_REGISTRY_KEY, '/v', WIN_RUN_REGISTRY_VALUE];
}

/** Candidate `idle.json` locations in priority order (`~/.config/molecular-universe/idle.json`, then Electron `userData`). */
export function idleConfigPaths(homeDir: string, userDataDir: string, xdgConfigHome?: string): string[] {
  const candidates: string[] = [];
  if (xdgConfigHome) candidates.push(join(xdgConfigHome, 'molecular-universe', 'idle.json'));
  candidates.push(join(homeDir, '.config', 'molecular-universe', 'idle.json'));
  candidates.push(join(userDataDir, 'idle.json'));
  return [...new Set(candidates)];
}
