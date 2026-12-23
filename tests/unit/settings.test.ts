import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings, SETTINGS_KEY, SettingsStore } from '../../src/settings';

class MemoryStorage implements Storage {
  [name: string]: unknown;
  items = new Map<string, string>();
  writes = 0;
  full = false;
  get length(): number {
    return this.items.size;
  }
  clear(): void {
    this.items.clear();
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.full) throw new Error('QuotaExceededError');
    this.writes++;
    this.items.set(key, value);
  }
}

function stored(value: unknown): MemoryStorage {
  const storage = new MemoryStorage();
  storage.items.set(SETTINGS_KEY, typeof value === 'string' ? value : JSON.stringify(value));
  return storage;
}

describe('loadSettings', () => {
  it.each(['', '{oops', 'null', '[]', '42'])('falls back to defaults for %j', (raw) => {
    expect(loadSettings(stored(raw))).toEqual(DEFAULT_SETTINGS);
  });

  it('falls back when storage is not readable', () => {
    const storage = new MemoryStorage();
    storage.getItem = () => {
      throw new Error('SecurityError');
    };
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
  });

  it.each([
    ['palette', 'sepia'],
    ['animationSpeed', Number.NaN],
    ['animationSpeed', 9],
    ['cameraSpeed', '1'],
    ['sceneSeconds', 12],
    ['quality', 'extreme'],
    ['volume', -1],
    ['sound', 'yes'],
    ['reducedMotion', true],
    ['scenes', []],
    ['scenes', ['nope']],
    ['logo', 'https://example.com/logo.png'],
    ['logo', 'data:text/html;base64,AAAA'],
    ['logo', `data:image/png;base64,${'A'.repeat(700_000)}`],
  ])('replaces only %s when it is %j', (field, bad) => {
    const loaded = loadSettings(stored({ bloom: 0.5, showInfo: false, [field]: bad }));
    expect(loaded).toEqual({ ...DEFAULT_SETTINGS, bloom: 0.5, showInfo: false });
  });

  it('keeps valid values and drops unknown scenes', () => {
    const logo = 'data:image/svg+xml;base64,PHN2Zy8+';
    const loaded = loadSettings(
      stored({ scenes: ['dna', 'gone', 'protein', 'dna'], sceneSeconds: 45, logo }),
    );
    expect(loaded.scenes).toEqual(['protein', 'dna']);
    expect(loaded.sceneSeconds).toBe(45);
    expect(loaded.logo).toBe(logo);
  });
});

describe('SettingsStore', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('writes once, 300 ms after the last change, and reloads the same values', () => {
    const storage = new MemoryStorage();
    const store = new SettingsStore(storage);
    store.set({ bloom: 0.2 });
    vi.advanceTimersByTime(200);
    store.set({ bloom: 0.4, palette: 'ember' });
    vi.advanceTimersByTime(299);
    expect(storage.writes).toBe(0);
    vi.advanceTimersByTime(1);
    expect(storage.writes).toBe(1);
    expect(loadSettings(storage)).toEqual(store.value);
  });

  it('flushes a pending write at once and only once', () => {
    const storage = new MemoryStorage();
    const store = new SettingsStore(storage);
    store.set({ volume: 1 });
    store.flush();
    store.flush();
    vi.advanceTimersByTime(1000);
    expect(storage.writes).toBe(1);
  });

  it('tells subscribers which fields changed and stays quiet when none did', () => {
    const store = new SettingsStore(new MemoryStorage());
    const heard: string[][] = [];
    const stop = store.subscribe((_, changed) => heard.push([...changed]));
    store.set({ bloom: 1, scenes: [...DEFAULT_SETTINGS.scenes] });
    store.set({ bloom: 2, volume: 0.4 });
    stop();
    store.set({ bloom: 0 });
    expect(heard).toEqual([['bloom']]);
  });

  it('keeps working when storage is full', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = new MemoryStorage();
    storage.full = true;
    const store = new SettingsStore(storage);
    store.set({ palette: 'arctic' });
    expect(() => vi.advanceTimersByTime(300)).not.toThrow();
    expect(store.value.palette).toBe('arctic');
  });
});
