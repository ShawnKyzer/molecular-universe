import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshPhysicalMaterial,
  Points,
  type ShaderMaterial,
  Vector3,
  Vector4,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { scaled } from '../engine/context';
import { createShaderMaterial, patchMaterial } from '../engine/materials';
import type { SceneContext } from '../types';

/** Drift of a free particle: steady flow plus curl noise, wrapped into a box. A closed form of time. */
const FLOW = /* glsl */ `
uniform vec3 uBox;
uniform vec3 uFlow;
uniform float uSwirl;
uniform vec4 uWave;
float mu_waveFront(vec3 p) {
  float d = (length(p) - uWave.x) / uWave.y;
  return exp(-d * d);
}
vec3 mu_drift(vec3 seed, float phase) {
  vec3 p = seed * uBox + uFlow * uTime * (0.6 + 0.8 * phase);
  p += mu_curl(p * 0.06 + uTime * 0.012) * uSwirl;
  // The wrap is hidden by fading near the walls.
  return mod(p + uBox * 0.5, uBox) - uBox * 0.5;
}
float mu_wall(vec3 p) {
  vec3 e = abs(p) / (uBox * 0.5);
  return 1.0 - smoothstep(0.82, 1.0, max(e.x, max(e.y, e.z)));
}`;

/** Spherical wave around the origin that lifts particles as it passes: radius, width, push, extra light. */
export type Wave = { value: Vector4 };
const STILL: Wave = { value: new Vector4(0, 1, 0, 0) };

export interface ParticleOptions {
  count: number;
  /** Full box size in world units, centred on the object. */
  box: Vector3;
  colors: readonly Color[];
  /** World-unit diameter range. */
  size?: readonly [number, number];
  brightness?: number;
  flow?: Vector3;
  swirl?: number;
  wave?: Wave;
}

/** Fine glowing dust. Additive, soft, and faded by distance; it never flickers. */
export function createParticles(
  ctx: SceneContext,
  options: ParticleOptions,
): Points<BufferGeometry, ShaderMaterial> {
  const { rng, track } = ctx;
  const count = scaled(ctx, options.count);
  const [small, large] = options.size ?? [0.04, 0.16];
  const seed = new Float32Array(count * 3);
  const look = new Float32Array(count * 2);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    seed.set([rng.next() - 0.5, rng.next() - 0.5, rng.next() - 0.5], i * 3);
    // Few large, many small.
    look.set([small + (large - small) * rng.next() ** 4, rng.next()], i * 2);
    rng.pick(options.colors).toArray(colors, i * 3);
  }
  const geometry = track.add(new BufferGeometry());
  geometry.setAttribute('position', new BufferAttribute(seed, 3));
  geometry.setAttribute('aLook', new BufferAttribute(look, 2));
  geometry.setAttribute('aColor', new BufferAttribute(colors, 3));
  const material = track.add(
    createShaderMaterial(ctx.uniforms, {
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: {
        uBox: { value: options.box },
        uFlow: { value: options.flow ?? new Vector3(0.12, 0.2, 0.05) },
        uSwirl: { value: options.swirl ?? 1.6 },
        uBright: { value: options.brightness ?? 1 },
        uWave: options.wave ?? STILL,
      },
      vertexShader: /* glsl */ `
#include <mu_noise>
uniform float uTime;
uniform float uPresence;
uniform float uFogDensity;
uniform float uBright;
uniform vec2 uResolution;
attribute vec2 aLook;
attribute vec3 aColor;
varying vec3 vColor;
${FLOW}
void main() {
  vec3 p = mu_drift(position, aLook.y);
  float front = mu_waveFront(p);
  p += p / max(length(p), 1e-3) * front * uWave.z;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float depth = -mv.z;
  gl_Position = projectionMatrix * mv;
  float pixels = aLook.x * projectionMatrix[1][1] * uResolution.y * 0.5 / max(depth, 0.1);
  // Below two pixels a point keeps its size and loses light, so it does not shimmer.
  float size = clamp(pixels, 2.0, 90.0);
  gl_PointSize = size;
  float energy = min(1.0, pixels * pixels / 4.0) * min(1.0, 900.0 / (size * size));
  float fog = exp(-uFogDensity * depth * uFogDensity * depth);
  float near = smoothstep(1.0, 6.0, depth);
  float pulse = 0.75 + 0.25 * sin(uTime * (0.3 + 0.5 * aLook.y) + aLook.y * 40.0);
  vColor = aColor * uBright * energy * fog * near * pulse * mu_wall(p) * uPresence * (1.0 + front * uWave.w);
}`,
      fragmentShader: /* glsl */ `
varying vec3 vColor;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = 1.0 - smoothstep(0.0, 1.0, d);
  gl_FragColor = vec4(vColor * a * a, 1.0);
}`,
    }),
  );
  const points = new Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 40;
  return points;
}

export interface DrifterOptions {
  count: number;
  box: Vector3;
  size?: readonly [number, number];
  flow?: Vector3;
  swirl?: number;
  /** Keeps a sphere around the origin free. */
  clear?: number;
  material?: MeshPhysicalMaterial;
  /** One colour per instance, picked at random; multiplied with vertex colours if the geometry has them. */
  colors?: readonly Color[];
  spin?: number;
  wave?: Wave;
}

