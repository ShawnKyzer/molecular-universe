import { SCENE_IDS, type PaletteName, type SceneId, type TierName } from './types';

export const SETTINGS_KEY = 'molecular-universe.settings.v1';
export const LOGO_TYPES = ['image/png', 'image/svg+xml', 'image/webp'] as const;
export const LOGO_MAX_BYTES = 512 * 1024;

export const QUALITY_CHOICES = ['auto', 'low', 'medium', 'high', 'ultra'] as const satisfies (
  | 'auto'
  | TierName
)[];
export const PALETTE_CHOICES = ['signature', 'arctic', 'ember'] as const satisfies PaletteName[];
export const REDUCED_MOTION_CHOICES = ['system', 'on', 'off'] as const;

export interface Settings {
  /** Enabled scenes, never empty. */
  scenes: readonly SceneId[];
  /** Length of every scene, or null for each scene's natural length. */
  sceneSeconds: number | null;
  animationSpeed: number;
  cameraSpeed: number;
  particleDensity: number;
  quality: (typeof QUALITY_CHOICES)[number];
  bloom: number;
  depthOfField: number;
  palette: PaletteName;
  showInfo: boolean;
  autoRotate: boolean;
  sound: boolean;
  volume: number;
  /** Data URL. Only ever shown through an `<img>`, where an SVG cannot run scripts. */
  logo: string | null;
  reducedMotion: (typeof REDUCED_MOTION_CHOICES)[number];
}

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  scenes: SCENE_IDS,
  sceneSeconds: null,
  animationSpeed: 1,
  cameraSpeed: 1,
  particleDensity: 1,
  quality: 'auto',
  bloom: 1,
  depthOfField: 1,
  palette: 'signature',
  showInfo: true,
  autoRotate: true,
  sound: false,
  volume: 0.4,
  logo: null,
  reducedMotion: 'system',
};

type Check<T> = (value: unknown) => value is T;

const between =
  (min: number, max: number): Check<number> =>
  (value): value is number =>
    typeof value === 'number' && value >= min && value <= max;

const oneOf =
  <T extends string>(choices: readonly T[]): Check<T> =>
  (value): value is T =>
    (choices as readonly unknown[]).includes(value);

const isBoolean: Check<boolean> = (value) => typeof value === 'boolean';
const isSeconds = between(30, 60);
const isLogo = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const type = LOGO_TYPES.find((name) => value.startsWith(`data:${name};base64,`));
  if (type === undefined) return false;
  return (value.length - `data:${type};base64,`.length) * 0.75 <= LOGO_MAX_BYTES + 2;
};

const CHECKS: { [K in Exclude<keyof Settings, 'scenes'>]: Check<Settings[K]> } = {
  sceneSeconds: (value) => value === null || isSeconds(value),
  animationSpeed: between(0.25, 2),
  cameraSpeed: between(0.25, 2),
  particleDensity: between(0.25, 2),
  quality: oneOf(QUALITY_CHOICES),
  bloom: between(0, 2),
  depthOfField: between(0, 2),
  palette: oneOf(PALETTE_CHOICES),
  showInfo: isBoolean,
  autoRotate: isBoolean,
  sound: isBoolean,
  volume: between(0, 1),
  logo: (value) => value === null || isLogo(value),
  reducedMotion: oneOf(REDUCED_MOTION_CHOICES),
};

/** Reads saved settings. Every field that is missing or invalid gets its own default. */
export function loadSettings(storage: Storage): Settings {
  const settings: Settings = { ...DEFAULT_SETTINGS };
  let saved: unknown;
  try {
    saved = JSON.parse(storage.getItem(SETTINGS_KEY) ?? 'null');
  } catch {
    return settings;
  }
  if (typeof saved !== 'object' || saved === null) return settings;
  const raw = saved as Record<string, unknown>;

  const copy = <K extends keyof typeof CHECKS>(key: K): void => {
    const value = raw[key];
    if ((CHECKS[key] as Check<Settings[K]>)(value)) settings[key] = value;
  };
  for (const key of Object.keys(CHECKS) as (keyof typeof CHECKS)[]) copy(key);

  const { scenes } = raw;
  if (Array.isArray(scenes)) {
    const known = SCENE_IDS.filter((id) => scenes.includes(id));
    if (known.length > 0) settings.scenes = known;
  }
  return settings;
}

export type SettingsListener = (settings: Settings, changed: ReadonlySet<keyof Settings>) => void;

const WRITE_DELAY = 300;

/** The user's preferences in memory, saved shortly after the last change. */
export class SettingsStore {
  #storage: Storage;
  #value: Settings;
  #listeners = new Set<SettingsListener>();
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(storage: Storage) {
    this.#storage = storage;
    this.#value = loadSettings(storage);
  }

  get value(): Settings {
    return this.#value;
  }

  set(patch: Partial<Settings>): void {
    const next = { ...this.#value, ...patch };
    const changed = new Set(
      (Object.keys(patch) as (keyof Settings)[]).filter((key) => !same(next[key], this.#value[key])),
    );
    if (changed.size === 0) return;
    this.#value = next;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), WRITE_DELAY);
    for (const listener of this.#listeners) listener(next, changed);
  }

  /** Returns a function that ends the subscription. */
  subscribe(listener: SettingsListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Writes a pending change now, for example when the page is about to close. */
  flush(): void {
    if (this.#timer === undefined) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    try {
      this.#storage.setItem(SETTINGS_KEY, JSON.stringify(this.#value));
    } catch (error) {
      // Full or blocked storage only costs persistence; the show goes on with the values in memory.
      console.warn('Settings could not be saved', error);
    }
  }
}

function same(a: Settings[keyof Settings], b: Settings[keyof Settings]): boolean {
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a === b;
  return a.length === b.length && a.every((id, i) => id === b[i]);
}
