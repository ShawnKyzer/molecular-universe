import {
  type Group,
  HalfFloatType,
  NeutralToneMapping,
  Scene,
  Vector2,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { CameraPose, LightPreset, Palette, QualityTier } from '../types';
import { CameraRig } from './camera-rig';
import { nextTask } from './context';
import { DepthOfFieldPass } from './effects/depth-of-field';
import { GradePass } from './effects/grade';
import { StudioEnvironment } from './environment';
import { GpuTimer } from './gpu-timer';
import { LightRig } from './light-rig';
import { setPresenceEnabled } from './materials';
import { MAX_PIXELS } from './quality';
import { applyPaletteToShared, shared } from './shared';

const BLOOM_STRENGTH = 0.35;

export interface StageFrame {
  pose: CameraPose;
  lights: LightPreset;
  time: number;
  dt: number;
  /** Strength of cast shadows, 0 to 1. */
  shadow: number;
  reducedMotion: boolean;
}

/** Renderer, camera, lights and effects. Scenes only add groups to `scene`. */
export class Stage {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly rig = new CameraRig();
  readonly timer: GpuTimer;
  #lights: LightRig;
  #environment = new StudioEnvironment();
  #dof = new DepthOfFieldPass();
  #bloom = new UnrealBloomPass(new Vector2(256, 256), BLOOM_STRENGTH, 0.7, 0.9);
  #grade = new GradePass();
  /** Stands in for the renderer's internal target while compiling. */
  #compileTarget = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
  #palette: Palette;
  #tier: QualityTier;
  #scale = 1;
  #width = 1;
  #height = 1;
  #dofStrength = 1;

  constructor(canvas: HTMLCanvasElement, palette: Palette, tier: QualityTier) {
    this.renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      outputBufferType: HalfFloatType,
      powerPreference: 'high-performance',
    });
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.info.autoReset = false;
    this.timer = new GpuTimer(this.renderer.getContext() as WebGL2RenderingContext);
    this.#lights = new LightRig(this.scene);
    this.scene.add(this.#lights.root);
    this.#palette = palette;
    this.#tier = tier;
    this.renderer.setEffects([this.#dof, this.#bloom, this.#grade]);
    this.setPalette(palette);
    this.setQuality(tier, 1);
  }

  get camera() {
    return this.rig.camera;
  }

  setPalette(palette: Palette): void {
    this.#palette = palette;
    applyPaletteToShared(palette);
    this.#lights.setPalette(palette);
    this.#grade.setLift(palette.background);
    this.renderer.setClearColor(palette.background);
    this.scene.environment = this.#environment.build(this.renderer, palette);
  }

  setQuality(tier: QualityTier, scale: number): void {
    this.#tier = tier;
    this.#scale = scale;
    this.#dof.setTaps(this.#dofStrength > 0 ? tier.dofTaps : 0);
    this.renderer.transmissionResolutionScale = tier.transmission;
    this.#lights.setShadows(this.renderer, tier.shadows);
    this.setSize(this.#width, this.#height);
  }

  /** User strengths, 1 is the designed look. */
  setEffectStrength(bloom: number, depthOfField: number): void {
    this.#bloom.strength = BLOOM_STRENGTH * bloom;
    this.#bloom.enabled = bloom > 0;
    this.#dofStrength = depthOfField;
    this.#dof.setTaps(depthOfField > 0 ? this.#tier.dofTaps : 0);
  }

  setSize(width: number, height: number): void {
    this.#width = Math.max(1, width);
    this.#height = Math.max(1, height);
    const wanted = window.devicePixelRatio * this.#scale;
    const cap = Math.sqrt(MAX_PIXELS / (this.#width * this.#height));
    this.renderer.setPixelRatio(Math.min(wanted, cap));
    this.renderer.setSize(this.#width, this.#height);
    this.renderer.getDrawingBufferSize(shared.uResolution.value);
    this.rig.setAspect(this.#width / this.#height);
  }

  /** Compiles both dissolve variants of a group, so neither the entrance nor its end stalls a frame. */
  async compile(root: Group): Promise<void> {
    for (const enabled of [false, true]) {
      setPresenceEnabled(root, enabled);
      // Scenes are drawn into a linear target ahead of the effects. Without one bound, three would prepare
      // tone-mapped sRGB programs that are never used, and compile the real ones in the first frame.
      this.renderer.setRenderTarget(this.#compileTarget);
      const compiled = this.renderer.compileAsync(root, this.camera, this.scene);
      this.renderer.setRenderTarget(null);
      await compiled;
    }
    // three checks a program and reads its uniforms on first use, a few milliseconds each. Left to the first
    // frame of a scene, all of them together would stall it. Read live: other scenes may free programs meanwhile.
    const programs = this.renderer.info.programs!;
    for (let i = 0; i < programs.length; i++) {
      programs[i]!.getUniforms();
      await nextTask();
    }
  }

  render(frame: StageFrame): void {
    this.rig.update(frame.pose, frame.time, frame.dt, frame.reducedMotion);
    this.#lights.apply(frame.lights, frame.time, this.camera.position, frame.shadow);
    this.#dof.setLens(this.camera, this.rig.focus, this.rig.aperture * this.#dofStrength);
    this.#grade.setTime(frame.time);
    this.renderer.info.reset();
    this.timer.begin();
    this.renderer.render(this.scene, this.camera);
    this.timer.end();
  }

  /** Rebuilds what three cannot restore by itself after a lost context. */
  restore(): void {
    this.timer.reset();
    this.setPalette(this.#palette);
  }

  dispose(): void {
    this.#lights.dispose();
    this.#environment.dispose();
    this.#dof.dispose();
    this.#bloom.dispose();
    this.#grade.dispose();
    this.#compileTarget.dispose();
    this.renderer.dispose();
  }
}
