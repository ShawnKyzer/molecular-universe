/**
 * Captures frames for visual review into artifacts/.
 *   npm run shots -- --scene=dna [--seeds=1,2,3] [--times=0.05,0.3,0.5,0.7,0.95] [--size=3440x1440]
 *   npm run shots -- --specimen=molecule --seconds=0,5
 * `--times` are fractions of the scene length, `--seconds` absolute. `--gpu` also measures GPU time.
 */
import { mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { GPU_ARGS, gpuEnv } from '../tests/support/gpu';

interface Hook {
  ready?: boolean;
  seek(t: number): void;
  state?(): { ready: boolean; seconds: number };
  gpu?: number | null;
  info?(): { gpuMs: number | null };
}

const { values } = parseArgs({
  options: {
    scene: { type: 'string' },
    specimen: { type: 'string' },
    seeds: { type: 'string', default: '1' },
    times: { type: 'string', default: '0.06,0.3,0.5,0.7,0.95' },
    seconds: { type: 'string' },
    size: { type: 'string', default: '3440x1440' },
    tier: { type: 'string', default: 'high' },
    query: { type: 'string', default: '' },
    out: { type: 'string', default: 'artifacts' },
    gpu: { type: 'boolean', default: false },
  },
});
const name = values.scene ?? values.specimen;
if (!name) throw new Error('Pass --scene=<id> or --specimen=<name>');
const [width = 3440, height = 1440] = values.size.split('x').map(Number);
mkdirSync(values.out, { recursive: true });

const server = await createServer({ server: { port: 0, hmr: false, watch: null }, logLevel: 'error' });
await server.listen();
const address = server.httpServer!.address();
const port = typeof address === 'object' && address ? address.port : 5173;
const browser = await chromium.launch({ channel: 'chrome', args: GPU_ARGS, env: gpuEnv() });
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning')
      console.log(`[${message.type()}] ${message.text()}`);
    if (message.type() === 'error') failed = true;
  });
  page.on('pageerror', (error) => {
    failed = true;
    console.log(`[pageerror] ${error.stack ?? error.message}`);
    void page.close();
  });
  for (const seed of values.seeds.split(',')) {
    const base = `http://localhost:${port}/`;
    const url = values.scene
      ? `${base}?debug&freeze&scene=${name}&seed=${seed}&quality=${values.tier}&${values.query}`
      : `${base}dev/turntable.html?freeze&specimen=${name}&seed=${seed}&tier=${values.tier}&${values.query}`;
    await page.goto(url);
    await page.waitForFunction(
      () => {
        const hook = (window as unknown as { __mu?: Hook }).__mu;
        return hook?.ready === true || hook?.state?.().ready === true;
      },
      null,
      { timeout: 60_000 },
    );
    const length = await page.evaluate(
      () => (window as unknown as { __mu: Hook }).__mu.state?.().seconds ?? 60,
    );
    const moments = values.seconds
      ? values.seconds.split(',').map(Number)
      : values.times.split(',').map((f) => Number(f) * length);
    for (const t of moments) {
      await page.evaluate((at) => {
        const hook = (window as unknown as { __mu: Hook }).__mu;
        hook.seek(at);
        hook.seek(at);
      }, t);
      const path = `${values.out}/${name}-s${seed}-${width}x${height}-t${t.toFixed(1)}.png`;
      await page.screenshot({ path });
      console.log(path);
    }
    if (values.gpu) {
      await page.goto(url.replace('freeze&', ''));
      await page.waitForTimeout(6000);
      const samples: number[] = [];
      for (let i = 0; i < 60; i++) {
        const ms = await page.evaluate(() => {
          const hook = (window as unknown as { __mu: Hook }).__mu;
          return hook.info?.().gpuMs ?? hook.gpu ?? null;
        });
        if (ms !== null) samples.push(ms);
        await page.waitForTimeout(50);
      }
      samples.sort((a, b) => a - b);
      console.log(
        `gpu median ${samples[samples.length >> 1]?.toFixed(2)} ms, max ${samples.at(-1)?.toFixed(2)} ms`,
      );
    }
  }
} finally {
  await browser.close();
  await server.close();
}
if (failed) process.exitCode = 1;