/** Instances of a small solid shape that tumble through the fluid: ions, waters, distant proteins. */
export function createDrifters(
  ctx: SceneContext,
  shape: BufferGeometry,
  options: DrifterOptions,
): Mesh<InstancedBufferGeometry, MeshPhysicalMaterial> {
  const { rng, track } = ctx;
  const count = scaled(ctx, options.count);
  const [small, large] = options.size ?? [0.8, 1.2];
  const seed = new Float32Array(count * 4);
  const spin = new Float32Array(count * 4);
  const tint = new Float32Array(count * 3);
  const white = new Color(1, 1, 1);
  for (let i = 0; i < count; i++) {
    seed.set([rng.next() - 0.5, rng.next() - 0.5, rng.next() - 0.5, rng.range(small, large)], i * 4);
    const z = rng.range(-1, 1);
    const a = rng.range(0, Math.PI * 2);
    const r = Math.sqrt(1 - z * z);
    spin.set([r * Math.cos(a), r * Math.sin(a), z, rng.next()], i * 4);
    (options.colors ? rng.pick(options.colors) : white).toArray(tint, i * 3);
  }
  const geometry = track.add(new InstancedBufferGeometry());
  geometry.setIndex(shape.getIndex());
  for (const [name, attribute] of Object.entries(shape.attributes)) geometry.setAttribute(name, attribute);
  geometry.setAttribute('aSeed', new InstancedBufferAttribute(seed, 4));
  geometry.setAttribute('aSpin', new InstancedBufferAttribute(spin, 4));
  geometry.setAttribute('aTint', new InstancedBufferAttribute(tint, 3));
  geometry.instanceCount = count;
  const base = options.material ?? new MeshPhysicalMaterial({ roughness: 0.35, clearcoat: 0.4 });
  base.vertexColors = shape.hasAttribute('color');
  const material = track.add(
    patchMaterial(base, ctx.uniforms, {
      key: 'drifter',
      uniforms: {
        uBox: { value: options.box },
        uFlow: { value: options.flow ?? new Vector3(0.1, 0.16, 0.04) },
        uSwirl: { value: options.swirl ?? 1.4 },
        uClear: { value: options.clear ?? 0 },
        uSpin: { value: options.spin ?? 0.25 },
        uWave: options.wave ?? STILL,
      },
      vertexPars: `
#include <mu_noise>
attribute vec4 aSeed;
attribute vec4 aSpin;
attribute vec3 aTint;
uniform float uClear;
uniform float uSpin;
varying vec3 vTint;
${FLOW}
vec3 mu_turn(vec3 v, vec3 axis, float angle) {
  float c = cos(angle);
  return v * c + cross(axis, v) * sin(angle) + axis * dot(axis, v) * (1.0 - c);
}`,
      deform: `
vec3 c = mu_drift(aSeed.xyz, aSpin.w);
float far = length(c);
c *= 1.0 + uClear * exp(-far / max(uClear, 1e-3)) / max(far, 0.5);
c += c / max(length(c), 1e-3) * mu_waveFront(c) * uWave.z;
// A body that reaches the lens would fill the frame, so it shrinks away first.
float close = smoothstep(7.0, 17.0, distance((modelMatrix * vec4(c, 1.0)).xyz, cameraPosition));
float angle = uTime * uSpin * (0.5 + aSpin.w) + aSpin.w * 40.0;
// Shrinks to nothing at the walls, so the wrap cannot pop.
p = c + mu_turn(p, aSpin.xyz, angle) * aSeed.w * mu_wall(c) * close;
n = mu_turn(n, aSpin.xyz, angle);
vTint = aTint;`,
      fragmentPars: 'varying vec3 vTint;',
      fragmentColor: 'diffuseColor.rgb *= vTint;',
      fragmentEmissive: `
float muEdge = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.5);
totalEmissiveRadiance += diffuseColor.rgb * (0.06 + 0.6 * muEdge);`,
    }),
  );
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

/** Space-filling shape with vertex colours, for drifters: water by default. Coordinates in ångström. */
export function blobShape(
  ctx: SceneContext,
  atoms: readonly { x: number; y: number; z: number; r: number; color: string }[] = WATER,
  detail = 3,
): BufferGeometry {
  const color = new Color();
  const parts = atoms.map((atom) => {
    const part = new IcosahedronGeometry(atom.r, detail);
    part.translate(atom.x, atom.y, atom.z);
    part.deleteAttribute('uv');
    const count = part.getAttribute('position').count;
    const colors = new Float32Array(count * 3);
    color.set(atom.color);
    for (let i = 0; i < count; i++) color.toArray(colors, i * 3);
    part.setAttribute('color', new BufferAttribute(colors, 3));
    return part;
  });
  return ctx.track.add(mergeGeometries(parts));
}

/** H–O–H angle 104.5°, O–H 0.957 Å. */
const WATER = [
  { x: 0, y: 0, z: 0, r: 1.1, color: '#FF5A4F' },
  { x: 0.757, y: 0.586, z: 0, r: 0.75, color: '#E8F4FF' },
  { x: -0.757, y: 0.586, z: 0, r: 0.75, color: '#E8F4FF' },
];
