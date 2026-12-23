import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  effectiveStart,
  parseConfig,
  shouldLock,
  shouldStart,
} from '../../desktop/idle/logic.js';

describe('effectiveStart', () => {
  it.each([
    [120, 300, 120],
    [120, 60, 50],
    [120, 0, 120],
    [600, 300, 290],
    [120, 5, 1],
  ])('startAfter %i with idle-delay %i starts at %i', (startAfterSeconds, idleDelay, expected) => {
    expect(effectiveStart({ startAfterSeconds, runOnBattery: false }, idleDelay)).toBe(expected);
  });
});

describe('shouldStart', () => {
  const ready = { onBattery: false, runOnBattery: false, locked: false, running: false };

  it('starts on AC power with the session unlocked and nothing running', () => {
    expect(shouldStart(ready)).toBe(true);
  });

  it.each([{ onBattery: true }, { locked: true }, { running: true }])('stays off with %o', (change) => {
    expect(shouldStart({ ...ready, ...change })).toBe(false);
  });

  it('starts on battery only when configured to', () => {
    expect(shouldStart({ ...ready, onBattery: true, runOnBattery: true })).toBe(true);
  });
});

describe('shouldLock', () => {
  const today = { lockEnabled: true, idleDelay: 300, lockDelay: 0 };

  it('locks exactly when GNOME would have', () => {
    expect(shouldLock({ ...today, away: 299 })).toBe(false);
    expect(shouldLock({ ...today, away: 300 })).toBe(true);
  });

  it('adds the lock delay', () => {
    expect(shouldLock({ ...today, lockDelay: 30, away: 329 })).toBe(false);
    expect(shouldLock({ ...today, lockDelay: 30, away: 330 })).toBe(true);
  });

  it('never locks when locking or the idle delay is disabled', () => {
    expect(shouldLock({ ...today, lockEnabled: false, away: 9999 })).toBe(false);
    expect(shouldLock({ ...today, idleDelay: 0, away: 9999 })).toBe(false);
  });
});

describe('parseConfig', () => {
  it('reads valid settings', () => {
    expect(parseConfig('{ "startAfterSeconds": 15, "stopAfterMinutes": 0, "runOnBattery": true }')).toEqual({
      startAfterSeconds: 15,
      stopAfterMinutes: 0,
      runOnBattery: true,
    });
  });

  it.each(['', '{', 'null', '[]', '7'])('uses the defaults for %j', (text) => {
    expect(parseConfig(text)).toEqual(DEFAULT_CONFIG);
  });

  it('falls back per field', () => {
    expect(parseConfig('{ "startAfterSeconds": 0, "runOnBattery": true }')).toEqual({
      startAfterSeconds: 120,
      stopAfterMinutes: 15,
      runOnBattery: true,
    });
    expect(parseConfig('{ "startAfterSeconds": 30, "runOnBattery": "no" }')).toEqual({
      startAfterSeconds: 30,
      stopAfterMinutes: 15,
      runOnBattery: false,
    });
    expect(parseConfig('{ "startAfterSeconds": 1e999 }')).toEqual(DEFAULT_CONFIG);
    expect(parseConfig('{ "stopAfterMinutes": -1 }')).toEqual(DEFAULT_CONFIG);
    expect(parseConfig('{ "stopAfterMinutes": 99999 }')).toEqual(DEFAULT_CONFIG);
  });
});
