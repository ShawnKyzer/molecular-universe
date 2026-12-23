import {
  BufferAttribute,
  BufferGeometry,
  type Color,
  DataTexture,
  FloatType,
  Mesh,
  MeshPhysicalMaterial,
  RGBAFormat,
  Vector3,
} from 'three';
import type { Baked } from '../data/format';
import { createDepthMaterial, type MaterialPatch, patchMaterial } from '../engine/materials';
import type { Rng } from '../engine/rng';
import type { SceneContext } from '../types';
import { field } from './fields';

export interface RibbonOptions {
  /** World units per ångström. */
  scale?: number;
  /** `1ubq-unfold` keyframes; without them `unfold` has no effect. */
  frames?: Baked;
  /** Colours the chain runs through, in order. */
  gradient?: readonly [Color, Color, Color];
  /** Only these chain numbers. */
  chains?: readonly number[];
  segments?: number;
}

const SIDES = 14;
const COIL = 0.38;
/** Half width and half thickness in ångström. */
const HELIX = [1.35, 0.24] as const;
const SHEET = [1.2, 0.22] as const;
const ARROW = 1.85;

export interface RibbonGeometryData {
  /** x: residue parameter, y: section angle, z: position along the chain 0..1. */
  param: Float32Array;
  /** Half width, half thickness, squareness. */
  section: Float32Array;
  /** First and last residue of the segment. */
  range: Float32Array;
  index: Uint32Array;
}

/** Contiguous chain pieces as inclusive residue ranges. */
export function chainSegments(protein: Baked, chains?: readonly number[]): [number, number][] {
  const chain = field(protein, 'chain');
  const breaks = new Set((protein.meta.chainBreaks as number[] | undefined) ?? []);
  const segments: [number, number][] = [];
  let start = 0;
  for (let i = 1; i <= chain.length; i++) {
    if (i < chain.length && chain[i] === chain[i - 1] && !breaks.has(i)) continue;
    if (i - start >= 4 && (!chains || chains.includes(chain[start]!))) segments.push([start, i - 1]);
    start = i;
  }
  return segments;
}

/** Strip mesh in (residue, angle) space; the vertex shader puts it on the backbone. */
export function buildRibbon(
  protein: Baked,
  segments: readonly [number, number][],
  steps: number,
): RibbonGeometryData {
  const ss = field(protein, 'ss');
  let rings = 0;
  for (const [a, b] of segments) rings += (b - a) * steps + 1;
  const vertices = rings * (SIDES + 1);
  const param = new Float32Array(vertices * 3);
  const section = new Float32Array(vertices * 3);
  const range = new Float32Array(vertices * 2);
  const index = new Uint32Array((rings - segments.length) * SIDES * 6);
  let v = 0;
  let k = 0;
  for (const [first, last] of segments) {
    const count = (last - first) * steps;
    for (let r = 0; r <= count; r++) {
      const s = first + r / steps;
      const [w, h, square] = sectionAt(ss, s, first, last);
      for (let side = 0; side <= SIDES; side++, v++) {
        param.set([s, (side / SIDES) * Math.PI * 2, (s - first) / (last - first)], v * 3);
        section.set([w, h, square], v * 3);
        range.set([first, last], v * 2);
        if (r < count && side < SIDES) {
          const row = SIDES + 1;
          index.set([v, v + 1, v + row, v + 1, v + row + 1, v + row], k);
          k += 6;
        }
      }
    }
  }
  return { param, section, range, index };
}

function shapeOf(code: number): readonly [number, number, number] {
  if (code === 1) return [HELIX[0], HELIX[1], 1];
  if (code === 2) return [SHEET[0], SHEET[1], 1];
  return [COIL, COIL, 0];
}

function sectionAt(ss: ArrayLike<number>, s: number, first: number, last: number): [number, number, number] {
  const code = (i: number) => (i < first || i > last ? 0 : ss[i]!);
  const near = Math.min(last, Math.floor(s + 0.5));
  // Arrowhead over the last residue and a half of a strand.
  if (code(near) === 2) {
    let end = near;
    while (code(end + 1) === 2) end++;
    const left = end + 0.5 - s;
    if (left < 1.5) return [Math.max(COIL * 0.8, (ARROW * left) / 1.5), SHEET[1], 1];
  }
  const cap = Math.min(1, Math.min(s - first, last - s) * 2.5);
  const i = Math.floor(s);
  const f = s - i;
  const e = smooth(Math.min(1, Math.max(0, (f - 0.25) * 2)));
  const a = shapeOf(code(i));
  // Coming out of an arrowhead the coil starts at once.
  const b = shapeOf(code(i + 1));
  const from = code(i) === 2 && code(i + 1) !== 2 ? shapeOf(0) : a;
  const round = Math.sqrt(Math.max(0, 1 - (1 - cap) ** 2));
  return [
    (from[0] + (b[0] - from[0]) * e) * round,
    (from[1] + (b[1] - from[1]) * e) * round,
    from[2] + (b[2] - from[2]) * e,
  ];
}

