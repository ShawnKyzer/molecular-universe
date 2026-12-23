import { setImmediate } from 'node:timers/promises';
import { Color, Group, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetStore } from '../../src/data/assets';
import { PALETTES } from '../../src/data/palettes';
import { Rng } from '../../src/engine/rng';
import { Track } from '../../src/engine/track';
import { Director, type DirectorHost } from '../../src/show/director';
import { TRANSITION_SECONDS, transitionAt } from '../../src/show/transition';
import type { LifeScene, SceneContext, SceneFrame, SceneId, SceneModule } from '../../src/types';

const lighting = {
  key: new Color(),
  fill: new Color(),
  rim: new Color(),
  keyDir: new Vector3(0, 1, 0),
  intensity: 1,
  env: 1,
  fogDensity: 0,
  shaft: 0,
};

/** Builds that wait until the test lets them finish. */
interface Gate {
  id: SceneId;
  open(): void;
}

function setup(ids: SceneId[] = ['protein', 'dna', 'cell', 'drug'], seed = 1) {
  const log = {
    created: [] as SceneId[],
    disposed: [] as SceneId[],
    order: [] as string[],
    attached: new Set<LifeScene>(),
    compiled: [] as SceneId[],
    frames: [] as SceneFrame[],
    uniformsSeen: [] as number[],
    bridges: 0,
    fatal: [] as string[],
    seeds: [] as number[],
  };
  const options = { seconds: null as number | null, autoRotate: true, gated: false };
  const broken = new Set<SceneId>();
  const gates: Gate[] = [];
  const names = new Map<LifeScene, SceneId>();

  const modules = ids.map((id): SceneModule => ({
    id,
    title: id,
    seconds: 40,
    lighting,
    async create(ctx) {
      ctx.track.add({ dispose: () => log.order.push(`track ${id}`) });
      if (options.gated) {
        const { promise, resolve } = Promise.withResolvers<void>();
        gates.push({ id, open: resolve });
        await promise;
      }
      if (broken.has(id)) throw new Error(`${id} is broken`);
      log.created.push(id);
      const scene: LifeScene = {
        root: new Group(),
        update(frame) {
          log.frames.push({ ...frame });
          log.uniformsSeen.push(ctx.uniforms.uTime.value);
        },
        pose() {},
        surfacePoints: (n) => new Float32Array(n * 3),
        card: () => 'dna',
        dispose() {
          log.disposed.push(id);
          log.order.push(`scene ${id}`);
        },
      };
      names.set(scene, id);
      return scene;
    },
  }));

  const host: DirectorHost = {
    createContext(contextSeed, signal): SceneContext {
      log.seeds.push(contextSeed);
      return {
        rng: new Rng(contextSeed),
        quality: { name: 'high', particles: 1, dofTaps: 0, raySteps: 0, transmission: 1, shadows: 0 },
        seconds: 40,
        density: 1,
        palette: PALETTES.signature,
        assets: {} as AssetStore,
        track: new Track(),
        uniforms: { uTime: { value: 0 }, uPresence: { value: 0 }, uMotion: { value: 0 } },
        yield: () => Promise.resolve(),
        signal,
      };
    },
    attach: (scene) => void log.attached.add(scene),
    detach: (scene) => void log.attached.delete(scene),
    async compile(scene) {
      expect(log.attached.has(scene)).toBe(false);
      log.compiled.push(names.get(scene)!);
    },
    beginBridge: () => void log.bridges++,
    endBridge: () => void log.bridges--,
    onFatal: (message) => void log.fatal.push(message),
  };

  const director = new Director({
    modules,
    host,
    seed,
    settings: {
      sceneSeconds: () => options.seconds,
      autoRotate: () => options.autoRotate,
      motion: () => 1,
    },
  });
  return { director, log, options, broken, gates };
}

/** Advances in steps; the macrotask between them lets finished builds run their promise chains. */
async function play(director: Director, seconds: number, step = 0.5): Promise<void> {
  for (let s = 0; s < seconds; s += step) {
    director.advance(step);
    await setImmediate();
  }
}

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

