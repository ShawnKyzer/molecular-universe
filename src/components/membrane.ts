import { type Color, FrontSide, IcosahedronGeometry, Mesh, type ShaderMaterial, Vector3 } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createShaderMaterial, type Uniforms } from '../engine/materials';
import type { SceneContext } from '../types';

export interface MembraneOptions {
  radius: number;
  /** Displacement in world units. */
  amplitude?: number;
  /** Bumps per radius. */
  frequency?: number;
  speed?: number;
  /** Light scattered inside the membrane. */
  tint: Color;
  /** Colour of the grazing edge. */
  edge: Color;
  /** Opacity where the surface faces the camera. */
  clarity?: number;
  detail?: number;
  seed?: number;
  /**
   * Body of `void mu_shape(vec3 d, out vec3 p, out vec3 n)`: surface point and unit normal for the direction
   * `d`, before noise. The default is a sphere of radius `uRadius`.
   */
  shape?: string;
  shapePars?: string;
  uniforms?: Uniforms;
  /** Fragment code that may change `color` and `alpha`; `n`, `v`, `ndv`, `vDirection` are set. */
  surface?: string;
  surfacePars?: string;
}

export interface Membrane {
  mesh: Mesh<IcosahedronGeometry, ShaderMaterial>;
  uniforms: {
    uRadius: { value: number };
    uAmplitude: { value: number };
    uFrequency: { value: number };
    uClarity: { value: number };
    uTint: { value: Color };
    uEdge: { value: Color };
    uOffset: { value: Vector3 };
  };
}

/** Soft translucent skin: noise-displaced, lit through, bright at the edge. Draw it after what it contains. */
export function createMembrane(ctx: SceneContext, options: MembraneOptions): Membrane {
  const seed = options.seed ?? ctx.rng.range(0, 100);
  const uniforms: Membrane['uniforms'] = {
    uRadius: { value: options.radius },
    uAmplitude: { value: options.amplitude ?? options.radius * 0.05 },
    uFrequency: { value: options.frequency ?? 1.6 },
    uClarity: { value: options.clarity ?? 0.16 },
    uTint: { value: options.tint.clone() },
    uEdge: { value: options.edge.clone() },
    uOffset: { value: new Vector3(seed, seed * 1.7, seed * 0.3) },
  };
  // Indexed: shared vertices are shaded once.
  const source = new IcosahedronGeometry(1, options.detail ?? 48);
  source.deleteAttribute('uv');
  source.deleteAttribute('normal');
  const geometry = ctx.track.add(mergeVertices(source, 1e-5)) as IcosahedronGeometry;
  const material = ctx.track.add(
    createShaderMaterial(ctx.uniforms, {
      side: FrontSide,
      transparent: true,
      depthWrite: true,
      defines: { MU_SPEED: (options.speed ?? 0.12).toFixed(3) },
      uniforms: { ...uniforms, ...options.uniforms },
      vertexShader: /* glsl */ `
#include <mu_noise>
uniform float uTime;
uniform float uMotion;
uniform float uRadius;
uniform float uAmplitude;
uniform float uFrequency;
uniform vec3 uOffset;
varying vec3 vMuPosition;
varying vec3 vNormalW;
varying vec3 vWorld;
varying vec3 vDirection;
varying float vDepth;
${options.shapePars ?? ''}
void mu_shape(vec3 d, out vec3 p, out vec3 n) {
${options.shape ?? 'p = d * uRadius;\nn = d;'}
}
void main() {
  vec3 p;
  vec3 n;
  mu_shape(position, p, n);
  vec3 q = p / uRadius;
  vec3 drift = uOffset + vec3(0.31, 0.17, -0.23) * uTime * MU_SPEED;
  vec4 a = mu_snoiseGrad(q * uFrequency + drift);
  vec4 b = mu_snoiseGrad(q * uFrequency * 2.7 - drift * 1.3);
  float amplitude = uAmplitude * mix(0.5, 1.0, uMotion);
  vec3 slope = (a.xyz * uFrequency + b.xyz * uFrequency * 2.7 * 0.22) * amplitude / uRadius;
  p += n * (a.w + b.w * 0.22) * amplitude;
  n = normalize(n - (slope - n * dot(slope, n)));
  vec4 world = modelMatrix * vec4(p, 1.0);
  vec4 mv = viewMatrix * world;
  vWorld = world.xyz;
  vNormalW = mat3(modelMatrix) * n;
  vMuPosition = p;
  vDirection = position;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: /* glsl */ `
#include <mu_presence>
#include <mu_light>
#include <mu_studio>
uniform float uTime;
uniform float uClarity;
uniform float uRadius;
uniform vec3 uTint;
uniform vec3 uEdge;
varying vec3 vNormalW;
varying vec3 vWorld;
varying vec3 vDirection;
varying float vDepth;
${options.surfacePars ?? ''}
void main() {
  mu_presenceDiscard();
  vec3 n = normalize(vNormalW);
  vec3 v = normalize(cameraPosition - vWorld);
  float ndv = clamp(dot(n, v), 0.0, 1.0);
  float rim = pow(1.0 - ndv, 2.6);
  float line = pow(1.0 - ndv, 7.0);
  // Speckle of proteins and lipids in the skin.
  float grain = mu_snoise(vMuPosition / uRadius * 26.0);
  float speckle = smoothstep(0.35, 0.95, grain) * 0.5 + 0.5 * smoothstep(0.2, 0.9, mu_snoise(vMuPosition / uRadius * 61.0));
  vec3 lit = mu_wrapLight(n, 0.7);
  // Light entering from behind glows through the thin edge.
  vec3 through = uRimColor * pow(clamp(dot(-v, uRimDir) * 0.5 + 0.5, 0.0, 1.0), 2.0);
  vec3 color = uTint * (lit * 0.55 + through * 0.5) * (0.55 + 0.45 * speckle);
  color += uEdge * (rim * 0.75 + line * 0.9) * (0.55 + 0.45 * lit);
  color += mu_specular(n, v, 90.0) * 0.55;
  vec3 mirror = mu_studio(reflect(-v, n)) * (0.03 + 0.5 * pow(1.0 - ndv, 5.0)) * uEnv;
  color += mirror * 0.5;
  float alpha = clamp(uClarity + rim * 0.85 + speckle * uClarity * 0.6 + dot(mirror, vec3(0.2)), 0.0, 1.0);
${options.surface ?? ''}
  color = mu_applyFog(color, vDepth);
  gl_FragColor = vec4(color, alpha);
  mu_presenceGlow(gl_FragColor.rgb);
}`,
    }),
  );
  const mesh = new Mesh(geometry, material);
  mesh.renderOrder = 20;
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}
