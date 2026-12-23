import type { Page } from '@playwright/test';

export interface ShowState {
  phase: string;
  ready: boolean;
  scene: string | null;
  seed: number | null;
  t: number;
  beat: number;
  seconds: number;
  paused: boolean;
  card: string | null;
  camera: number[];
}
export interface ShowInfo {
  gpuMs: number | null;
  frameMs: number;
  tier: string;
  geometries: number;
  textures: number;
  programs: number;
}
export interface Hook {
  goTo(id: string): void;
  seek(t: number): void;
  state(): ShowState;
  info(): ShowInfo;
}

export const state = (page: Page) => page.evaluate(() => (window as unknown as { __mu: Hook }).__mu.state());
export const info = (page: Page) => page.evaluate(() => (window as unknown as { __mu: Hook }).__mu.info());
export const seek = (page: Page, t: number) =>
  page.evaluate((at) => (window as unknown as { __mu: Hook }).__mu.seek(at), t);
export const goTo = (page: Page, id: string) =>
  page.evaluate((scene) => (window as unknown as { __mu: Hook }).__mu.goTo(scene), id);

export async function ready(page: Page): Promise<void> {
  await page.waitForFunction(
    () => (window as unknown as { __mu?: Hook }).__mu?.state().ready === true,
    null,
    { timeout: 60_000 },
  );
}

/** Opens the app with the test hook and waits until a scene is fully shown. */
export async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/?debug&${query}`);
  await ready(page);
}

/** Collects console errors and page errors from now on. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.text().includes('GL_INVALID')) errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}