describe('transitionAt', () => {
  it('follows the planned windows', () => {
    expect(transitionAt(0)).toEqual({ outgoing: 1, incoming: 0, bridge: 0, ease: 0 });
    expect(transitionAt(TRANSITION_SECONDS)).toEqual({ outgoing: 0, incoming: 1, bridge: 1, ease: 1 });
    expect(transitionAt(2.6).outgoing).toBe(0);
    expect(transitionAt(2.2).incoming).toBe(0);
    expect(transitionAt(2.4).bridge).toBeCloseTo(0.5);
    expect(transitionAt(2.5).ease).toBeCloseTo(0.5);
  });
});

describe('Director', () => {
  it('fades the first scene in from nothing after compiling it', async () => {
    const { director, log } = setup();
    director.start('dna', 99);
    expect(director.state().phase).toBe('loading');
    await setImmediate();
    expect(log.compiled).toEqual(['dna']);
    director.advance(0);
    expect(director.current).toMatchObject({ seed: 99, presence: 0 });
    expect(director.outgoing).toBeNull();
    expect(director.state()).toMatchObject({ phase: 'transitioning', scene: 'dna' });
    await play(director, TRANSITION_SECONDS);
    expect(director.current?.presence).toBe(1);
    expect(director.state().phase).toBe('playing');
    expect(log.bridges).toBe(0);
  });

  it('writes the shared uniforms before update and ping-pongs the beat', async () => {
    const { director, log, options } = setup(['protein']);
    options.autoRotate = false;
    director.start('protein');
    await setImmediate();
    director.advance(0);
    director.seek(50);
    director.advance(0);
    expect(log.frames.at(-1)).toMatchObject({ t: 50, beat: 0.75 });
    expect(log.uniformsSeen.at(-1)).toBe(50);
  });

  it('prebuilds 12 s before the end and changes scene at the end', async () => {
    const { director, log } = setup();
    director.start('protein');
    await setImmediate();
    await play(director, 27.5);
    expect(log.created).toHaveLength(1);
    await play(director, 1);
    expect(log.created).toHaveLength(2);
    expect(director.outgoing).toBeNull();
    await play(director, 12);
    expect(director.outgoing?.module.id).toBe('protein');
    await play(director, TRANSITION_SECONDS);
    expect(director.outgoing).toBeNull();
    expect(log.disposed).toEqual(['protein']);
    expect(log.order).toEqual(['scene protein', 'track protein']);
    expect(log.attached.size).toBe(1);
  });

  it('stays on one scene while rotation is off or time is held', async () => {
    const { director, log, options } = setup();
    options.autoRotate = false;
    director.start();
    await setImmediate();
    await play(director, 200, 5);
    expect(log.created).toHaveLength(1);
    options.autoRotate = true;
    for (let i = 0; i < 5; i++) director.advance(0, 1);
    await setImmediate();
    expect(log.created).toHaveLength(1);
  });

  it('disposes every scene but the live one after five rapid next() calls', async () => {
    const { director, log, options, gates } = setup();
    director.start('protein');
    await setImmediate();
    await play(director, 6);
    options.gated = true;
    for (let i = 0; i < 5; i++) {
      director.next();
      await setImmediate();
    }
    const wanted = director.state().pending;
    // Aborted builds may still resolve later, and in any order.
    for (const gate of gates.toReversed()) gate.open();
    await setImmediate();
    await play(director, 6);
    expect(director.current?.module.id).toBe(wanted);
    expect(log.created).toHaveLength(6);
    expect(log.disposed).toHaveLength(5);
    expect(log.order.filter((line) => line.startsWith('track'))).toHaveLength(5);
    expect(log.attached.size).toBe(1);
    expect(log.bridges).toBe(0);
  });

  it('lets the latest request win during a transition', async () => {
    const { director, log } = setup();
    director.start('protein');
    await setImmediate();
    await play(director, 6);
    director.goTo('dna');
    await setImmediate();
    await play(director, 1);
    expect(director.outgoing?.module.id).toBe('protein');
    director.goTo('cell');
    await setImmediate();
    director.goTo('drug');
    await play(director, 5);
    await play(director, 6);
    expect(director.current?.module.id).toBe('drug');
    expect(log.disposed.toSorted()).toEqual(['cell', 'dna', 'protein']);
    expect(log.attached.size).toBe(1);
  });

  it('releases what an aborted build made before it threw', async () => {
    const { director, log, options, broken, gates } = setup();
    options.gated = true;
    director.start('protein');
    await setImmediate();
    broken.add('protein');
    director.goTo('dna');
    for (const gate of gates) gate.open();
    await setImmediate();
    expect(log.order).toEqual(['track protein']);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('skips a scene that throws for the rest of the session', async () => {
    const { director, log, broken } = setup(['protein', 'dna', 'cell']);
    broken.add('protein');
    director.start('protein');
    await setImmediate();
    await play(director, 1);
    expect(director.current).not.toBeNull();
    expect(log.order).toEqual(['track protein']);
    broken.clear();
    director.goTo('protein');
    await play(director, 400, 2);
    expect(log.created).not.toContain('protein');
    expect(log.fatal).toEqual([]);
  });

  it('reports a fatal error once when every scene throws', async () => {
    const { director, log, broken } = setup(['protein', 'dna']);
    broken.add('protein').add('dna');
    director.start();
    await setImmediate();
    await setImmediate();
    expect(log.fatal).toHaveLength(1);
    expect(director.state().phase).toBe('failed');
  });

  it('rebuilds the current scene at the same time and seed', async () => {
    const { director, log } = setup();
    director.start('dna', 1234);
    await setImmediate();
    await play(director, 10);
    const before = director.current!;
    const { t } = before;
    director.rebuildCurrent();
    await setImmediate();
    director.rebuildCurrent();
    await setImmediate();
    director.advance(0);
    expect(director.current).not.toBe(before);
    expect(director.current).toMatchObject({ seed: 1234, t, presence: 1 });
    expect(log.created).toEqual(['dna', 'dna', 'dna']);
    expect(log.disposed).toEqual(['dna', 'dna']);
    expect(log.attached.size).toBe(1);
  });

  it('rebuilds a prebuilt scene too, so old settings never reach the screen', async () => {
    const { director, log } = setup();
    director.start('dna');
    await setImmediate();
    await play(director, 30);
    const { pending } = director.state();
    expect(log.created).toEqual(['dna', pending]);
    director.rebuildCurrent();
    await setImmediate();
    expect(director.state().pending).toBe(pending);
    expect(log.created.filter((id) => id === pending)).toHaveLength(2);
    expect(log.disposed).toEqual([pending]);
  });

  it('goes back to the scene played before, with its seed', async () => {
    const { director } = setup();
    director.start('protein', 5);
    await setImmediate();
    await play(director, 6);
    director.goTo('dna');
    await play(director, 7);
    director.goTo('cell');
    await play(director, 7);
    director.previous();
    director.previous();
    director.previous();
    await play(director, 7);
    expect(director.current).toMatchObject({ seed: 5, module: { id: 'protein' } });
    director.previous();
    expect(director.state().pending).toBeNull();
  });

  it('finishes a manual change while scene time is paused', async () => {
    const { director } = setup();
    director.start('protein');
    await setImmediate();
    await play(director, 6);
    director.goTo('dna');
    await setImmediate();
    for (let i = 0; i < 12; i++) director.advance(0, 0.5);
    expect(director.current).toMatchObject({ t: 0, presence: 1, module: { id: 'dna' } });
  });

  it('drops a prebuilt scene that was just disabled', async () => {
    const { director, log } = setup(['protein', 'dna', 'cell']);
    director.start('protein');
    await setImmediate();
    await play(director, 30);
    const { pending } = director.state();
    const other: SceneId = pending === 'dna' ? 'cell' : 'dna';
    director.setEnabled([other]);
    expect(log.disposed).toEqual([pending]);
    await play(director, 20);
    expect(director.current?.module.id).toBe(other);
  });

  it('releases everything on dispose, builds in flight included', async () => {
    const { director, log, options, gates } = setup();
    director.start('protein');
    await setImmediate();
    await play(director, 1);
    options.gated = true;
    director.goTo('dna');
    await setImmediate();
    director.dispose();
    gates[0]!.open();
    await setImmediate();
    expect(log.created.toSorted()).toEqual(log.disposed.toSorted());
    expect(log.attached.size).toBe(0);
    expect(log.bridges).toBe(0);
  });
});
