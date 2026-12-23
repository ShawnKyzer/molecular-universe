import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  FloatType,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  Points,
  RGBAFormat,
  type ShaderMaterial,
} from 'three';
import { scaled } from '../engine/context';
import { createShaderMaterial, type Uniforms } from '../engine/materials';
import type { SceneContext } from '../types';

/** Atom paths over the beat, sampled once so that the vertex shader can look into the past. */
export interface PathTexture {
  uniforms: Uniforms & { uAt: { value: number } };
  atoms: number;
}

const SAMPLES = 256;

export function createPaths(
  ctx: SceneContext,
  atoms: number,
  positions: (beat: number, out: Float32Array) => void,
): PathTexture {
  const texels = new Float32Array(SAMPLES * atoms * 4);
  const row = new Float32Array(atoms * 3);
  for (let i = 0; i < SAMPLES; i++) {
    positions(i / (SAMPLES - 1), row);
    for (let a = 0; a < atoms; a++) texels.set(row.subarray(a * 3, a * 3 + 3), (a * SAMPLES + i) * 4);
  }
  const texture = ctx.track.add(new DataTexture(texels, SAMPLES, atoms, RGBAFormat, FloatType));
  texture.needsUpdate = true;
  return {
    atoms,
    uniforms: { uPaths: { value: texture }, uAt: { value: 0 }, uSeconds: { value: ctx.seconds } },
  };
}

const PATHS = /* glsl */ `
#include <mu_noise>
uniform highp sampler2D uPaths;
uniform float uAt;
uniform float uSeconds;
uniform float uTime;
uniform float uMotion;
uniform float uPresence;
uniform vec2 uResolution;
vec3 mu_pathAt(float atom, float beat) {
  float x = clamp(beat, 0.0, 1.0) * ${(SAMPLES - 1).toFixed(1)};
  int i = int(min(x, ${(SAMPLES - 2).toFixed(1)}));
  int row = int(atom + 0.5);
  vec3 a = texelFetch(uPaths, ivec2(i, row), 0).xyz;
  vec3 b = texelFetch(uPaths, ivec2(i + 1, row), 0).xyz;
  return mix(a, b, x - float(i));
}
// Where the atom was at scene time t. The beat runs forth and back, and trails follow it both ways.
vec3 mu_past(float atom, float t) {
  return mu_pathAt(atom, 1.0 - abs(mod(max(t, 0.0) / uSeconds, 2.0) - 1.0));
}`;

/** Flat strip for camera-facing threads: x runs from 0 to 1 along it, y is -1 or 1 across. */
export function stripGeometry(steps: number): InstancedBufferGeometry {
  const strip = new Float32Array((steps + 1) * 6);
  const index: number[] = [];
  for (let i = 0; i <= steps; i++) {
    strip.set([i / steps, -1, 0, i / steps, 1, 0], i * 6);
    if (i < steps) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
  }
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(index);
  geometry.setAttribute('position', new BufferAttribute(strip, 3));
  return geometry;
}

/**
 * Centroid sampling matters: with multisampling a plain varying is extrapolated past the edge of a strip seen
 * edge-on, and one such pixel blooms over the whole frame. Vertex shaders must declare the pair the same way.
 */
export const STRIP_FRAGMENT = /* glsl */ `
centroid varying vec3 vColor;
centroid varying float vSide;
void main() {
  // Unlit parts must not write depth.
  if (dot(vColor, vec3(1.0)) < 0.01) discard;
  gl_FragColor = vec4(vColor * (1.0 - vSide * vSide), 1.0);
}`;

const SOFT_POINT = /* glsl */ `
varying vec3 vColor;
void main() {
  float a = 1.0 - smoothstep(0.0, 1.0, length(gl_PointCoord - 0.5) * 2.0);
  gl_FragColor = vec4(vColor * a * a, 1.0);
}`;

export interface TrailOptions {
  /** One colour per atom. */
  colors: readonly Color[];
  /** Seconds a trail reaches back. */
  length?: number;
  /** World units per unit of the paths, for widths. */
  scale: number;
}

