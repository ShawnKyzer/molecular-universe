import type { Color, Group, Vector3 } from 'three';
import type { AssetStore } from './data/assets';
import type { Rng } from './engine/rng';
import type { Track } from './engine/track';

export const SCENE_IDS = [
  'protein',
  'chemistry',
  'reactions',
  'dna',
  'stem-cells',
  'antibody',
  'cell',
  'drug',
  'neural',
  'atomic',
  'crystal',
  'atoms-to-life',
] as const;
export type SceneId = (typeof SCENE_IDS)[number];

export type TierName = 'low' | 'medium' | 'high' | 'ultra';

export interface QualityTier {
  name: TierName;
  /** Multiplier for particle and instance counts, before the user's density setting. */
  particles: number;
  dofTaps: number;
  raySteps: number;
  transmission: number;
  /** Shadow map size in pixels; 0 turns shadows off. */
  shadows: number;
}

export type PaletteName = 'signature' | 'arctic' | 'ember';
export type PaletteRole = 'background' | 'bond' | 'protein' | 'cell' | 'genetic' | 'reaction' | 'text';
export type Palette = Readonly<Record<PaletteRole, Color>>;

export interface CameraPose {
  position: Vector3;
  target: Vector3;
  /** Vertical field of view in degrees at 16:9. */
  fov: number;
  /** Distance from the camera to the plane in focus, in world units. */
  focus: number;
  /** Blur strength; 0 is pinhole, 1 is a macro lens. */
  aperture: number;
  /** How far portrait displays may pull the camera back: 1 for a subject seen from outside, 0 inside a space. */
  fit: number;
}

export interface LightPreset {
  key: Color;
  fill: Color;
  rim: Color;
  /** Direction from the subject towards the key light. */
  keyDir: Vector3;
  intensity: number;
  /** Environment (studio reflections) intensity. */
  env: number;
  fogDensity: number;
  /** Light shaft strength, 0 to 1. */
  shaft: number;
}

export interface SceneFrame {
  /** Scene time in seconds. Animation is a pure function of this and the seed. */
  t: number;
  /** 0 to 1 and back, one way per `seconds`. */
  beat: number;
  /** 1 when fully shown, 0 when dissolved. */
  presence: number;
  /** 1, or 0.35 in reduced motion. Scale amplitudes with it, never time. */
  motion: number;
}

/** Uniforms shared by every material of one scene; the director writes them before `update`. */
export interface SceneUniforms {
  uTime: { value: number };
  uPresence: { value: number };
  uMotion: { value: number };
}

export interface SceneContext {
  rng: Rng;
  quality: QualityTier;
  /** Length of this showing, one way of the beat; the settings may override the scene's own. */
  seconds: number;
  /** User particle density, 0.25 to 2. Multiply with `quality.particles`. */
  density: number;
  palette: Palette;
  assets: AssetStore;
  track: Track;
  uniforms: SceneUniforms;
  /** Hands the frame back when the current slice has used its time; await at least every 6 ms of work. */
  yield(): Promise<void>;
  signal: AbortSignal;
}

export interface LifeScene {
  root: Group;
  update(frame: SceneFrame): void;
  /** Camera pose at scene time `t`, for 16:9. The camera rig adapts it to other aspects. */
  pose(t: number, out: CameraPose): void;
  /** `n` world-space points on the visible subject, xyz packed, for the bridge particles. */
  surfacePoints(n: number): Float32Array;
  card(t: number): CardId;
  dispose(): void;
}

export interface SceneModule {
  id: SceneId;
  title: string;
  /** Natural length, 30 to 60. */
  seconds: number;
  lighting: LightPreset;
  /** The camera follows a path of its own, so the camera speed setting may scale its time. */
  freeCamera?: boolean;
  create(ctx: SceneContext): Promise<LifeScene>;
}

export const CARD_IDS = [
  'ubiquitin',
  'gfp',
  'haemoglobin',
  'caffeine',
  'aspirin',
  'paracetamol',
  'glucose',
  'dopamine',
  'serotonin',
  'atp',
  'cholesterol',
  'water',
  'vitamin-c',
  'alanine',
  'dna',
  'nucleosome',
  'stem-cell',
  'cell-division',
  'muscle-cell',
  'red-blood-cell',
  'igg',
  'trastuzumab',
  'imatinib',
  'mitochondrion',
  'cell',
  'tissue',
  'neuron',
  'orbital',
  'salt-crystal',
  'diamond',
  'paracetamol-crystal',
  'acid-base',
  'oxidation',
  'redox',
  'molecular-universe',
] as const;
export type CardId = (typeof CARD_IDS)[number];

export interface Card {
  id: CardId;
  title: string;
  subtitle?: string;
  /** Uses Unicode subscripts, for example C₈H₁₀N₄O₂. */
  formula?: string;
  /** Molecular mass in g/mol. */
  mass?: number;
  function?: string;
  discipline: string;
  scale?: string;
  fact: string;
  /** Last line of the overlay, for example `Computed 3D model · PubChem CID 2519`. */
  fidelity: string;
  /** URL of a page that supports the fact. */
  source: string;
}
