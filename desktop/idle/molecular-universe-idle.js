// Starts Molecular Universe when the GNOME session is idle and ends it when the user returns.
// Inhibitors (video, calls) need no code here: Mutter's idle watches do not fire while one is held.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';

import { effectiveStart, parseConfig, shouldLock, shouldStart } from './logic.js';

const MONITOR = 'org.gnome.Mutter.IdleMonitor';
const MONITOR_PATH = '/org/gnome/Mutter/IdleMonitor/Core';
const SAVER = 'org.gnome.ScreenSaver';
const SAVER_PATH = '/org/gnome/ScreenSaver';
const UPOWER = 'org.freedesktop.UPower';
const UPOWER_PATH = '/org/freedesktop/UPower';
const PROPERTIES = 'org.freedesktop.DBus.Properties';

const CALL_TIMEOUT_MS = 2000;
const LOCK_WAIT_MS = 1500;
const KILL_AFTER_MS = 3000;
const SIGHUP = 1;
const SIGINT = 2;
const SIGTERM = 15;

const loop = new GLib.MainLoop(null, false);
const bus = Gio.DBus.session;
const sessionSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.session' });
const lockSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.screensaver' });
const configFile = Gio.File.new_for_path(
  GLib.build_filenamev([GLib.get_user_config_dir(), 'molecular-universe', 'idle.json']),
);

let config = readConfig();
let monitorPresent = false;
let idleWatch = 0;
let armedMs = 0;
let activeWatch = 0;
/** The running app: `{ process, pid, killTimer }`. */
let app = null;
/**
 * The idle period in which the app was started: `{ since, endedAt, locked }`, times in ms. It outlives the app
 * until the user returns, because Mutter fires the idle watch again when the app's own inhibitor goes away.
 */
let period = null;
let lockTimer = 0;
let stopTimer = 0;
let quitting = false;

const now = () => GLib.get_monotonic_time() / 1000;

function after(ms, action) {
  return GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    action();
    return GLib.SOURCE_REMOVE;
  });
}

function readConfig() {
  try {
    const [, bytes] = configFile.load_contents(null);
    return parseConfig(new TextDecoder().decode(bytes));
  } catch (error) {
    if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) printerr(`idle.json: ${error.message}`);
    return parseConfig('');
  }
}

/**
 * Synchronous on purpose: signals wait in the main loop meanwhile, so no input can slip between the checks and
 * the start.
 */
function call(connection, name, path, iface, method, args = null) {
  return connection
    .call_sync(name, path, iface, method, args, null, Gio.DBusCallFlags.NONE, CALL_TIMEOUT_MS, null)
    .recursiveUnpack();
}

const callMonitor = (method, args) => call(bus, MONITOR, MONITOR_PATH, MONITOR, method, args)[0];

function getSystemBus() {
  try {
    return Gio.DBus.system;
  } catch (error) {
    printerr(`no system bus: ${error.message}`);
    return null;
  }
}

function isOnBattery() {
  if (!systemBus) return false;
  try {
    const args = new GLib.Variant('(ss)', [UPOWER, 'OnBattery']);
    return call(systemBus, UPOWER, UPOWER_PATH, PROPERTIES, 'Get', args)[0];
  } catch (error) {
    // Desktops may have no UPower; launch.sh still checks AC before it picks the NVIDIA GPU.
    printerr(`UPower unavailable, assuming AC power: ${error.message}`);
    return false;
  }
}

function isLocked() {
  try {
    return call(bus, SAVER, SAVER_PATH, SAVER, 'GetActive')[0];
  } catch (error) {
    // Without the lock service the session could not be locked on return, so do not start at all.
    printerr(`ScreenSaver unavailable, not starting: ${error.message}`);
    return true;
  }
}

function arm() {
  if (!monitorPresent) return;
  const ms = Math.round(effectiveStart(config, sessionSettings.get_uint('idle-delay')) * 1000);
  if (idleWatch && ms === armedMs) return;
  try {
    const previous = idleWatch;
    idleWatch = callMonitor('AddIdleWatch', new GLib.Variant('(t)', [ms]));
    armedMs = ms;
    if (previous) callMonitor('RemoveWatch', new GLib.Variant('(u)', [previous]));
    print(`starting after ${ms / 1000} s idle`);
  } catch (error) {
    printerr(`cannot watch for idle: ${error.message}`);
  }
}

function onIdle() {
  if (quitting || period) return;
  const state = {
    running: app !== null,
    runOnBattery: config.runOnBattery,
    onBattery: isOnBattery(),
    locked: isLocked(),
  };
  if (!shouldStart(state)) return;
  try {
    // Watch first, then read the idle time: input before the watch shows there, later input fires the watch.
    if (!activeWatch) activeWatch = callMonitor('AddUserActiveWatch');
    const idleMs = callMonitor('GetIdletime');
    if (idleMs < armedMs) return;
    startApp();
    period = { since: now() - idleMs, endedAt: null, locked: false };
  } catch (error) {
    printerr(`cannot start: ${error.message}`);
  }
}

function onActive() {
  activeWatch = 0;
  if (!period) return;
  const { since, endedAt, locked } = period;
  period = null;
  // If the app ended early, GNOME took over from there; only the time it held the session awake counts.
  const lock = shouldLock({
    away: ((endedAt ?? now()) - since) / 1000,
    lockEnabled: lockSettings.get_boolean('lock-enabled'),
    idleDelay: sessionSettings.get_uint('idle-delay'),
    lockDelay: lockSettings.get_uint('lock-delay'),
  });
  if (lock && !locked) lockThenEnd();
  else endApp('the user returned');
}