/** Silk threads and fine dust behind every moving atom. An atom at rest has none. */
export function createTrails(
  ctx: SceneContext,
  paths: PathTexture,
  options: TrailOptions,
): [Mesh<InstancedBufferGeometry, ShaderMaterial>, Points<BufferGeometry, ShaderMaterial>] {
  const { rng, track } = ctx;
  const strands = 3;
  const count = paths.atoms * strands;
  const strand = new Float32Array(count * 4);
  const tint = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const atom = i % paths.atoms;
    strand.set([atom, rng.next(), rng.next(), i < paths.atoms ? 1 : 0.45], i * 4);
    options.colors[atom]!.toArray(tint, i * 3);
  }
  const uniforms: Uniforms = {
    ...paths.uniforms,
    uLength: { value: options.length ?? 9 },
    uScale: { value: options.scale },
  };
  const geometry = track.add(stripGeometry(56));
  geometry.setAttribute('aStrand', new InstancedBufferAttribute(strand, 4));
  geometry.setAttribute('aTint', new InstancedBufferAttribute(tint, 3));
  geometry.instanceCount = count;
  const threads = new Mesh(
    geometry,
    track.add(
      createShaderMaterial(ctx.uniforms, {
        transparent: true,
        // Written depth keeps the threads out of the backdrop's blur.
        depthWrite: true,
        blending: AdditiveBlending,
        side: DoubleSide,
        uniforms,
        vertexShader: /* glsl */ `
${PATHS}
uniform float uLength;
uniform float uScale;
attribute vec4 aStrand;
attribute vec3 aTint;
centroid varying vec3 vColor;
centroid varying float vSide;
vec3 place(float lag) {
  vec3 p = mu_past(aStrand.x, uAt - lag * uLength);
  // Strands part from each other as they age.
  float a = 6.2831853 * aStrand.y + lag * 3.0;
  p += vec3(cos(a), sin(a), sin(a + 1.7)) * (0.05 + 0.4 * lag) * smoothstep(0.0, 0.6, lag) * (1.2 - aStrand.w);
  return p;
}
void main() {
  float lag = position.x;
  vec4 a = modelViewMatrix * vec4(place(lag), 1.0);
  vec4 b = modelViewMatrix * vec4(place(lag + 0.02), 1.0);
  vec2 along = a.xy - b.xy;
  vec2 across = vec2(-along.y, along.x) / max(length(along), 1e-5);
  float pixel = -a.z * 2.0 / (projectionMatrix[1][1] * uResolution.y);
  float width = 0.085 * aStrand.w * (1.0 - lag);
  float drawn = max(width, pixel * 1.5);
  a.xy += across * position.y * drawn;
  gl_Position = projectionMatrix * a;
  vSide = position.y;
  float travelled = distance(mu_past(aStrand.x, uAt), mu_past(aStrand.x, uAt - uLength)) * uScale;
  float fade = pow(1.0 - lag, 1.5) * smoothstep(0.3, 2.5, travelled);
  vColor = aTint * fade * 1.5 * (width / drawn) * uPresence;
}`,
        fragmentShader: STRIP_FRAGMENT,
      }),
    ),
  );

  const grains = scaled(ctx, 420) * paths.atoms;
  const seed = new Float32Array(grains * 3);
  const grain = new Float32Array(grains * 2);
  const color = new Float32Array(grains * 3);
  for (let i = 0; i < grains; i++) {
    seed.set([rng.gaussian(), rng.gaussian(), rng.gaussian()], i * 3);
    grain.set([i % paths.atoms, rng.next()], i * 2);
    options.colors[i % paths.atoms]!.toArray(color, i * 3);
  }
  const cloud = track.add(new BufferGeometry());
  cloud.setAttribute('position', new BufferAttribute(seed, 3));
  cloud.setAttribute('aGrain', new BufferAttribute(grain, 2));
  cloud.setAttribute('aTint', new BufferAttribute(color, 3));
  const dust = new Points(
    cloud,
    track.add(
      createShaderMaterial(ctx.uniforms, {
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms,
        vertexShader: /* glsl */ `
${PATHS}
uniform float uLength;
uniform float uScale;
attribute vec2 aGrain;
attribute vec3 aTint;
varying vec3 vColor;
void main() {
  // Each grain is dropped at a fixed scene time, ages in place, and is then dropped anew.
  float life = uLength;
  float age = fract(uAt / life + aGrain.y);
  float dropped = uAt - age * life;
  vec3 p = mu_past(aGrain.x, dropped);
  float speed = distance(p, mu_past(aGrain.x, dropped - 0.4)) * uScale / 0.4;
  p += position * (0.12 + 0.5 * age) + mu_curl(p * 0.3 + uTime * 0.04) * age * 0.8;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float depth = -mv.z;
  gl_Position = projectionMatrix * mv;
  float world = 0.05 + 0.11 * fract(aGrain.y * 91.7) * fract(aGrain.y * 37.3);
  float pixels = world * projectionMatrix[1][1] * uResolution.y * 0.5 / max(depth, 0.1);
  gl_PointSize = clamp(pixels, 2.0, 40.0);
  float shown = smoothstep(0.0, 0.08, age) * (1.0 - smoothstep(0.2, 1.0, age)) * smoothstep(0.1, 0.8, speed);
  vColor = aTint * shown * min(1.0, pixels * pixels / 4.0) * 0.8 * uPresence;
}`,
        fragmentShader: SOFT_POINT,
      }),
    ),
  );
  for (const [i, mesh] of [threads, dust].entries()) {
    mesh.frustumCulled = false;
    mesh.renderOrder = 45 + i;
  }
  return [threads, dust];
}

