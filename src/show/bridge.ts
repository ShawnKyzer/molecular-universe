import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  Points,
  ShaderMaterial,
} from 'three';
import '../engine/materials';
import { Rng } from '../engine/rng';
import { shared } from '../engine/shared';
import type { Palette } from '../types';
import type { BridgeStyle } from './transition';

const MAX_COUNT = 40_000 * 1.5 * 2;

/** Particles that carry the surface of one scene over to the next. Allocated once for the whole show. */
export class Bridge {
  readonly points: Points<BufferGeometry, ShaderMaterial>;
  #from: BufferAttribute;
  #to: BufferAttribute;
  #uniforms = {
    ...shared,
    uProgress: { value: 0 },
    uTime: { value: 0 },
    uStyle: { value: 0 },
    uColorA: { value: new Color() },
    uColorB: { value: new Color() },
  };

  constructor(palette: Palette) {
    const rng = new Rng(20);
    const seeds = new Float32Array(MAX_COUNT * 4);
    for (let i = 0; i < seeds.length; i++) seeds[i] = rng.next();
    const geometry = new BufferGeometry();
    this.#from = new BufferAttribute(new Float32Array(MAX_COUNT * 3), 3);
    this.#to = new BufferAttribute(new Float32Array(MAX_COUNT * 3), 3);
    this.#from.setUsage(DynamicDrawUsage);
    this.#to.setUsage(DynamicDrawUsage);
    geometry.setAttribute('position', this.#from);
    geometry.setAttribute('aTo', this.#to);
    geometry.setAttribute('aSeed', new BufferAttribute(seeds, 4));
    const material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    });
    material.uniforms = this.#uniforms;
    this.points = new Points(geometry, material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 60;
    this.points.visible = false;
    this.setPalette(palette);
  }

  setPalette(palette: Palette): void {
    this.#uniforms.uColorA.value.copy(palette.bond);
    this.#uniforms.uColorB.value.copy(palette.protein).lerp(palette.text, 0.35);
  }

  /** Point sets in world space, equally long. Without `from` the particles gather out of the dark. */
  begin(from: Float32Array | null, to: Float32Array, style: BridgeStyle): void {
    const size = Math.min(MAX_COUNT * 3, to.length);
    this.#to.array.set(to.length > size ? to.subarray(0, size) : to);
    if (from) this.#from.array.set(from.length > size ? from.subarray(0, size) : from);
    else for (let i = 0; i < size; i++) this.#from.array[i] = to[i]! * 2.6;
    for (const attribute of [this.#from, this.#to]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, size);
      attribute.needsUpdate = true;
    }
    this.points.geometry.setDrawRange(0, size / 3);
    this.#uniforms.uStyle.value = style === 'dissolve' ? 0 : style === 'helix' ? 1 : 2;
    this.points.visible = true;
  }

  update(progress: number, time: number): void {
    this.#uniforms.uProgress.value = progress;
    this.#uniforms.uTime.value = time;
  }

  end(): void {
    this.points.visible = false;
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}

const VERTEX = /* glsl */ `
#include <mu_noise>
uniform float uProgress;
uniform float uTime;
uniform float uStyle;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec2 uResolution;
attribute vec3 aTo;
attribute vec4 aSeed;
varying vec3 vColor;
void main() {
  float k = clamp((uProgress - aSeed.x * 0.4) / 0.6, 0.0, 1.0);
  float e = k * k * (3.0 - 2.0 * k);
  float arc = sin(e * 3.14159265);
  vec3 a = position;
  vec3 b = aTo;
  vec3 p = mix(a, b, e);
  if (uStyle > 1.5) {
    // Scale plunge: the old field grows past the camera while the new one arrives from far below its size.
    p = mix(a * exp(e * 2.079), b * exp((e - 1.0) * 2.079), smoothstep(0.25, 0.8, e));
  } else if (uStyle > 0.5) {
    // Helical stream around the vertical axis.
    float turn = arc * (2.4 + aSeed.y * 1.4);
    float c = cos(turn);
    float s = sin(turn);
    p.xz = mat2(c, s, -s, c) * p.xz;
    float strand = floor(aSeed.z * 2.0) * 3.14159265 + p.y * 0.32 + turn;
    p = mix(p, vec3(cos(strand) * 6.0, p.y * 1.5, sin(strand) * 6.0), arc * arc * 0.75);
  }
  p += mu_curl(p * 0.07 + aSeed.w * 0.4 + uTime * 0.03) * arc * (1.1 + 1.6 * aSeed.y);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float depth = -mv.z;
  gl_Position = projectionMatrix * mv;
  float world = mix(0.05, 0.15, aSeed.w * aSeed.w * aSeed.w);
  float pixels = world * projectionMatrix[1][1] * uResolution.y * 0.5 / max(depth, 0.1);
  gl_PointSize = clamp(pixels, 1.5, 40.0);
  // Bound integrated light as a stream passes the lens, independently of display resolution.
  float relativeSize = pixels / uResolution.y;
  float energy = min(1.0, pixels * pixels / 2.25) / (1.0 + 62500.0 * relativeSize * relativeSize);
  float life = smoothstep(0.0, 0.16, k) * (1.0 - smoothstep(0.82, 1.0, k));
  float near = smoothstep(1.5, 8.0, depth);
  vColor = mix(uColorA, uColorB, aSeed.z) * life * energy * near * 0.65;
}`;

const FRAGMENT = /* glsl */ `
varying vec3 vColor;
void main() {
  float a = 1.0 - smoothstep(0.0, 1.0, length(gl_PointCoord - 0.5) * 2.0);
  gl_FragColor = vec4(vColor * a, 1.0);
}`;
