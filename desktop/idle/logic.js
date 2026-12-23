/** Decisions of the idle helper, free of GNOME APIs so they can be unit tested. All times are in seconds. */

export const DEFAULT_CONFIG = Object.freeze({
  startAfterSeconds: 120,
  stopAfterMinutes: 15,
  runOnBattery: false,
});

/** Reads idle.json, falling back to the default for each missing or invalid field. */
export function parseConfig(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const start = raw?.startAfterSeconds;
  const stop = raw?.stopAfterMinutes;
  const battery = raw?.runOnBattery;
  return {
    startAfterSeconds: Number.isFinite(start) && start >= 1 ? start : DEFAULT_CONFIG.startAfterSeconds,
    // 0 means no limit. A day at most, which also keeps the timer within its 32 bits.
    stopAfterMinutes:
      Number.isFinite(stop) && stop >= 0 && stop <= 1440 ? stop : DEFAULT_CONFIG.stopAfterMinutes,
    runOnBattery: typeof battery === 'boolean' ? battery : DEFAULT_CONFIG.runOnBattery,
  };
}

/** Starts at least 10 s before GNOME blanks the screen; an idle-delay of 0 means GNOME never does. */
export function effectiveStart(config, idleDelay) {
  if (idleDelay <= 0) return config.startAfterSeconds;
  return Math.max(1, Math.min(config.startAfterSeconds, idleDelay - 10));
}

export function shouldStart({ onBattery, runOnBattery, locked, running }) {
  return !running && !locked && (runOnBattery || !onBattery);
}

/** True when GNOME would have locked by now, had the screensaver not held the session awake. */
export function shouldLock({ away, lockEnabled, idleDelay, lockDelay }) {
  return lockEnabled && idleDelay > 0 && away >= idleDelay + lockDelay;
}
