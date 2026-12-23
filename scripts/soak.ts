/**
 * Endurance run: many short scenes, then checks for leaks, errors, stalls and flashes.
 *   npm run soak -- [--transitions=200] [--seconds=8] [--size=1920x1080]
 * Needs `npm run build` first.
 */
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { GPU_ARGS, gpuEnv } from '../tests/support/gpu';

const { values } = parseArgs({
  options: {
    transitions: { type: 'string', default: '200' },
    seconds: { type: 'string', default: '8' },
    size: { type: 'string', default: '1920x1080' },
  },
});
const total = Number(values.transitions);
const seconds = Number(values.seconds);
const [width = 1920, height = 1080] = values.size.split('x').map(Number);
const BASELINE = 24;
const MAX_FRAME_MS = 100;
const MAX_HEAP_GROWTH = 30 * 1024 * 1024;
/** Largest allowed change of mean luminance within half a second, as a share of full scale. */
const MAX_FLASH = 0.1;

interface Report {
  transitions: number;
  scene: string | null;
  geometries: number;
  textures: number;
  programs: number;
  stalls: { at: number; ms: number; scene: string | null; phase: string }[];
  flash: { change: number; at: number; scene: string | null };
}

const MONITOR = String.raw`(() => {
  const LIMIT = ${MAX_FRAME_MS};
  const mu = window.__mu;
  const canvas = document.querySelector('canvas');
  const small = new OffscreenCanvas(48, 27).getContext('2d', { willReadFrequently: true });
  const started = performance.now();
  let last = started, lastSeed = null, transitions = -1, sampled = 0;
  const stalls = [], recent = [];
  const flash = { change: 0, at: 0, scene: null };
  const frame = (now) => {
    const s = mu.state();
    if (s.seed !== lastSeed) { lastSeed = s.seed; transitions++; }
    const at = (now - started) / 1000;
    if (at > 10 && now - last > LIMIT) stalls.push({ at, ms: now - last, scene: s.scene, phase: s.phase });
    last = now;
    if (now - sampled >= 50) {
      sampled = now;
      small.drawImage(canvas, 0, 0, 48, 27);
      const px = small.getImageData(0, 0, 48, 27).data;
      let sum = 0;
      for (let i = 0; i < px.length; i += 4) sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      const mean = sum / (px.length / 4) / 255;
      while (recent.length && now - recent[0].now > 500) recent.shift();
      for (const r of recent) {
        const change = Math.abs(r.mean - mean);
        if (at > 3 && change > flash.change) Object.assign(flash, { change, at, scene: s.scene });
      }
      recent.push({ now, mean });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  window.__soak = () => {
    const i = mu.info();
    return { transitions, scene: mu.state().scene, geometries: i.geometries, textures: i.textures, programs: i.programs, stalls, flash };
  };
})()`;

const server = await preview({ preview: { port: 0 }, logLevel: 'error' });
const origin = server.resolvedUrls!.local[0]!;
const browser = await chromium.launch({
  channel: 'chrome',
  args: [...GPU_ARGS, '--enable-precise-memory-info', '--js-flags=--expose-gc'],
  env: gpuEnv(),
});
const errors: string[] = [];
const failures: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('console', (message) => {
    if (message.type() === 'error' || message.text().includes('GL_INVALID')) errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}?debug&clean&seconds=${seconds}`);
  // Runs in the page, so every frame is seen. A string, because the bundler would add helpers the page lacks.
  await page.evaluate(MONITOR);
  const session = await page.context().newCDPSession(page);
  const measure = async () => {
    await session.send('HeapProfiler.collectGarbage');
    const { usedSize } = await session.send('Runtime.getHeapUsage');
    const report = (await page.evaluate('window.__soak()')) as Report;
    return { ...report, heap: usedSize };
  };

  let baseline: Awaited<ReturnType<typeof measure>> | null = null;
  let last = await measure();
  let printed = 0;
  while (last.transitions < total) {
    await page.waitForTimeout(2000);
    const { transitions } = (await page.evaluate('window.__soak()')) as Report;
    if (transitions >= BASELINE && !baseline) baseline = await measure();
    if (transitions >= printed + 10) {
      last = await measure();
      printed = transitions;
      console.log(
        `${transitions} transitions, geometries ${last.geometries}, textures ${last.textures}, ` +
          `programs ${last.programs}, heap ${(last.heap / 1048576).toFixed(1)} MB, stalls ${last.stalls.length}`,
      );
    }
    if (transitions >= total) last = await measure();
  }
  if (!baseline) throw new Error(`Needs more than ${BASELINE} transitions`);
  for (const name of ['geometries', 'textures', 'programs'] as const) {
    if (last[name] > baseline[name] * 1.05)
      failures.push(`${name} grew from ${baseline[name]} to ${last[name]}`);
  }
  if (last.heap - baseline.heap > MAX_HEAP_GROWTH) {
    failures.push(`heap grew by ${((last.heap - baseline.heap) / 1048576).toFixed(1)} MB`);
  }
  for (const stall of last.stalls) {
    failures.push(
      `frame of ${stall.ms.toFixed(0)} ms at ${stall.at.toFixed(0)} s (${stall.scene}, ${stall.phase})`,
    );
  }
  console.log(
    `largest luminance change in 0.5 s: ${(last.flash.change * 100).toFixed(1)} % (${last.flash.scene})`,
  );
  if (last.flash.change > MAX_FLASH)
    failures.push(`flash at ${last.flash.at.toFixed(0)} s in ${last.flash.scene}`);
} finally {
  await browser.close();
  await server.close();
}
failures.push(...new Set(errors));
if (failures.length > 0) {
  console.error(`FAILED\n${failures.join('\n')}`);
  process.exitCode = 1;
} else console.log('passed');
