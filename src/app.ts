import { Group, Vector3 } from 'three';
import { AmbientSound } from './audio';
import { CARDS } from './data/cards';
import { PALETTES } from './data/palettes';
import { createPose, lerpPose } from './engine/camera-rig';
import { createSceneContext } from './engine/context';
import { Governor } from './engine/governor';
import { createLightPreset, lerpLights } from './engine/light-rig';
import { setPresenceEnabled } from './engine/materials';
import { TIERS } from './engine/quality';
import { Stage } from './engine/stage';
import { SCENES } from './scenes';
import { SettingsStore, type Settings } from './settings';
import { Bridge } from './show/bridge';
import { Director, type LiveScene } from './show/director';
import type { CameraPose, LifeScene, LightPreset, SceneId, TierName } from './types';
import { Input } from './ui/input';
import { TRANSITION_SECONDS, type BridgeStyle } from './show/transition';
import { Overlay } from './ui/overlay';
import { SettingsPanel } from './ui/settings-panel';

const BRIDGE_PARTICLES = 40_000;
const MAX_STEP = 0.05;
/** About 30 frames a second, to keep laptops cool. The slack picks a whole number of refreshes at 60 to 240 Hz. */
const MIN_FRAME_MS = 1000 / 30 - 4;
const SETTLE_SECONDS = 8;
/** Extra orbit in radians per second for each step of camera speed above 1. */
const ORBIT_RATE = 0.045;
const UP = new Vector3(0, 1, 0);

/** Wires renderer, show, interface and preferences together. */
export class App {
  #stage: Stage;
  #director: Director;
  #bridge: Bridge;
  #store: SettingsStore;
  #overlay: Overlay;
  #panel: SettingsPanel;
  #input: Input;
  #sound = new AmbientSound();
  #governor = new Governor();
  #tier: TierName;
  #paused = false;
  #lost = false;
  #frozen: boolean;
  #clock = 0;
  #orbit = 0;
  #last = performance.now();
  #gpuMs: number | null = null;
  #frameMs = 0;
  #reduced = matchMedia('(prefers-reduced-motion: reduce)');
  #poseA = createPose();
  #poseB = createPose();
  #pose = createPose();
  #lights = createLightPreset();
  #lightsA = createLightPreset();
  #lightsB = createLightPreset();
  /** Parent of each scene on stage; its heading is chosen when the scene arrives. */
  #mounts = new Map<LifeScene, Group>();
  #yaw = 0;
  #debugYaw = 0;
  #holdRotation = false;
  #bridgeStyle: BridgeStyle | null = null;
  #cleanup = new AbortController();

