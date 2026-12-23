import {
  AdditiveBlending,
  type BufferGeometry,
  type Color,
  InstancedBufferAttribute,
  Mesh,
  PlaneGeometry,
  type ShaderMaterial,
  Vector3,
} from 'three';
import { scaled } from '../engine/context';
import { createShaderMaterial } from '../engine/materials';
import type { SceneContext } from '../types';
import { instancedFrom } from './living-cell';

/**
 * A distant culture of cells: soft discs with a lit rim and a nucleus, drifting far behind the subject.
 * They write no depth, so the lens blurs them as part of the background.
 */
export function createFarCells(
  ctx: SceneContext,
  options: { count: number; colors: readonly Color[]; nucleus: Color; flow: Vector3 },
): Mesh<BufferGeometry, ShaderMaterial> {
  const { rng, track } = ctx;
  const count = scaled(ctx, options.count);
  const seat = new Float32Array(count * 4);
  const tint = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    seat.set([rng.next() - 0.5, rng.next() - 0.5, rng.next() - 0.5, 2 + 6 * rng.next() ** 2], i * 4);
    const color = rng.pick(options.colors);
    tint.set([color.r, color.g, color.b, rng.next()], i * 4);
  }
  const geometry = track.add(instancedFrom(track.add(new PlaneGeometry(2, 2)), count));
  geometry.setAttribute('aSeat', new InstancedBufferAttribute(seat, 4));
  geometry.setAttribute('aTint', new InstancedBufferAttribute(tint, 4));
  const material = track.add(
    createShaderMaterial(ctx.uniforms, {
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: {
        uBox: { value: new Vector3(230, 100, 90) },
        uFlow: { value: options.flow },
        uNucleus: { value: options.nucleus },
      },
      vertexShader: /* glsl */ `
#include <mu_noise>
uniform float uTime;
uniform float uMotion;
uniform float uPresence;
uniform float uFogDensity;
uniform vec3 uBox;
uniform vec3 uFlow;
attribute vec4 aSeat;
attribute vec4 aTint;
varying vec2 vAt;
varying vec4 vTint;
varying float vLight;
void main() {
  vec3 c = aSeat.xyz * uBox + uFlow * uTime * (0.6 + 0.8 * aTint.w);
  c = mod(c + uBox * 0.5, uBox) - uBox * 0.5;
  vec3 wall = 1.0 - smoothstep(0.75, 1.0, abs(c) / (uBox * 0.5));
  c.z -= 78.0;
  c += 1.5 * uMotion * sin(uTime * 0.05 + aSeat.yzx * 30.0);
  vec4 mv = modelViewMatrix * vec4(c, 1.0);
  mv.xy += position.xy * aSeat.w * 1.15;
  float depth = -mv.z;
  vLight = wall.x * wall.y * wall.z * uPresence * exp(-pow(uFogDensity * depth, 2.0));
  vAt = position.xy * 1.15;
  vTint = aTint;
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: /* glsl */ `
#include <mu_noise>
uniform vec3 uNucleus;
uniform vec3 uRimDir;
varying vec2 vAt;
varying vec4 vTint;
varying float vLight;
void main() {
  float a = atan(vAt.y, vAt.x);
  float r = length(vAt) * (1.0 + 0.05 * sin(a * 2.0 + vTint.w * 20.0) + 0.03 * sin(a * 3.0 + vTint.w * 50.0));
  float disc = 1.0 - smoothstep(0.94, 1.0, r);
  float rim = smoothstep(0.55, 0.97, r);
  float side = 0.65 + 0.35 * dot(normalize(vAt + 1e-4), normalize(vec2(uRimDir.x, uRimDir.y) + 1e-4));
  vec2 o = vec2(sin(vTint.w * 40.0), cos(vTint.w * 27.0)) * 0.18;
  float core = 1.0 - smoothstep(0.15, 0.5, length(vAt - o));
  vec3 color = vTint.rgb * (0.04 + 0.085 * rim * side) + uNucleus * core * 0.06;
  gl_FragColor = vec4(color * disc * vLight, 1.0);
}`,
    }),
  );
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -60;
  return mesh;
}
