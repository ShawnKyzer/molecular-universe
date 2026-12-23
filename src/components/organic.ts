import {
  type BufferAttribute,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  FrontSide,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  Quaternion,
  type ShaderMaterial,
  Sphere,
  Vector3,
} from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createShaderMaterial, type Uniforms } from '../engine/materials';
import type { SceneContext } from '../types';
import { length, meshField, smin } from './isosurface';

export interface OrganicOptions {
  /** Colour where the blend channel of `aPaint` is 0. Instances multiply it with their tint. */
  color: Color;
  /** Colour where the blend channel is 1. */
  second?: Color;
  /** Colour of the grazing edge. */
  edge?: Color;
  /** Light trapped in folds, and emission of the glow channel. */
  glow?: Color;
  glowStrength?: number;
  /** 0 matt to 1 wet. */
  gloss?: number;
  /** 1 ignores the hue of the lamps for the second colour: warm matter would turn olive under cyan light. */
  neutral?: number;
  /** Bumps per world unit and their strength. */
  bump?: readonly [number, number];
  /** Below 1 the front looks through; the edge stays dense. */
  opacity?: number;
  vertexPars?: string;
  /**
   * Vertex code in shape space, before instancing. May change `p`, `n`, `place` (instance position),
   * `size` and `paint` (occlusion, blend, glow). `phase` is random per instance.
   */
  deform?: string;
  /** Fragment code that may change `base` and `n`; `vLocal`, `paint` and `ao` are set. */
  surface?: string;
  surfacePars?: string;
  /** Fragment code that may change `color` and `alpha` before fog. */
  finish?: string;
  uniforms?: Uniforms;
  /** Reads `aPlace`, `aTurn` and `aTint`; set by `createInstances`. */
  instanced?: boolean;
}

const BLACK = new Color(0, 0, 0);

/**
 * Soft living matter: light wraps around and enters it, folds keep a warm or cool glow, and a wet film
 * mirrors the studio. Geometry needs `aPaint` (occlusion, blend, glow, free).
 */