  constructor(root: HTMLElement, query: URLSearchParams) {
    const canvas = document.createElement('canvas');
    root.append(canvas);
    this.#store = new SettingsStore(localStorage);
    const settings = this.#store.value;
    const debug = query.has('debug');
    this.#frozen = debug && query.has('freeze');
    this.#holdRotation = debug && query.has('hold');
    const forced = debug ? (query.get('quality') as TierName | null) : null;
    this.#tier = forced ?? (settings.quality === 'auto' ? 'high' : settings.quality);
    if (debug) this.#debugYaw = Number(query.get('yaw') ?? 0);
    const palette = PALETTES[settings.palette];

    this.#stage = new Stage(canvas, palette, TIERS[this.#tier]);
    this.#stage.setEffectStrength(settings.bloom, settings.depthOfField);
    this.#bridge = new Bridge(palette);
    this.#stage.scene.add(this.#bridge.points);

    const { signal } = this.#cleanup;
    const resize = () => this.#stage.setSize(innerWidth, innerHeight);
    resize();
    addEventListener('resize', resize, { signal });
    addEventListener('pagehide', () => this.#store.flush(), { signal });
    canvas.addEventListener(
      'webglcontextlost',
      (event) => {
        event.preventDefault();
        this.#lost = true;
      },
      { signal },
    );
    canvas.addEventListener(
      'webglcontextrestored',
      () => {
        this.#lost = false;
        this.#stage.restore();
        this.#director.rebuildCurrent();
      },
      { signal },
    );

    this.#overlay = new Overlay(root);
    this.#overlay.setVisible(settings.showInfo && !query.has('clean'));
    this.#overlay.setLogo(settings.logo);
    this.#panel = new SettingsPanel({ parent: root, store: this.#store, scenes: SCENES });

    const seed = Number(query.get('seed') ?? Date.now() % 2 ** 32);
    this.#director = new Director({
      modules: SCENES,
      seed,
      enabled: settings.scenes,
      settings: {
        sceneSeconds: () => this.#forcedSeconds(query) ?? this.#store.value.sceneSeconds,
        autoRotate: () => this.#store.value.autoRotate && !this.#frozen && !this.#holdRotation,
        motion: () => (this.#reducedMotion ? 0.35 : 1),
      },
      host: {
        createContext: (sceneSeed, abort, seconds) =>
          createSceneContext({
            seed: sceneSeed,
            seconds,
            quality: TIERS[this.#tier],
            density: this.#store.value.particleDensity,
            palette: PALETTES[this.#store.value.palette],
            signal: abort,
          }),
        attach: (scene) => {
          const mount = new Group();
          mount.add(scene.root);
          // A rebuilt scene takes over the heading of the one it replaces.
          mount.rotation.y = this.#yaw;
          this.#mounts.set(scene, mount);
          this.#stage.scene.add(mount);
          if (!this.#director.transition) setPresenceEnabled(scene.root, false);
        },
        detach: (scene) => {
          this.#mounts.get(scene)?.removeFromParent();
          this.#mounts.delete(scene);
        },
        compile: (scene) => this.#stage.compile(scene.root),
        beginBridge: (from, to, style) => {
          this.#bridgeStyle = style;
          if (from) setPresenceEnabled(from.root, true);
          setPresenceEnabled(to.root, true);
          this.#align(to);
          const count = BRIDGE_PARTICLES * TIERS[this.#tier].particles * this.#store.value.particleDensity;
          const n = Math.round(this.#reducedMotion ? count * 0.35 : count);
          this.#bridge.begin(from && this.#surfaceOf(from, n), this.#surfaceOf(to, n), style);
        },
        endBridge: () => {
          this.#bridgeStyle = null;
          this.#bridge.end();
          const scene = this.#director.current?.scene;
          if (scene) setPresenceEnabled(scene.root, false);
        },
        onSceneChange: (module) => {
          this.#sound.sceneChanged(SCENES.indexOf(module));
          this.#showCard(false);
        },
        onFatal: (message) => this.#overlay.setError(message),
      },
    });

    const first = debug ? (query.get('scene') as SceneId | null) : null;
    this.#director.start(first ?? undefined, debug && query.has('seed') ? seed : undefined);
    if (debug && query.has('t')) this.#director.seek(Number(query.get('t')));

    this.#input = new Input({
      toggleFullscreen: () => void this.#toggleFullscreen(),
      togglePause: () => {
        this.#paused = !this.#paused;
      },
      next: () => this.#director.next(),
      previous: () => this.#director.previous(),
      random: () => this.#director.random(),
      toggleInfo: () => this.#toggleInformation(),
      toggleSettings: () => this.#panel.toggle(),
      toggleSound: () => this.#store.set({ sound: !this.#store.value.sound }),
      escape: () => void this.#escape(),
    });
    this.#input.enabled = window.desktop?.mode !== 'screensaver';
    if (query.has('settings') && this.#input.enabled) this.#panel.open();
    this.#sound.setVolume(settings.volume);
    this.#sound.setEnabled(settings.sound);
    this.#store.subscribe((next, changed) => this.#apply(next, changed));

    this.#stage.renderer.setAnimationLoop((now) => this.#tick(now));
    if (debug) this.#exposeHook();
  }

  get #reducedMotion(): boolean {
    const { reducedMotion } = this.#store.value;
    return reducedMotion === 'system' ? this.#reduced.matches : reducedMotion === 'on';
  }

  #forcedSeconds(query: URLSearchParams): number | null {
    return query.has('debug') && query.has('seconds') ? Number(query.get('seconds')) : null;
  }

  #tick(now: number): void {
    if (now - this.#last < MIN_FRAME_MS) return;
    this.#frameMs = now - this.#last;
    this.#last = now;
    if (this.#lost) return;
    const dt = Math.min(MAX_STEP, this.#frameMs / 1000);
    const scene = this.#frozen || this.#paused ? 0 : dt * this.#store.value.animationSpeed;
    // A frozen show finishes its transition at once, so tests see the settled scene.
    this.#director.advance(scene, this.#frozen ? 10 : dt);
    if (!this.#paused) this.#clock += dt;
    this.#draw(this.#frozen ? 0 : dt);

    const gpu = this.#stage.timer.poll();
    if (gpu !== null) this.#gpuMs = gpu;
    // Clocks ramp up and textures arrive in the first seconds of a scene; judging then would lower quality for good.
    const { current, transition } = this.#director;
    const settled = !this.#frozen && !transition && (current?.t ?? 0) > SETTLE_SECONDS;
    if (this.#store.value.quality === 'auto' && settled) {
      if (gpu === null && this.#stage.timer.supported) return;
      const change = this.#governor.sample(gpu, this.#frameMs, now);
      if (change) {
        // Particle counts follow with the next scene; rebuilding this one would show.
        this.#tier = change.tier;
        this.#stage.setQuality(TIERS[change.tier], change.scale);
      }
    }
  }

  #draw(dt: number): void {
    const { current, outgoing, transition } = this.#director;
    if (!current) {
      this.#stage.renderer.clear();
      this.#overlay.update(this.#last / 1000);
      return;
    }
    this.#orbit += (this.#store.value.cameraSpeed - 1) * ORBIT_RATE * (this.#paused ? 0 : dt);
    let pose = this.#pose;
    let lights = this.#lightsOf(current, this.#lights);
    let shadow = 1;
    this.#poseOf(current, pose);
    if (transition) {
      this.#bridge.update(transition.bridge, this.#clock);
      shadow = Math.abs(1 - 2 * transition.ease);
      if (outgoing) {
        this.#poseOf(outgoing, this.#poseA);
        pose = lerpPose(this.#poseA, this.#pose, transition.ease, this.#poseB);
        lights = lerpLights(this.#lightsOf(outgoing, this.#lightsA), lights, transition.ease, this.#lightsB);
      }
      // Bridge particles have no depth of their own, so a wide lens would smear them into fog.
      pose.aperture *= shadow;
    }
    this.#stage.render({
      pose,
      lights,
      time: this.#frozen ? current.t : this.#clock,
      dt,
      shadow,
      reducedMotion: this.#reducedMotion,
    });
    this.#showCard(true);
    this.#overlay.update(this.#last / 1000);
  }

  /** Camera speed scales free flights; around a choreographed subject it only changes the orbit. */
  #poseOf({ module, scene, t }: LiveScene, out: CameraPose): void {
    out.fit = 1;
    scene.pose(module.freeCamera ? t * this.#store.value.cameraSpeed : t, out);
    if (!module.freeCamera) out.position.sub(out.target).applyAxisAngle(UP, this.#orbit).add(out.target);
    const yaw = this.#mounts.get(scene)?.rotation.y ?? 0;
    out.position.applyAxisAngle(UP, yaw);
    out.target.applyAxisAngle(UP, yaw);
  }

  #lightsOf({ module, scene }: LiveScene, out: LightPreset): LightPreset {
    lerpLights(module.lighting, module.lighting, 0, out);
    out.keyDir.applyAxisAngle(UP, this.#mounts.get(scene)?.rotation.y ?? 0);
    return out;
  }

  /**
   * Turns the arriving scene, with its camera path and lights, so that its camera starts on the side where the
   * camera already is. The picture is the authored one; only the swing between two scenes disappears.
   */
  #align(to: LifeScene): void {
    const { current, outgoing } = this.#director;
    const mount = this.#mounts.get(to);
    if (!mount || !current) return;
    this.#yaw = this.#debugYaw;
    mount.rotation.y = this.#yaw;
    if (!outgoing) return;
    const heading = (live: LiveScene, ahead: number) => {
      this.#poseOf({ ...live, t: live.t + ahead }, this.#poseA);
      return Math.atan2(
        this.#poseA.position.x - this.#poseA.target.x,
        this.#poseA.position.z - this.#poseA.target.z,
      );
    };
    const middle = TRANSITION_SECONDS / 2;
    this.#yaw += heading(outgoing, middle) - heading(current, middle);
    mount.rotation.y = this.#yaw;
  }

  /** Surface points in the world, whether or not the scene builds them from its world matrices. */
  #surfaceOf(scene: LifeScene, n: number): Float32Array {
    const mount = this.#mounts.get(scene);
    const yaw = mount?.rotation.y ?? 0;
    if (mount) {
      mount.rotation.y = 0;
      mount.updateMatrixWorld(true);
    }
    const points = scene.surfacePoints(n);
    if (mount) mount.rotation.y = yaw;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    for (let i = 0; i < points.length; i += 3) {
      const x = points[i]!;
      const z = points[i + 2]!;
      points[i] = cos * x + sin * z;
      points[i + 2] = cos * z - sin * x;
    }
    return points;
  }

  #showCard(sameScene: boolean): void {
    const { current } = this.#director;
    if (current) this.#overlay.show(CARDS[current.scene.card(current.t)], sameScene);
  }

  #toggleInformation(): void {
    // A card that has faded by itself comes back first; the next press turns information off.
    if (this.#store.value.showInfo && !this.#overlay.showing) this.#overlay.setVisible(true);
    else this.#store.set({ showInfo: !this.#store.value.showInfo });
  }

  #apply(settings: Settings, changed: ReadonlySet<keyof Settings>): void {
    if (changed.has('scenes')) this.#director.setEnabled(settings.scenes);
    if (changed.has('bloom') || changed.has('depthOfField')) {
      this.#stage.setEffectStrength(settings.bloom, settings.depthOfField);
    }
    if (changed.has('showInfo')) this.#overlay.setVisible(settings.showInfo);
    if (changed.has('logo')) this.#overlay.setLogo(settings.logo);
    if (changed.has('volume')) this.#sound.setVolume(settings.volume);
    if (changed.has('sound')) this.#sound.setEnabled(settings.sound);
    if (changed.has('quality')) {
      this.#governor = new Governor();
      this.#tier = settings.quality === 'auto' ? 'high' : settings.quality;
      this.#stage.setQuality(TIERS[this.#tier], 1);
    }
    if (changed.has('palette')) {
      this.#stage.setPalette(PALETTES[settings.palette]);
      this.#bridge.setPalette(PALETTES[settings.palette]);
    }
    if (changed.has('quality') || changed.has('palette') || changed.has('particleDensity')) {
      this.#director.rebuildCurrent();
    }
  }

  async #toggleFullscreen(): Promise<void> {
    if (window.desktop) window.desktop.toggleFullscreen();
    else if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  }

  async #escape(): Promise<void> {
    if (this.#panel.isOpen) this.#panel.close();
    else if (document.fullscreenElement) await document.exitFullscreen();
    else if (window.desktop && fillsScreen()) window.desktop.toggleFullscreen();
  }

  #exposeHook(): void {
    const { renderer } = this.#stage;
    window.__mu = {
      goTo: (id: SceneId, seed?: number) => this.#director.goTo(id, seed),
      holdRotation: (hold: boolean) => {
        this.#holdRotation = hold;
      },
      seek: (t: number) => {
        this.#director.seek(t);
        this.#director.advance(0);
        this.#stage.rig.snap();
        this.#draw(0);
      },
      state: () => {
        const state = this.#director.state();
        const { current } = this.#director;
        return {
          ...state,
          bridgeStyle: this.#bridgeStyle,
          ready: state.phase === 'playing',
          seconds: current?.seconds ?? 0,
          paused: this.#paused,
          card: current?.scene.card(current.t) ?? null,
          camera: this.#stage.camera.position.toArray(),
        };
      },
      info: () => ({
        gpuMs: this.#gpuMs,
        frameMs: this.#frameMs,
        tier: this.#tier,
        calls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        programs: renderer.info.programs?.length ?? 0,
      }),
    };
  }

  dispose(): void {
    this.#stage.renderer.setAnimationLoop(null);
    this.#cleanup.abort();
    this.#store.flush();
    this.#director.dispose();
    this.#input.dispose();
    this.#panel.dispose();
    this.#overlay.dispose();
    this.#sound.dispose();
    this.#bridge.dispose();
    this.#stage.dispose();
  }
}

/** Electron reports no display mode for a fullscreen window. */
function fillsScreen(): boolean {
  return innerWidth >= screen.width && innerHeight >= screen.height;
}
