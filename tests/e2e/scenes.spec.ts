import { expect, type Page, test } from '@playwright/test';
import { SCENE_IDS } from '../../src/types';
import { goTo, type Hook, info, open, ready, seek, state, watchErrors } from './support';

async function pixels(page: Page): Promise<Buffer> {
  return page.locator('canvas').first().screenshot();
}

/** Mean difference and spread of two screenshots, in code values. */
async function compare(page: Page, a: Buffer, b: Buffer): Promise<{ difference: number; spread: number }> {
  return page.evaluate(
    async ([first, second]) => {
      const read = async (data: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const context = new OffscreenCanvas(320, 180).getContext('2d')!;
        context.drawImage(image, 0, 0, 320, 180);
        return context.getImageData(0, 0, 320, 180).data;
      };
      const [x, y] = [await read(first!), await read(second!)];
      let difference = 0;
      let low = 255;
      let high = 0;
      for (let i = 0; i < x.length; i++) {
        if (i % 4 === 3) continue;
        difference += Math.abs(x[i]! - y[i]!);
        low = Math.min(low, x[i]!);
        high = Math.max(high, x[i]!);
      }
      return { difference: difference / (320 * 180 * 3), spread: high - low };
    },
    [a.toString('base64'), b.toString('base64')],
  );
}

for (const id of SCENE_IDS) {
  test(`${id}: draws, moves, repeats exactly and cleans up`, async ({ page }) => {
    const errors = watchErrors(page);
    await open(page, `clean&freeze&scene=${id}&seed=5&quality=medium`);
    expect((await state(page)).scene).toBe(id);

    await seek(page, 20);
    const a = await pixels(page);
    const first = await state(page);
    await seek(page, 22);
    const b = await pixels(page);
    const { difference, spread } = await compare(page, a, b);
    expect(spread, 'the frame is blank').toBeGreaterThan(60);
    expect(difference, 'nothing moves').toBeGreaterThan(0.05);
    await seek(page, 20);
    expect(await state(page)).toEqual(first);
    expect(errors).toEqual([]);
  });
}

// Trail threads seen edge-on once wrote a huge value that bloom spread over the whole frame.
test('reactions: thin threads never flood the frame with light', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await open(page, 'clean&freeze&scene=reactions&seed=3412845921&quality=high&seconds=8');
  const brightest = await page.evaluate(() => {
    const hook = (window as unknown as { __mu: Hook }).__mu;
    const canvas = document.querySelector('canvas')!;
    const small = new OffscreenCanvas(24, 14).getContext('2d', { willReadFrequently: true })!;
    let max = 0;
    // Moments of a dense sweep that all flooded the frame.
    for (const i of [1001, 3486, 3845, 5045, 6193, 6660, 8197, 8613, 9239, 9863, 11582, 11634]) {
      hook.seek(5 + ((i + 0.37) * 3.2) / 12_000);
      small.drawImage(canvas, 0, 0, 24, 14);
      const { data } = small.getImageData(0, 0, 24, 14);
      max = Math.max(
        max,
        data.reduce((sum, value, k) => (k % 4 === 3 ? sum : sum + value), 0),
      );
    }
    return max / (24 * 14 * 3 * 255);
  });
  expect(brightest).toBeGreaterThan(0.01);
  expect(brightest).toBeLessThan(0.3);
});

test('atoms-to-life: larger stages arrive without a flash', async ({ page }) => {
  await open(page, 'clean&freeze&scene=atoms-to-life&seed=11&quality=high');
  const change = await page.evaluate(() => {
    const hook = (window as unknown as { __mu: Hook }).__mu;
    const canvas = document.querySelector('canvas')!;
    const small = new OffscreenCanvas(48, 27).getContext('2d', { willReadFrequently: true })!;
    const means: number[] = [];
    let max = 0;
    for (let i = 0; i <= 1200; i++) {
      hook.seek(i * 0.05);
      small.drawImage(canvas, 0, 0, 48, 27);
      const { data } = small.getImageData(0, 0, 48, 27);
      let sum = 0;
      for (let k = 0; k < data.length; k += 4)
        sum += 0.2126 * data[k]! + 0.7152 * data[k + 1]! + 0.0722 * data[k + 2]!;
      const mean = sum / (48 * 27 * 255);
      for (const earlier of means.slice(-10)) max = Math.max(max, Math.abs(mean - earlier));
      means.push(mean);
    }
    return max;
  });
  expect(change).toBeGreaterThan(0.001);
  expect(change).toBeLessThan(0.1);
});

test('memory returns to its level after visiting every scene', async ({ page }) => {
  test.setTimeout(400_000);
  await open(page, 'clean&freeze&scene=protein&seed=5&quality=medium');
  const tour = async () => {
    for (const id of SCENE_IDS) {
      await goTo(page, id);
      await page.waitForFunction(
        (scene) => {
          const s = (
            window as unknown as { __mu: { state(): { scene: string; ready: boolean } } }
          ).__mu.state();
          return s.scene === scene && s.ready;
        },
        id,
        { timeout: 60_000 },
      );
    }
    await goTo(page, 'protein');
    await page.waitForTimeout(1500);
    await ready(page);
    return info(page);
  };
  const first = await tour();
  const second = await tour();
  expect(Math.abs(second.geometries - first.geometries)).toBeLessThanOrEqual(3);
  expect(Math.abs(second.textures - first.textures)).toBeLessThanOrEqual(3);
});
