import { AssetStore } from '../data/assets';
import type { Palette, QualityTier, SceneContext } from '../types';
import { Rng } from './rng';
import { createSceneUniforms } from './shared';
import { Track } from './track';

const SLICE_MS = 5;
const assets = new AssetStore();

/** Everything one scene instance needs. The context owns its GPU resources through `track`. */
export function createSceneContext(options: {
  seed: number;
  seconds: number;
  quality: QualityTier;
  density: number;
  palette: Palette;
  signal: AbortSignal;
}): SceneContext {
  const { signal } = options;
  let sliceStart = performance.now();
  return {
    rng: new Rng(options.seed),
    seconds: options.seconds,
    quality: options.quality,
    density: options.density,
    palette: options.palette,
    assets,
    track: new Track(),
    uniforms: createSceneUniforms(),
    signal,
    async yield() {
      if (performance.now() - sliceStart >= SLICE_MS) {
        await nextTask();
        sliceStart = performance.now();
      }
      signal.throwIfAborted();
    },
  };
}

/** Lets the browser draw. A message is not throttled like a timer. */
export function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.addEventListener('message', () => {
      channel.port1.close();
      resolve();
    });
    channel.port1.start();
    channel.port2.postMessage(null);
  });
}

/** Particle or instance count after quality and the user's density. */
export function scaled(ctx: SceneContext, count: number): number {
  return Math.max(1, Math.round(count * ctx.quality.particles * ctx.density));
}
