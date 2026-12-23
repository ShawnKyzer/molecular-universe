import { expect, type Page, test } from '@playwright/test';
import { SCENE_IDS } from '../../src/types';
import { goTo, info, open, ready, seek, state, watchErrors } from './support';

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