export function createOrganicMaterial(ctx: SceneContext, options: OrganicOptions): ShaderMaterial {
  const clear = options.opacity !== undefined && options.opacity < 1;
  return ctx.track.add(
    createShaderMaterial(ctx.uniforms, {
      side: FrontSide,
      transparent: clear,
      depthWrite: true,
      defines: {
        ...(options.instanced && { INSTANCED: '' }),
        ...(options.bump && { BUMP: '' }),
        ...(clear && { CLEAR: '' }),
      },
      uniforms: {
        uColor: { value: options.color },
        uSecond: { value: options.second ?? options.color },
        uEdge: { value: options.edge ?? options.color },
        uGlowTint: { value: options.glow ?? BLACK },
        uGlowStrength: { value: options.glowStrength ?? 0.5 },
        uNeutral: { value: options.neutral ?? 0 },
        uGloss: { value: options.gloss ?? 0.5 },
        uBump: { value: options.bump ?? [0, 0] },
        uOpacity: { value: options.opacity ?? 1 },
        ...options.uniforms,
      },
      vertexShader: /* glsl */ `
#include <mu_noise>
uniform float uTime;
uniform float uMotion;
attribute vec4 aPaint;
#ifdef INSTANCED
attribute vec4 aPlace;
attribute vec4 aTurn;
attribute vec4 aTint;
#endif
varying vec3 vMuPosition;
varying vec3 vLocal;
varying vec3 vNormalW;
varying vec3 vWorld;
varying vec3 vTint;
varying vec4 vPaint;
varying float vDepth;
vec3 mu_rotate(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
${options.vertexPars ?? ''}
void main() {
  vec3 p = position;
  vec3 n = normal;
  vec4 paint = aPaint;
  vec3 place = vec3(0.0);
  float size = 1.0;
  float phase = 0.0;
  vTint = vec3(1.0);
  #ifdef INSTANCED
  place = aPlace.xyz;
  size = aPlace.w;
  phase = aTint.w;
  vTint = aTint.rgb;
  #endif
${options.deform ?? ''}
  vLocal = p;
  #ifdef INSTANCED
  p = mu_rotate(aTurn, p) * size;
  n = mu_rotate(aTurn, n);
  #endif
  p += place;
  vPaint = paint;
  vec4 world = modelMatrix * vec4(p, 1.0);
  vec4 mv = viewMatrix * world;
  vWorld = world.xyz;
  vMuPosition = p * length(modelMatrix[0].xyz);
  vNormalW = mat3(modelMatrix) * n;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: /* glsl */ `
#include <mu_presence>
#include <mu_light>
#include <mu_studio>
uniform vec3 uColor;
uniform vec3 uSecond;
uniform vec3 uEdge;
uniform vec3 uGlowTint;
uniform float uGlowStrength;
uniform float uGloss;
uniform float uNeutral;
uniform vec2 uBump;
uniform float uOpacity;
uniform float uTime;
varying vec3 vLocal;
varying vec3 vNormalW;
varying vec3 vWorld;
varying vec3 vTint;
varying vec4 vPaint;
varying float vDepth;
${options.surfacePars ?? ''}
void main() {
  mu_presenceDiscard();
  vec3 n = normalize(vNormalW);
  vec3 v = normalize(cameraPosition - vWorld);
  vec4 paint = vPaint;
  vec3 base = mix(uColor, uSecond, clamp(paint.y, 0.0, 1.0)) * vTint;
  float grain = 0.0;
  #ifdef BUMP
  // Fades with distance before it can alias.
  float bumpFade = 1.0 - smoothstep(0.15, 0.5, length(fwidth(vLocal)) * uBump.x);
  vec4 g = mu_snoiseGrad(vLocal * uBump.x) * bumpFade;
  n = normalize(n - uBump.y * (g.xyz - n * dot(g.xyz, n)));
  grain = g.w;
  #endif
  float ao = clamp(paint.x, 0.0, 1.0);
${options.surface ?? ''}
  float ndv = clamp(dot(n, v), 0.0, 1.0);
  float open = ao * ao;
  vec3 lit = mu_wrapLight(n, 0.3);
  // Skylight of the cytosol from above keeps the shaded side alive.
  vec3 sky = (uFillColor * 0.2 + uRimColor * 0.06) * (0.6 + 0.4 * n.y);
  float plain = uNeutral * clamp(paint.y, 0.0, 1.0);
  lit = mix(lit, vec3(dot(lit, vec3(0.34))), plain);
  sky = mix(sky, vec3(dot(sky, vec3(0.34))), plain);
  vec3 color = base * (lit * mix(0.12, 1.0, open) + sky * ao) * (1.0 + 0.22 * grain);
  // Light that enters thin matter leaves it deeper in hue.
  float through = pow(clamp(dot(-v, uRimDir) * 0.5 + 0.5, 0.0, 1.0), 3.0);
  color += base * base * mix(uRimColor, vec3(0.6), plain) * through * 0.8 * ao;
  float rim = pow(1.0 - ndv, 3.0);
  color += uEdge * vTint * rim * (0.1 + 0.55 * open) * (0.3 + 0.7 * dot(lit, vec3(0.33)));
  color += uGlowTint * uGlowStrength * ((1.0 - ao) * (1.0 - ao) + paint.z * 1.6);
  float wet = 0.04 + 0.6 * pow(1.0 - ndv, 5.0);
  vec3 film = mu_studio(reflect(-v, n)) * wet * uEnv * 0.45 + mu_specular(n, v, mix(18.0, 110.0, uGloss)) * 0.28;
  color += film * uGloss * open;
  float alpha = 1.0;
  #ifdef CLEAR
  alpha = clamp(uOpacity + rim * 0.9 + dot(film, vec3(0.4)) + 0.1 * grain * uOpacity, 0.0, 1.0);
  #endif
${options.finish ?? ''}
  color = mu_applyFog(color, vDepth);
  gl_FragColor = vec4(color, alpha);
  mu_presenceGlow(gl_FragColor.rgb);
}`,
    }),
  );
}

/** Places of many copies of one shape, filled one by one. */
export class Places {
  readonly place: number[] = [];
  readonly turn: number[] = [];
  readonly tint: number[] = [];

  add(position: Vector3, size: number, turn: Quaternion, tint: Color, phase: number): void {
    this.place.push(position.x, position.y, position.z, size);
    this.turn.push(turn.x, turn.y, turn.z, turn.w);
    this.tint.push(tint.r, tint.g, tint.b, phase);
  }

  get count(): number {
    return this.place.length / 4;
  }
}

/** Instanced copies of `shape`. `margin` widens the culling sphere for motion in the shader. */
export function createInstances(
  ctx: SceneContext,
  shape: BufferGeometry,
  places: Places,
  options: Omit<OrganicOptions, 'instanced' | 'color'> & { color?: Color; margin?: number },
): Mesh<InstancedBufferGeometry, ShaderMaterial> {
  const geometry = ctx.track.add(new InstancedBufferGeometry());
  geometry.setIndex(shape.getIndex());
  for (const [name, attribute] of Object.entries(shape.attributes)) geometry.setAttribute(name, attribute);
  geometry.setAttribute('aPlace', new InstancedBufferAttribute(new Float32Array(places.place), 4));
  geometry.setAttribute('aTurn', new InstancedBufferAttribute(new Float32Array(places.turn), 4));
  geometry.setAttribute('aTint', new InstancedBufferAttribute(new Float32Array(places.tint), 4));
  geometry.instanceCount = places.count;
  shape.computeBoundingSphere();
  const own = shape.boundingSphere!;
  const low = new Vector3(Infinity, Infinity, Infinity);
  const high = new Vector3(-Infinity, -Infinity, -Infinity);
  const p = new Vector3();
  let largest = 0;
  for (let i = 0; i < places.place.length; i += 4) {
    p.fromArray(places.place, i);
    low.min(p);
    high.max(p);
    largest = Math.max(largest, places.place[i + 3]!);
  }
  const reach = (own.radius + own.center.length()) * largest + (options.margin ?? 0);
  geometry.boundingSphere = new Sphere(
    low.clone().add(high).multiplyScalar(0.5),
    low.distanceTo(high) / 2 + reach,
  );
  const material = createOrganicMaterial(ctx, {
    ...options,
    color: options.color ?? new Color(1, 1, 1),
    instanced: true,
  });
  return new Mesh(geometry, material);
}

/** Gives any geometry the paint channels the organic material reads. */
export function withPaint(
  geometry: BufferGeometry,
  paint?: (vertex: number, position: BufferAttribute, out: [number, number, number]) => void,
): BufferGeometry {
  const position = geometry.getAttribute('position') as BufferAttribute;
  const data = new Float32Array(position.count * 4);
  const out: [number, number, number] = [1, 0, 0];
  for (let i = 0; i < position.count; i++) {
    out[0] = 1;
    out[1] = out[2] = 0;
    paint?.(i, position, out);
    data.set(out, i * 4);
  }
  geometry.setAttribute('aPaint', new Float32BufferAttribute(data, 4));
  return geometry;
}

/** Smooth ball with shared vertices, radius 1. */
export function ball(ctx: SceneContext, detail: number): BufferGeometry {
  const source = new IcosahedronGeometry(1, detail);
  source.deleteAttribute('uv');
  source.deleteAttribute('normal');
  const merged = mergeVertices(source, 1e-4);
  merged.setAttribute('normal', merged.getAttribute('position').clone());
  return ctx.track.add(withPaint(merged));
}

export interface Lump {
  x: number;
  y: number;
  z: number;
  r: number;
  /** Blend channel of this part. */
  blend?: number;
}

/** Fuses balls into one protein-like body with real creases, unlike intersecting spheres. */
export function fuse(
  ctx: SceneContext,
  lumps: readonly Lump[],
  cell: number,
  soft = 0.35,
): Promise<BufferGeometry> {
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = min.clone().negate();
  const p = new Vector3();
  for (const { x, y, z, r } of lumps) {
    min.min(p.set(x, y, z).subScalar(r + cell * 2 + soft * 0.3));
    max.max(p.set(x, y, z).addScalar(r + cell * 2 + soft * 0.3));
  }
  const field = (x: number, y: number, z: number) => {
    let d = 1e3;
    for (const lump of lumps) d = smin(d, length(x - lump.x, y - lump.y, z - lump.z) - lump.r, soft);
    return d;
  };
  return meshField(ctx, {
    min,
    max,
    cell,
    field,
    occlusion: 0.9,
    paint(x, y, z, out) {
      let sum = 0;
      let weight = 0;
      for (const lump of lumps) {
        const w = Math.exp(-6 * (length(x - lump.x, y - lump.y, z - lump.z) - lump.r));
        sum += w * (lump.blend ?? 0);
        weight += w;
      }
      out[0] = sum / weight;
    },
  });
}

/** Random folded protein of about unit radius. */
export function foldedShape(ctx: SceneContext, lumps: number, cell = 0.13): Promise<BufferGeometry> {
  const { rng } = ctx;
  return fuse(
    ctx,
    Array.from({ length: lumps }, () => ({
      x: rng.gaussian() * 0.42,
      y: rng.gaussian() * 0.5,
      z: rng.gaussian() * 0.42,
      r: rng.range(0.24, 0.46),
      blend: rng.next(),
    })),
    cell,
    0.22,
  );
}

/** `n` points on a mesh, chosen by its vertices, xyz packed and transformed by the caller. */
export function pickVertices(geometry: BufferGeometry, n: number, next: () => number): Float32Array {
  const position = geometry.getAttribute('position');
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const at = Math.floor(next() * position.count);
    out[i * 3] = position.getX(at);
    out[i * 3 + 1] = position.getY(at);
    out[i * 3 + 2] = position.getZ(at);
  }
  return out;
}

export function randomTurn(next: () => number): Quaternion {
  return new Quaternion().setFromAxisAngle(
    new Vector3(next() - 0.5, next() - 0.5, next() - 0.5 + 1e-4).normalize(),
    next() * Math.PI * 2,
  );
}