function smooth(x: number): number {
  return x * x * (3 - 2 * x);
}

/** Protein backbone as a flowing ribbon that can unfold along baked keyframes. */
export class Ribbon {
  readonly mesh: Mesh<BufferGeometry, MeshPhysicalMaterial>;
  readonly material: MeshPhysicalMaterial;
  #ca: Float32Array;
  #segments: [number, number][];
  #scale: number;
  #uniforms = {
    uChain: { value: null as DataTexture | null },
    uGuide: { value: null as DataTexture | null },
    uFrame: { value: 0 },
    uGradientA: { value: null as Color | null },
    uGradientB: { value: null as Color | null },
    uGradientC: { value: null as Color | null },
    uShow: { value: 1 },
    uSelfLight: { value: 0.12 },
  };
  #frames: number;

  constructor(ctx: SceneContext, protein: Baked, options: RibbonOptions = {}) {
    const { track, uniforms, palette } = ctx;
    this.#segments = chainSegments(protein, options.chains);
    const data = buildRibbon(protein, this.#segments, options.segments ?? 10);
    const native = field(protein, 'ca') as Float32Array;
    const source = options.frames ?? protein;
    const count = native.length / 3;
    this.#frames = options.frames ? field(source, 'ca').length / native.length : 1;
    this.#ca = native;
    this.#scale = options.scale ?? 1;

    const ss = field(protein, 'ss');
    this.#uniforms.uChain.value = track.add(
      residueTexture(field(source, 'ca') as Float32Array, count, this.#frames, ss, this.#segments, false),
    );
    this.#uniforms.uGuide.value = track.add(
      residueTexture(field(source, 'normal') as Float32Array, count, this.#frames, ss, this.#segments, true),
    );
    const [a, b, c] = options.gradient ?? [palette.protein, palette.bond, palette.genetic];
    this.#uniforms.uGradientA.value = a;
    this.#uniforms.uGradientB.value = b;
    this.#uniforms.uGradientC.value = c;

    const geometry = track.add(new BufferGeometry());
    // three needs `position` and `normal`; the shader overwrites both.
    geometry.setAttribute('position', new BufferAttribute(data.param, 3));
    geometry.setAttribute('normal', new BufferAttribute(data.section, 3));
    geometry.setAttribute('aRange', new BufferAttribute(data.range, 2));
    geometry.setIndex(new BufferAttribute(data.index, 1));

    const patch: MaterialPatch = {
      key: 'ribbon',
      uniforms: this.#uniforms,
      vertexPars: `
uniform highp sampler2D uChain;
uniform highp sampler2D uGuide;
uniform float uFrame;
attribute vec2 aRange;
varying float vAlong;
vec3 mu_fetch(highp sampler2D map, float i) {
  int x = int(clamp(i, aRange.x, aRange.y) + 0.5);
  int f = int(uFrame);
  int g = min(f + 1, textureSize(map, 0).y - 1);
  return mix(texelFetch(map, ivec2(x, f), 0).xyz, texelFetch(map, ivec2(x, g), 0).xyz, fract(uFrame));
}`,
      deform: `
float s = position.x;
float i = min(floor(s), aRange.y - 1.0);
float f = s - i;
vec3 p1 = mu_fetch(uChain, i);
vec3 p2 = mu_fetch(uChain, i + 1.0);
vec3 p0 = i > aRange.x ? mu_fetch(uChain, i - 1.0) : 2.0 * p1 - p2;
vec3 p3 = i + 1.0 < aRange.y ? mu_fetch(uChain, i + 2.0) : 2.0 * p2 - p1;
vec3 c0 = 2.0 * p1;
vec3 c1 = p2 - p0;
vec3 c2 = 2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3;
vec3 c3 = 3.0 * (p1 - p2) + p3 - p0;
vec3 center = 0.5 * (c0 + f * (c1 + f * (c2 + f * c3)));
vec3 tangent = normalize(c1 + f * (2.0 * c2 + f * 3.0 * c3));
vec3 guide = mix(mu_fetch(uGuide, i), mu_fetch(uGuide, i + 1.0), smoothstep(0.0, 1.0, f));
vec3 wide = guide - tangent * dot(guide, tangent);
wide = length(wide) > 1e-3 ? normalize(wide) : normalize(cross(tangent, vec3(0.0, 1.0, 0.0)));
vec3 thin = cross(tangent, wide);
// The ribbon relaxes into a round coil while it unfolds.
float coil = smoothstep(0.0, 9.0, uFrame);
vec3 shape = mix(normal, vec3(${COIL}, ${COIL}, 0.0) * smoothstep(0.0, 0.3, normal.y * 2.0), coil * 0.9);
vec2 ring = vec2(cos(position.y), sin(position.y));
vec2 square = sign(ring) * pow(abs(ring), vec2(mix(1.0, 0.55, shape.z)));
p = center + wide * square.x * shape.x + thin * square.y * shape.y;
n = normalize(wide * ring.x / max(shape.x, 0.02) + thin * ring.y / max(shape.y, 0.02));
vAlong = position.z;`,
      fragmentPars: `
uniform vec3 uGradientA;
uniform vec3 uGradientB;
uniform vec3 uGradientC;
uniform float uShow;
uniform float uSelfLight;
varying float vAlong;
vec3 mu_flow(float x) {
  x = fract(x) * 3.0;
  vec3 c = mix(uGradientA, uGradientB, smoothstep(0.0, 1.0, x));
  c = mix(c, uGradientC, smoothstep(1.0, 2.0, x));
  return mix(c, uGradientA, smoothstep(2.0, 3.0, x));
}`,
      fragmentColor: `
if (vAlong > uShow) discard;
diffuseColor.rgb = mu_flow(vAlong - uTime * 0.05);`,
      fragmentEmissive: `
float muFacing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
totalEmissiveRadiance += diffuseColor.rgb * (uSelfLight + 0.55 * pow(1.0 - muFacing, 3.0));`,
    };
    this.material = track.add(
      patchMaterial(
        new MeshPhysicalMaterial({
          roughness: 0.38,
          clearcoat: 0.7,
          clearcoatRoughness: 0.22,
          // Light passes through a thin ribbon, so its back is not black.
          sheen: 0.4,
          sheenRoughness: 0.5,
          sheenColor: palette.bond,
        }),
        uniforms,
        patch,
      ),
    );
    this.mesh = new Mesh(geometry, this.material);
    this.mesh.scale.setScalar(this.#scale);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.customDepthMaterial = track.add(createDepthMaterial(uniforms, patch));
  }

  /** 0 native, 1 fully extended. */
  set unfold(value: number) {
    this.#uniforms.uFrame.value = Math.min(1, Math.max(0, value)) * (this.#frames - 1);
  }

  /** Draws the chain up to this fraction of its length. */
  set drawn(value: number) {
    this.#uniforms.uShow.value = value;
  }

  set selfLight(value: number) {
    this.#uniforms.uSelfLight.value = value;
  }

  /** Points near the native backbone in the parent's space. */
  surfacePoints(n: number, rng: Rng): Float32Array {
    const out = new Float32Array(n * 3);
    const p = new Vector3();
    this.mesh.updateMatrix();
    for (let i = 0; i < n; i++) {
      const [first, last] = rng.pick(this.#segments);
      const r = first + rng.int(last - first);
      const f = rng.next();
      for (const axis of [0, 1, 2]) {
        const a = this.#ca[r * 3 + axis]!;
        p.setComponent(axis, a + (this.#ca[r * 3 + 3 + axis]! - a) * f + rng.range(-0.6, 0.6));
      }
      p.applyMatrix4(this.mesh.matrix).toArray(out, i * 3);
    }
    return out;
  }
}

/** One row per keyframe. Strands are smoothed: their raw zigzag would ripple the ribbon. */
function residueTexture(
  source: Float32Array,
  count: number,
  frames: number,
  ss: ArrayLike<number>,
  segments: readonly [number, number][],
  unit: boolean,
): DataTexture {
  const texels = new Float32Array(count * frames * 4);
  const v = new Vector3();
  for (let f = 0; f < frames; f++) {
    for (const [first, last] of segments) {
      for (let i = first; i <= last; i++) {
        const at = (f * count + i) * 3;
        const inner = i > first && i < last;
        const strand = inner && ss[i] === 2;
        for (let axis = 0; axis < 3; axis++) {
          const here = source[at + axis]!;
          const value = strand ? here * 0.5 + (source[at - 3 + axis]! + source[at + 3 + axis]!) * 0.25 : here;
          v.setComponent(axis, value);
        }
        if (unit) v.normalize();
        v.toArray(texels, (f * count + i) * 4);
      }
    }
  }
  const texture = new DataTexture(texels, count, frames, RGBAFormat, FloatType);
  texture.needsUpdate = true;
  return texture;
}

export function createRibbon(ctx: SceneContext, protein: Baked, options?: RibbonOptions): Ribbon {
  return new Ribbon(ctx, protein, options);
}
