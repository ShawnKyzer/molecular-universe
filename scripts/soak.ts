/**
 * npm run soak -- [--transitions=200] [--seconds=8] [--size=1920x1080]
 * Needs `npm run build` first. Short runs (≤24 transitions) are smoke checks only.
 */
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { BRIDGE_STYLES, TRANSITION_SECONDS } from '../src/show/transition';
import { SCENE_IDS } from '../src/types';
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
const [width, height] = values.size.split('x').map(Number);
if (!Number.isSafeInteger(total) || total < 1) throw new Error('Expected a positive transition count');
if (!Number.isFinite(seconds) || seconds <= TRANSITION_SECONDS)
  throw new Error(`Scene duration must exceed the ${TRANSITION_SECONDS}s transition`);
if (!/^\d+x\d+$/.test(values.size) || !width || !height) throw new Error('Expected WIDTHxHEIGHT');
const smoke = total <= 24;
const baseline = smoke ? 0 : 24;
const anchorSeed = 1983;
const MAX_FRAME_MS = 100;
const MAX_HEAP_GROWTH = 30 * 1024 * 1024;
const MAX_FLASH = 0.1;

interface Snapshot {
  geometries: number;
  textures: number;
  programs: number;
  tier: string;
  heap: number;
}

interface Report {
  transitions: number;
  scene: string | null;
  phase: string;
  checkpoint: boolean;
  samples: number;
  elapsed: number;
  scenes: string[];
  styles: string[];
  stalls: { at: number; ms: number; scene: string | null; phase: string }[];
  flash: { change: number; at: number; scene: string | null; from: number; to: number; style: string | null };
}

// Runs immediately after the app's animation callback, before Chrome clears the WebGL buffer.
// A string because the bundler would otherwise insert helpers the page lacks.
const MONITOR = String.raw`(() => {
  const mu = window.__mu;
  if (!mu?.holdRotation) throw new Error('Missing debug hook; rebuild before running soak');
  const canvas = document.querySelector('canvas');
  const small = new OffscreenCanvas(48, 27).getContext('2d', { willReadFrequently: true });
  const started = performance.now();
  let last = started, nextSample = started, samples = 0, transitions = -1;
  let previous = null, checkpoint = false, target = ${baseline};
  const stalls = [], recent = [], scenes = new Set(), styles = new Set();
  const flash = { change: 0, at: 0, scene: null, from: 0, to: 0, style: null };
  const frame = (now) => {
    const s = mu.state();
    if (s.scene && (s.scene !== previous?.scene || s.seed !== previous?.seed ||
        (s.outgoing && !previous?.outgoing))) {
      transitions++;
      // A normal eight-second scene prebuilds its successor almost immediately. Stop that
      // one draw before each checkpoint so no unrelated shaders/assets enter the snapshot.
      mu.holdRotation(transitions >= target - 1);
    }
    previous = s;
    if (transitions === target - 1 && s.ready && s.t >= s.seconds && s.pending !== 'protein')
      mu.goTo('protein', ${anchorSeed});
    if (transitions === target && s.ready) {
      if (s.scene !== 'protein' || s.seed !== ${anchorSeed} || s.pending)
        throw new Error('Checkpoint not isolated: ' + JSON.stringify(s));
      checkpoint = true;
    }
    const at = (now - started) / 1000;
    if (at > 10 && now - last > ${MAX_FRAME_MS}) stalls.push({ at, ms: now - last, scene: s.scene, phase: s.phase });
    last = now;
    // Keep the 50 ms grid, rather than resetting it at each slightly late display frame.
    if (now >= nextSample) {
      nextSample += 50;
      samples++;
      small.drawImage(canvas, 0, 0, 48, 27);
      const px = small.getImageData(0, 0, 48, 27).data;
      let sum = 0;
      for (let i = 0; i < px.length; i += 4) sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      const mean = sum / (px.length / 4) / 255;
      if (mean > 0 && s.ready) scenes.add(s.scene);
      if (mean > 0 && s.outgoing && s.bridgeStyle) styles.add(s.bridgeStyle);
      while (recent.length && now - recent[0].now > 500) recent.shift();
      for (const r of recent) {
        const change = Math.abs(r.mean - mean);
        if (change > flash.change) Object.assign(flash, { change, at, scene: s.scene,
          from: r.mean, to: mean, style: s.bridgeStyle });
      }
      recent.push({ now, mean });
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  window.__soak = () => ({ transitions, scene: previous?.scene, phase: previous?.phase, checkpoint,
    samples, elapsed: (last - started) / 1000, scenes: [...scenes], styles: [...styles], stalls, flash });
  window.__resume = () => {
    checkpoint = false;
    target = ${total};
    mu.holdRotation(transitions >= target - 1);
  };
})()`;

