import { pingpong } from '../engine/ease';
import { Rng } from '../engine/rng';
import type { LifeScene, SceneContext, SceneFrame, SceneId, SceneModule } from '../types';
import { History, Shuffle } from './shuffle';
import {
  BRIDGE_STYLES,
  TRANSITION_SECONDS,
  transitionAt,
  type BridgeStyle,
  type TransitionPhase,
} from './transition';

/** The next scene starts building this long before the current one ends. */
const PREBUILD_SECONDS = 12;

/** What the director needs from the renderer side. */
export interface DirectorHost {
  /** A fresh context with its own `Track`. `signal` aborts when the scene is no longer wanted. */
  createContext(seed: number, signal: AbortSignal, seconds: number): SceneContext;
  attach(scene: LifeScene): void;
  detach(scene: LifeScene): void;
  /** Prepares shaders of a scene that is not attached yet. */
  compile(scene: LifeScene): Promise<void>;
  beginBridge(from: LifeScene | null, to: LifeScene, style: BridgeStyle): void;
  endBridge(): void;
  onSceneChange?(module: SceneModule): void;
  /** No scene can be shown. */
  onFatal(message: string): void;
}

/** Read whenever needed, so changes apply without telling the director. */
export interface DirectorSettings {
  /** Length for every scene, or null for natural lengths. A scene keeps the length it started with. */
  sceneSeconds(): number | null;
  autoRotate(): boolean;
  /** 1, or 0.35 in reduced motion. */
  motion(): number;
}

export interface DirectorOptions {
  modules: readonly SceneModule[];
  host: DirectorHost;
  settings: DirectorSettings;
  seed: number;
  /** Scenes in rotation; all modules by default. */
  enabled?: readonly SceneId[];
}

/** A scene on screen. */
export interface LiveScene {
  readonly module: SceneModule;
  readonly scene: LifeScene;
  readonly ctx: SceneContext;
  readonly seed: number;
  /** Length in seconds, one way of the beat. */
  readonly seconds: number;
  t: number;
  presence: number;
}

export interface DirectorState {
  phase: 'loading' | 'playing' | 'transitioning' | 'failed';
  scene: SceneId | null;
  seed: number | null;
  t: number;
  beat: number;
  outgoing: SceneId | null;
  /** The scene being built or waiting for its turn. */
  pending: SceneId | null;
  /** Seconds into the transition, or null outside one. */
  transition: number | null;
}

interface Build {
  readonly module: SceneModule;
  readonly seed: number;
  readonly seconds: number;
  readonly controller: AbortController;
  /** Steps back in the history, or 0 for a new scene. */
  readonly steps: number;
  /** Scene time to start from. */
  t: number;
  /** False for a prebuilt scene that waits for the current one to end. */
  wanted: boolean;
  /** Set once the scene is built and compiled. */
  ready: LiveScene | null;
}

/** Decides which scene is on screen, builds the next one and runs transitions. */
export class Director {
  #modules: ReadonlyMap<SceneId, SceneModule>;
  #host: DirectorHost;
  #settings: DirectorSettings;
  #rng: Rng;
  #shuffle: Shuffle;
  #history = new History();
  #enabled: readonly SceneId[];
  /** Scenes that threw while building; left out until the page reloads. */
  #broken = new Set<SceneId>();

  #current: LiveScene | null = null;
  #outgoing: LiveScene | null = null;
  #pending: Build | null = null;
  /** Replaces the current scene with a fresh copy of itself. */
  #rebuild: Build | null = null;
  /** Seconds into the transition, or null outside one. */
  #elapsed: number | null = null;
  #failed = false;
  #phase: TransitionPhase = transitionAt(0);
  #frame: SceneFrame = { t: 0, beat: 0, presence: 0, motion: 1 };

  constructor({ modules, host, settings, seed, enabled }: DirectorOptions) {
    this.#modules = new Map(modules.map((module) => [module.id, module]));
    this.#host = host;
    this.#settings = settings;
    this.#rng = new Rng(seed);
    this.#enabled = enabled ?? modules.map((module) => module.id);
    this.#shuffle = new Shuffle(this.#available(), this.#rng.fork());
  }

  get current(): LiveScene | null {
    return this.#current;
  }

  /** The scene that dissolves during a transition. */
  get outgoing(): LiveScene | null {
    return this.#outgoing;
  }

  /** Progress of the running transition, or null. The object is reused between frames. */
  get transition(): Readonly<TransitionPhase> | null {
    return this.#elapsed === null ? null : this.#phase;
  }

  /** Begins the show. Without `firstId`, or if that scene is not available, the first one is random. */
  start(firstId?: SceneId, seed: number = this.#newSeed()): void {
    const module = firstId === undefined ? undefined : this.#playable(firstId);
    if (module) this.#request(module, seed, true);
    else this.#requestDraw(true, seed);
  }