/** Electrons on their way: a spindle of golden threads from donor to acceptor, with light running along them. */
export function createElectronFlow(
  ctx: SceneContext,
  paths: PathTexture,
  pairs: readonly (readonly [number, number])[],
  color: Color,
): { mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>; strength: { value: number } } {
  const { rng, track } = ctx;
  const count = 18 * pairs.length;
  const pair = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) pair.set([...pairs[i % pairs.length]!, rng.next(), rng.next()], i * 4);
  const geometry = track.add(stripGeometry(48));
  geometry.setAttribute('aPair', new InstancedBufferAttribute(pair, 4));
  geometry.instanceCount = count;
  const strength = { value: 0 };
  const mesh = new Mesh(
    geometry,
    track.add(
      createShaderMaterial(ctx.uniforms, {
        transparent: true,
        depthWrite: true,
        blending: AdditiveBlending,
        side: DoubleSide,
        uniforms: { ...paths.uniforms, uStrength: strength, uColor: { value: color } },
        vertexShader: /* glsl */ `
${PATHS}
uniform float uStrength;
uniform vec3 uColor;
attribute vec4 aPair;
centroid varying vec3 vColor;
centroid varying float vSide;
vec3 place(float k) {
  vec3 a = mu_past(aPair.x, uAt);
  vec3 b = mu_past(aPair.y, uAt);
  vec3 axis = normalize(b - a + vec3(1e-4));
  vec3 u = normalize(cross(axis, vec3(0.13, 0.31, 0.94)));
  vec3 w = cross(axis, u);
  float angle = 6.2831853 * aPair.z + k * 2.6 + uTime * 0.12;
  float reach = (0.25 + 0.75 * aPair.w) * sin(3.14159265 * clamp(k, 0.0, 1.0)) * length(b - a) * 0.3;
  return mix(a, b, k) + (u * cos(angle) + w * sin(angle)) * reach;
}
void main() {
  float k = position.x;
  vec4 a = modelViewMatrix * vec4(place(k), 1.0);
  vec4 b = modelViewMatrix * vec4(place(k + 0.02), 1.0);
  vec2 along = b.xy - a.xy;
  vec2 across = vec2(-along.y, along.x) / max(length(along), 1e-5);
  float pixel = -a.z * 2.0 / (projectionMatrix[1][1] * uResolution.y);
  float width = 0.034;
  float drawn = max(width, pixel * 1.5);
  a.xy += across * position.y * drawn;
  gl_Position = projectionMatrix * a;
  vSide = position.y;
  // A soft pulse travels to the acceptor on every thread, each in its own time.
  float d = fract(k - uTime * 0.28 - aPair.z * 7.0);
  float pulse = d * d * d;
  float ends = smoothstep(0.0, 0.2, k) * (1.0 - smoothstep(0.8, 1.0, k));
  vColor = uColor * (0.07 + 1.5 * pulse) * ends * (width / drawn) * uStrength * uPresence;
}`,
        fragmentShader: STRIP_FRAGMENT,
      }),
    ),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = 47;
  return { mesh, strength };
}

export interface LightWave {
  mesh: Mesh<IcosahedronGeometry, ShaderMaterial>;
  /** Radius in world units, and strength 0 to 1. */
  set(radius: number, strength: number): void;
}

/** Thin shell of light that swells from the reaction, seen mostly at its rim like a soap film. */
export function createLightWave(ctx: SceneContext, inner: Color, outer: Color): LightWave {
  const uniforms = {
    uRadius: { value: 1 },
    uStrength: { value: 0 },
    uInner: { value: inner },
    uOuter: { value: outer },
  };
  const mesh = new Mesh(
    ctx.track.add(new IcosahedronGeometry(1, 40)),
    ctx.track.add(
      createShaderMaterial(ctx.uniforms, {
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms,
        vertexShader: /* glsl */ `
#include <mu_noise>
uniform float uRadius;
uniform float uTime;
varying vec3 vNormalV;
varying vec3 vView;
varying vec3 vLocal;
void main() {
  vec4 wave = mu_snoiseGrad(position * 2.2 + uTime * 0.15);
  vec3 p = position * uRadius * (1.0 + 0.02 * wave.w);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vView = -mv.xyz;
  vNormalV = normalMatrix * normalize(position - 0.045 * (wave.xyz - position * dot(position, wave.xyz)));
  vLocal = position;
  gl_Position = projectionMatrix * mv;
}`,
        fragmentShader: /* glsl */ `
#include <mu_noise>
uniform float uStrength;
uniform float uPresence;
uniform float uTime;
uniform vec3 uInner;
uniform vec3 uOuter;
varying vec3 vNormalV;
varying vec3 vView;
varying vec3 vLocal;
void main() {
  float ndv = clamp(dot(normalize(vNormalV), normalize(vView)), 0.0, 1.0);
  float edge = 1.0 - ndv;
  float film = pow(edge, 9.0) + 0.05 * edge * edge;
  // Fades out again at the very silhouette, so the shell has no hard outline.
  film *= smoothstep(0.0, 0.12, ndv);
  float veil = 0.6 + 0.4 * mu_snoise(vLocal * 3.0 - uTime * 0.12);
  vec3 tint = mix(uInner, uOuter, smoothstep(0.7, 0.92, edge));
  gl_FragColor = vec4(tint * film * veil * uStrength * uPresence, 1.0);
}`,
      }),
    ),
  );
  mesh.frustumCulled = false;
  mesh.renderOrder = 48;
  mesh.visible = false;
  return {
    mesh,
    set(radius, strength) {
      uniforms.uRadius.value = radius;
      uniforms.uStrength.value = strength;
      mesh.visible = strength > 0.001;
    },
  };
}