const server = await preview({ preview: { port: 0 }, logLevel: 'error' });
const origin = server.resolvedUrls!.local[0]!;
const errors = new Set<string>();
const failures: string[] = [];
try {
  const browser = await chromium.launch({
    channel: 'chrome',
    args: [...GPU_ARGS, '--enable-precise-memory-info'],
    env: gpuEnv(),
  });
  // A wedged renderer cannot service evaluate() or a page-side timeout.
  let progress = -2;
  const watchdog = setTimeout(
    () => {
      console.error(`Timed out waiting for progress after transition ${progress}`);
      void browser.close();
    },
    (seconds * 2 + 30) * 1000,
  );
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('console', (message) => {
      if (message.type() === 'error' || message.text().includes('GL_INVALID')) errors.add(message.text());
    });
    page.on('pageerror', (error) => errors.add(error.message));
    await page.goto(
      `${origin}?debug&clean&seconds=${seconds}&seed=${anchorSeed}${smoke ? '&scene=protein&hold' : ''}`,
    );
    await page.evaluate(MONITOR);
    const session = await page.context().newCDPSession(page);
    const measure = async (): Promise<Snapshot> => {
      await session.send('HeapProfiler.collectGarbage');
      const { usedSize } = await session.send('Runtime.getHeapUsage');
      const { geometries, textures, programs, tier } = (await page.evaluate('window.__mu.info()')) as Omit<
        Snapshot,
        'heap'
      >;
      return { geometries, textures, programs, tier, heap: usedSize };
    };
    let first: Snapshot | undefined;
    for (;;) {
      const report = (await page.evaluate('window.__soak()')) as Report;
      const { transitions, scene, phase } = report;
      if (errors.size) throw new Error([...errors].join('\n'));
      if (transitions > progress) {
        progress = transitions;
        watchdog.refresh();
        if (transitions > 0 && transitions % 10 === 0)
          console.log(
            `${transitions} transitions, ${report.stalls.length} stalls, ${report.samples} samples`,
          );
      }
      if (phase === 'failed')
        throw new Error(`No progress at transition ${transitions} (${scene}, ${phase})`);
      if (report.checkpoint) {
        const snapshot = await measure();
        console.log(`Checkpoint ${transitions} (${scene}):`, snapshot);
        if (!first) {
          first = snapshot;
          await page.evaluate('window.__resume()');
        } else {
          if (snapshot.tier !== first.tier) failures.push('Quality changed between checkpoints');
          for (const name of ['geometries', 'textures', 'programs'] as const) {
            if (Math.abs(snapshot[name] - first[name]) > first[name] * 0.05)
              failures.push(`${name} changed from ${first[name]} to ${snapshot[name]}`);
          }
          if (snapshot.heap - first.heap >= MAX_HEAP_GROWTH)
            failures.push(`heap grew by ${((snapshot.heap - first.heap) / 1048576).toFixed(1)} MB`);
          for (const stall of report.stalls)
            failures.push(
              `frame of ${stall.ms.toFixed(1)} ms at ${stall.at.toFixed(1)} s (${stall.scene}, ${stall.phase})`,
            );
          const { samples, elapsed, scenes, styles, flash } = report;
          console.log(
            `${samples} samples (${(samples / elapsed).toFixed(2)} Hz), ${scenes.length} scenes, styles: ${styles.join(', ')}`,
          );
          if (samples < Math.floor(elapsed * 20)) failures.push('Luminance sampling fell below 20 Hz');
          if (!scenes.length || !styles.length) failures.push('Missing rendered scene or bridge samples');
          if (!smoke) {
            for (const id of SCENE_IDS) if (!scenes.includes(id)) failures.push(`Missing scene: ${id}`);
            for (const style of BRIDGE_STYLES)
              if (!styles.includes(style)) failures.push(`Missing bridge: ${style}`);
          }
          console.log(
            `Largest luminance change in 0.5 s: ${(flash.change * 100).toFixed(2)} % (${flash.scene})`,
          );
          if (flash.change > MAX_FLASH)
            failures.push(
              `flash at ${flash.at.toFixed(1)} s in ${flash.scene} (${flash.style ?? 'playing'}): ${flash.from.toFixed(3)} → ${flash.to.toFixed(3)}`,
            );
          break;
        }
      }
      await page.waitForTimeout(250);
    }
  } finally {
    clearTimeout(watchdog);
    await browser.close();
  }
} finally {
  await server.close();
}
failures.push(...errors);
if (failures.length > 0) {
  console.error(`FAILED\n${failures.join('\n')}`);
  process.exitCode = 1;
} else console.log(smoke ? 'Smoke passed (not full endurance coverage)' : 'passed');
