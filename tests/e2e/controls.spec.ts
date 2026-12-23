import { expect, test } from '@playwright/test';
import { open, ready, state, watchErrors, type Hook } from './support';

test.describe('controls', () => {
  test('draws at most about 30 frames a second, to keep laptops cool', async ({ page }) => {
    await open(page, 'scene=protein&seed=1');
    const shortest = await page.evaluate(async () => {
      let least = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 60; i++) {
        await new Promise(requestAnimationFrame);
        least = Math.min(least, (window as unknown as { __mu: Hook }).__mu.info().frameMs);
      }
      return least;
    });
    expect(shortest).toBeGreaterThan(29);
  });

  test('space pauses and resumes', async ({ page }) => {
    await open(page, 'scene=protein&seed=1');
    await page.keyboard.press('Space');
    const paused = await state(page);
    expect(paused.paused).toBe(true);
    await page.waitForTimeout(400);
    expect((await state(page)).t).toBe(paused.t);
    await page.keyboard.press('Space');
    await page.waitForTimeout(400);
    expect((await state(page)).t).toBeGreaterThan(paused.t);
  });

  test('arrows and R change the scene, and left returns to the same showing', async ({ page }) => {
    await open(page, 'scene=protein&seed=1');
    const first = await state(page);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(
      (s) => (window as never as { __mu: { state(): { seed: number } } }).__mu.state().seed !== s,
      first.seed,
    );
    await ready(page);
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(
      (s) => (window as never as { __mu: { state(): { seed: number } } }).__mu.state().seed === s,
      first.seed,
    );
    await ready(page);
    expect((await state(page)).scene).toBe('protein');
    await page.keyboard.press('r');
    await page.waitForFunction(
      (s) => (window as never as { __mu: { state(): { seed: number } } }).__mu.state().seed !== s,
      first.seed,
    );
  });

  test('I hides the information and brings it back', async ({ page }) => {
    await open(page, 'scene=protein&seed=1');
    const card = page.locator('.mu-card').last();
    await expect(card).toHaveCSS('opacity', '1', { timeout: 10_000 });
    await page.keyboard.press('i');
    await expect(page.locator('.mu-card')).toHaveCount(0, { timeout: 5000 });
    await page.keyboard.press('i');
    await expect(page.locator('.mu-card').last()).toHaveCSS('opacity', '1', { timeout: 10_000 });
  });

  test('S opens the settings, Escape closes them, and shortcuts rest while a control has focus', async ({
    page,
  }) => {
    await open(page, 'scene=protein&seed=1');
    const panel = page.locator('.mu-panel');
    await expect(panel).toBeHidden();
    await page.keyboard.press('s');
    await expect(panel).toBeVisible();
    await panel.locator('input[type=range]:enabled').first().focus();
    await page.keyboard.press('Space');
    expect((await state(page)).paused).toBe(false);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  });

  test('F enters and leaves fullscreen', async ({ page }) => {
    await open(page, 'scene=protein&seed=1');
    await page.keyboard.press('f');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
    await page.keyboard.press('f');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(false);
  });

  test('M toggles sound and the choice survives a reload', async ({ page }) => {
    await open(page, 'scene=protein&seed=1');
    const sound = () =>
      page.evaluate(() => JSON.parse(localStorage.getItem('molecular-universe.settings.v1') ?? '{}').sound);
    await page.keyboard.press('m');
    await expect.poll(sound).toBe(true);
    await page.reload();
    await ready(page);
    expect(await sound()).toBe(true);
    await page.keyboard.press('m');
    await expect.poll(sound).toBe(false);
  });

  test('the cursor hides when it rests', async ({ page }) => {
    await open(page, 'scene=protein&seed=1');
    await page.mouse.move(200, 200);
    await expect(page.locator('html')).not.toHaveClass(/mu-cursor-hidden/);
    await expect(page.locator('html')).toHaveClass(/mu-cursor-hidden/, { timeout: 5000 });
  });
});

test('broken settings in storage still start the show', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('molecular-universe.settings.v1', '{"palette":"mud","scenes":'),
  );
  const errors = watchErrors(page);
  await open(page, 'scene=protein&seed=1');
  expect(errors).toEqual([]);
});

test('a lost WebGL context comes back to the same scene and time', async ({ page }) => {
  await open(page, 'scene=protein&seed=3');
  const before = await state(page);
  await page.evaluate(async () => {
    const gl = document.querySelector('canvas')!.getContext('webgl2')!;
    const extension = gl.getExtension('WEBGL_lose_context')!;
    extension.loseContext();
    await new Promise((resolve) => setTimeout(resolve, 300));
    extension.restoreContext();
  });
  await page.waitForTimeout(3000);
  const after = await state(page);
  expect(after).toMatchObject({ scene: before.scene, seed: before.seed, phase: 'playing' });
  expect(after.t).toBeGreaterThanOrEqual(before.t);
  expect(await litFraction(page)).toBeGreaterThan(0.005);
});

/** Share of pixels clearly brighter than the background. */
async function litFraction(page: import('@playwright/test').Page): Promise<number> {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = new OffscreenCanvas(160, 90);
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0, 160, 90);
    const { data: px } = context.getImageData(0, 0, 160, 90);
    let lit = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i]! + px[i + 1]! + px[i + 2]! > 120) lit++;
    return lit / (160 * 90);
  }, png);
}