  /** Goes on to the next scene. Calling it again before that scene appears skips it. */
  next(): void {
    if (this.#pending && !this.#pending.wanted) this.#pending.wanted = true;
    else this.#requestDraw(true);
  }

  /** Goes back to the scene played before. Calling it again goes back further. */
  previous(): void {
    for (let steps = (this.#pending?.steps ?? 0) + 1; ; steps++) {
      const entry = this.#history.back(steps);
      if (!entry) return;
      const module = this.#playable(entry.id);
      if (!module) continue;
      this.#request(module, entry.seed, true, steps);
      return;
    }
  }

  /** Goes to any other enabled scene, whether or not it was shown recently. */
  random(): void {
    const others = this.#available().filter((id) => id !== this.#current?.module.id);
    const module = others.length > 0 ? this.#playable(this.#rng.pick(others)) : undefined;
    if (module) this.#request(module, this.#newSeed(), true);
  }

  /** Goes to a scene, enabled or not. Unknown scenes and scenes that failed to build are ignored. */
  goTo(id: SceneId, seed: number = this.#newSeed()): void {
    const module = this.#playable(id);
    if (module) this.#request(module, seed, true);
  }

  /** Moves scene time; before the first scene appears, sets where it starts. */
  seek(t: number): void {
    if (this.#current) this.#current.t = t;
    else if (this.#pending) this.#pending.t = t;
  }

  /**
   * Builds the current scene again with the same seed and swaps it in at the same time, after a restored
   * context or a change of density, quality or palette. A scene waiting for its turn is rebuilt too.
   */
  rebuildCurrent(): void {
    const pending = this.#pending;
    if (pending) {
      this.#request(pending.module, pending.seed, pending.wanted, pending.steps, pending.t);
    }
    if (!this.#current) return;
    this.#abandon(this.#rebuild);
    const { module, seed, seconds } = this.#current;
    this.#rebuild = this.#build(module, seed, seconds, true, 0, this.#current.t);
  }

  /** Sets the scenes in rotation. The current scene stays until it ends. */
  setEnabled(ids: readonly SceneId[]): void {
    this.#enabled = [...ids];
    this.#shuffle.setItems(this.#available());
    if (this.#pending && !this.#pending.wanted && !ids.includes(this.#pending.module.id))
      this.#cancelPending();
    if (!this.#current && !this.#pending) this.#requestDraw(true);
  }

  /**
   * Runs one frame.
   * @param dt Scene seconds to move, with speed applied; 0 while paused. Rotation follows scene time.
   * @param showDt Seconds for the transition. Pass real time so it keeps its length at any speed.
   */
  advance(dt: number, showDt: number = dt): void {
    if (this.#outgoing) this.#outgoing.t += dt;
    if (this.#current) this.#current.t += dt;

    if (this.#elapsed !== null) {
      this.#elapsed += showDt;
      if (this.#elapsed >= TRANSITION_SECONDS) this.#endTransition();
    }

    const { current } = this;
    if (current && dt > 0 && this.#settings.autoRotate()) {
      if (!this.#pending && current.t >= current.seconds - PREBUILD_SECONDS) this.#requestDraw(false);
      if (this.#pending && current.t >= current.seconds) this.#pending.wanted = true;
    }

    if (this.#rebuild?.ready) this.#swapCurrent(this.#rebuild.ready);
    if (this.#elapsed === null && this.#pending?.wanted && this.#pending.ready) {
      this.#beginTransition(this.#pending, this.#pending.ready);
    }

    if (this.#elapsed !== null) {
      transitionAt(this.#elapsed, this.#phase);
      if (this.#outgoing) this.#outgoing.presence = this.#phase.outgoing;
      if (this.#current) this.#current.presence = this.#phase.incoming;
    }
    if (this.#outgoing) this.#update(this.#outgoing);
    if (this.#current) this.#update(this.#current);
  }

  state(): DirectorState {
    const { current } = this;
    let phase: DirectorState['phase'] = 'playing';
    if (this.#elapsed !== null) phase = 'transitioning';
    else if (!current) phase = this.#failed ? 'failed' : 'loading';
    return {
      phase,
      scene: current?.module.id ?? null,
      seed: current?.seed ?? null,
      t: current?.t ?? 0,
      beat: current ? pingpong(current.t / current.seconds) : 0,
      outgoing: this.#outgoing?.module.id ?? null,
      pending: this.#pending?.module.id ?? null,
      transition: this.#elapsed,
    };
  }

  dispose(): void {
    this.#cancelPending();
    this.#abandon(this.#rebuild);
    this.#rebuild = null;
    if (this.#elapsed !== null) this.#endTransition();
    if (this.#current) this.#retire(this.#current);
    this.#current = null;
  }

  #available(): SceneId[] {
    return this.#enabled.filter((id) => this.#playable(id));
  }

  #playable(id: SceneId): SceneModule | undefined {
    return this.#broken.has(id) ? undefined : this.#modules.get(id);
  }

  #newSeed(): number {
    return this.#rng.int(2 ** 32);
  }

  #requestDraw(wanted: boolean, seed: number = this.#newSeed()): void {
    const id = this.#shuffle.next();
    const module = id === null ? undefined : this.#playable(id);
    if (module) this.#request(module, seed, wanted);
    else if (!this.#current) {
      this.#failed = true;
      this.#host.onFatal('No scene could be started.');
    }
  }

  /** Makes this the pending scene; whatever was pending is given up. */
  #request(module: SceneModule, seed: number, wanted: boolean, steps = 0, t = 0): void {
    this.#cancelPending();
    this.#failed = false;
    const seconds = this.#settings.sceneSeconds() ?? module.seconds;
    this.#pending = this.#build(module, seed, seconds, wanted, steps, t);
  }

  #cancelPending(): void {
    this.#abandon(this.#pending);
    this.#pending = null;
  }

  /** A build still running cleans up after itself once it settles, so nothing is released under it. */
  #abandon(build: Build | null): void {
    if (!build) return;
    build.controller.abort();
    if (build.ready) release(build.ready.scene, build.ready.ctx);
  }

  #build(
    module: SceneModule,
    seed: number,
    seconds: number,
    wanted: boolean,
    steps: number,
    t: number,
  ): Build {
    const controller = new AbortController();
    const build: Build = { module, seed, seconds, controller, steps, t, wanted, ready: null };
    void this.#run(build);
    return build;
  }

  async #run(build: Build): Promise<void> {
    const { module, seed, seconds, controller } = build;
    const { signal } = controller;
    let ctx: SceneContext | null = null;
    let scene: LifeScene | null = null;
    let failure: { error: unknown } | null = null;
    try {
      // Lets the caller store the build first, and costs nothing when a key is pressed repeatedly.
      await Promise.resolve();
      if (signal.aborted) return;
      ctx = this.#host.createContext(seed, signal, seconds);
      scene = await module.create(ctx);
      if (!signal.aborted) {
        const live: LiveScene = { module, scene, ctx, seed, seconds, t: build.t, presence: 0 };
        // Puts the scene in the state it will first be seen in, so the right shaders are compiled.
        this.#update(live);
        await this.#host.compile(scene);
        if (!signal.aborted) {
          live.t = build.t;
          build.ready = live;
          return;
        }
      }
    } catch (error) {
      // An aborted build may throw just because it was aborted.
      if (!signal.aborted) failure = { error };
    }
    release(scene, ctx);
    if (failure) this.#fail(build, failure.error);
  }

  #fail(build: Build, error: unknown): void {
    console.error(`Scene "${build.module.id}" failed to build and is left out`, error);
    this.#broken.add(build.module.id);
    this.#shuffle.setItems(this.#available());
    if (build === this.#rebuild) {
      this.#rebuild = null;
      return;
    }
    this.#pending = null;
    this.#requestDraw(build.wanted);
  }

  #beginTransition(build: Build, next: LiveScene): void {
    const from = this.#current;
    this.#pending = null;
    this.#abandon(this.#rebuild);
    this.#rebuild = null;
    if (build.steps > 0) this.#history.drop(build.steps);
    else if (from) this.#history.push({ id: from.module.id, seed: from.seed });
    this.#shuffle.played(next.module.id);

    this.#outgoing = from;
    this.#current = next;
    this.#elapsed = 0;
    this.#host.attach(next.scene);
    this.#host.beginBridge(from?.scene ?? null, next.scene, new Rng(next.seed).pick(BRIDGE_STYLES));
    this.#host.onSceneChange?.(next.module);
  }

  #endTransition(): void {
    this.#elapsed = null;
    this.#host.endBridge();
    if (this.#outgoing) this.#retire(this.#outgoing);
    this.#outgoing = null;
    if (this.#current) this.#current.presence = 1;
  }

  #swapCurrent(next: LiveScene): void {
    this.#rebuild = null;
    const old = this.#current;
    if (old) {
      next.t = old.t;
      next.presence = old.presence;
      this.#retire(old);
    }
    this.#host.attach(next.scene);
    this.#current = next;
  }

  #retire(live: LiveScene): void {
    this.#host.detach(live.scene);
    release(live.scene, live.ctx);
  }

  #update(live: LiveScene): void {
    const { ctx, t, presence } = live;
    const motion = this.#settings.motion();
    ctx.uniforms.uTime.value = t;
    ctx.uniforms.uPresence.value = presence;
    ctx.uniforms.uMotion.value = motion;
    this.#frame.t = t;
    this.#frame.beat = pingpong(t / live.seconds);
    this.#frame.presence = presence;
    this.#frame.motion = motion;
    live.scene.update(this.#frame);
  }
}

function release(scene: LifeScene | null, ctx: SceneContext | null): void {
  scene?.dispose();
  ctx?.track.disposeAll();
}
