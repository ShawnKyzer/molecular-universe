import { readdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { watchErrors } from './support';

interface Turntable {
  ready: boolean;
  leak(): {
    before: { geometries: number; textures: number };
    after: { geometries: number; textures: number };
  };
}

let server: ViteDevServer;
let origin = '';
test.beforeAll(async () => {
  server = await createServer({ server: { port: 0, hmr: false, watch: null }, logLevel: 'error' });
  await server.listen();
  origin = server.resolvedUrls!.local[0]!;
});
test.afterAll(() => server.close());

for (const file of readdirSync('dev/specimens')) {
  const name = file.replace(/\.ts$/, '');
  test(`${name} releases all GPU memory`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`${origin}dev/turntable.html?freeze&specimen=${name}`);
    await page.waitForFunction(() => (window as unknown as { __mu?: Turntable }).__mu?.ready, null, {
      timeout: 60_000,
    });
    const { before, after } = await page.evaluate(() => {
      const hook = (window as unknown as { __mu: Turntable & { seek(t: number): void } }).__mu;
      hook.seek(1);
      return hook.leak();
    });
    expect(after.geometries).toBeLessThanOrEqual(before.geometries);
    // The shadow map is allocated on first use and stays with the stage.
    expect(after.textures).toBeLessThanOrEqual(before.textures + 2);
    expect(errors).toEqual([]);
  });
}