/** Keeps the app on screen until the lock screen covers the desktop. */
function lockThenEnd() {
  lockTimer = after(LOCK_WAIT_MS, () => {
    lockTimer = 0;
    endApp('the lock was not confirmed in time');
  });
  bus.call(SAVER, SAVER_PATH, SAVER, 'Lock', null, null, 0, LOCK_WAIT_MS, null, (_, result) => {
    try {
      bus.call_finish(result);
    } catch (error) {
      printerr(`cannot lock: ${error.message}`);
      if (lockTimer) endApp('locking failed');
    }
  });
}

function onScreenSaverActive() {
  if (period) period.locked = true;
  endApp('the session locked');
}

function onPowerChanged(changed) {
  // While a lock is pending the app must keep covering the desktop.
  if (changed.OnBattery === true && !config.runOnBattery && !lockTimer) endApp('running on battery');
}

function startApp() {
  const override = GLib.getenv('MU_IDLE_COMMAND');
  const here = Gio.File.new_for_uri(import.meta.url).get_parent();
  const command = override
    ? GLib.shell_parse_argv(override)[1]
    : ['sh', here.get_parent().get_child('launch.sh').get_path()];
  // setsid puts the launcher and Electron in one process group, so that KILL can reach both.
  const process = Gio.Subprocess.new(['setsid', ...command, '--screensaver'], Gio.SubprocessFlags.NONE);
  app = { process, pid: process.get_identifier(), killTimer: 0 };
  print('started');
  if (config.stopAfterMinutes > 0) {
    // Without the app's inhibitor GNOME blanks and locks as usual, so the GPU and the screen can rest.
    stopTimer = after(config.stopAfterMinutes * 60_000, () => {
      stopTimer = 0;
      // While a lock is pending the app must keep covering the desktop.
      if (!lockTimer) endApp('the time limit was reached');
    });
  }
  process.wait_async(null, onAppExit);
}

function endApp(reason) {
  if (lockTimer) GLib.source_remove(lockTimer);
  lockTimer = 0;
  if (!app || app.killTimer) return;
  print(`ending: ${reason}`);
  app.process.send_signal(SIGTERM);
  app.killTimer = after(KILL_AFTER_MS, () => killGroup(app.pid));
}

function killGroup(pid) {
  const quiet = Gio.SubprocessFlags.STDERR_SILENCE;
  return Gio.Subprocess.new(['kill', '-KILL', '--', `-${pid}`], quiet);
}

function onAppExit(process, result) {
  process.wait_finish(result);
  const status = process.get_if_exited()
    ? `code ${process.get_exit_status()}`
    : `signal ${process.get_term_sig()}`;
  print(`ended with ${status}`);
  // Nothing may outlive the launcher, for example after it crashed.
  const sweep = killGroup(app.pid);
  // A fired timer is already gone, and removing it again would only log a warning.
  if (app.killTimer && GLib.MainContext.default().find_source_by_id(app.killTimer)) {
    GLib.source_remove(app.killTimer);
  }
  if (stopTimer) GLib.source_remove(stopTimer);
  stopTimer = 0;
  app = null;
  if (period) period.endedAt = now();
  if (quitting) {
    sweep.wait(null);
    loop.quit();
  }
}

function quit() {
  quitting = true;
  if (app) endApp('the helper is stopping');
  else loop.quit();
  return GLib.SOURCE_CONTINUE;
}

function subscribe(connection, name, iface, signal, path, handler) {
  connection.signal_subscribe(name, iface, signal, path, null, Gio.DBusSignalFlags.NONE, (...args) =>
    handler(...args[5].recursiveUnpack()),
  );
}

const systemBus = getSystemBus();

subscribe(bus, MONITOR, MONITOR, 'WatchFired', MONITOR_PATH, (id) => {
  if (id === idleWatch) onIdle();
  else if (id === activeWatch) onActive();
});
subscribe(bus, SAVER, SAVER, 'ActiveChanged', SAVER_PATH, (active) => {
  if (active) onScreenSaverActive();
});
if (systemBus) {
  subscribe(systemBus, UPOWER, PROPERTIES, 'PropertiesChanged', UPOWER_PATH, (iface, changed) => {
    if (iface === UPOWER) onPowerChanged(changed);
  });
}

Gio.bus_watch_name_on_connection(
  bus,
  MONITOR,
  Gio.BusNameWatcherFlags.NONE,
  () => {
    monitorPresent = true;
    arm();
  },
  () => {
    // Mutter is gone and its watches with it: the user's return could no longer be seen.
    monitorPresent = false;
    idleWatch = 0;
    activeWatch = 0;
    period = null;
    endApp('Mutter went away');
  },
);

sessionSettings.connect('changed::idle-delay', arm);
const configMonitor = configFile.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
configMonitor.connect('changed', () => {
  config = readConfig();
  arm();
});

// GNOME 46 only has the longer name; later releases rename it.
const addSignal = GLibUnix.signal_add ?? GLibUnix.signal_add_full;
for (const signal of [SIGHUP, SIGINT, SIGTERM]) addSignal(GLib.PRIORITY_DEFAULT, signal, quit);

await loop.runAsync();
