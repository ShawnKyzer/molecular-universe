export interface IdleConfig {
  startAfterSeconds: number;
  runOnBattery: boolean;
}

export interface StartState {
  onBattery: boolean;
  runOnBattery: boolean;
  locked: boolean;
  running: boolean;
}

export interface LockState {
  /** Seconds since the last user input before the absence. */
  away: number;
  lockEnabled: boolean;
  /** Seconds; 0 means GNOME never blanks. */
  idleDelay: number;
  /** Seconds. */
  lockDelay: number;
}

export const DEFAULT_CONFIG: Readonly<IdleConfig>;
export function parseConfig(text: string): IdleConfig;
export function effectiveStart(config: IdleConfig, idleDelay: number): number;
export function shouldStart(state: StartState): boolean;
export function shouldLock(state: LockState): boolean;
