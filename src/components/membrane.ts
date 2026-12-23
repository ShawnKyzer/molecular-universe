import {
  BackSide,
  type BufferGeometry,
  type Color,
  FrontSide,
  IcosahedronGeometry,
  Mesh,
  type ShaderMaterial,
  Vector3,
} from 'three';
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
  /** Replaces the icosphere; its `position` arrives as `d` in `shape`. Tracked by the caller. */
  geometry?: BufferGeometry;
  /** Draws the inside of the far wall instead, dimmer. Put it before the contents. */
  back?: boolean;
  /**
   * Body of `void mu_shape(vec3 d, out vec3 p, out vec3 n)`: surface point and unit normal for the direction
   * `d`, before noise. The default is a sphere of radius `uRadius`. It may lower `muRough` to calm the noise.
   */
  shape?: string;
  shapePars?: string;
  uniforms?: Uniforms;
  /** Fragment code that may change `color` and `alpha`; `n`, `v`, `ndv`, `vDirection` are set. */
  surface?: string;
  surfacePars?: string;
}

export interface Membrane {
  mesh: Mesh<BufferGeometry, ShaderMaterial>;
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

/** Slow undulation of the skin. Needs `mu_noise`, `uTime` and `uMotion`; displaces `p` and tilts `n`. */
export const MEMBRANE_RIPPLE = /* glsl */ `
uniform float uRadius;
uniform float uAmplitude;
uniform float uFrequency;
uniform vec3 uOffset;
void mu_ripple(inout vec3 p, inout vec3 n, float rough) {
  vec3 q = p / uRadius;
  vec3 drift = uOffset + vec3(0.31, 0.17, -0.23) * uTime * MU_SPEED;
  vec4 a = mu_snoiseGrad(q * uFrequency + drift);
  vec4 b = mu_snoiseGrad(q * uFrequency * 2.7 - drift * 1.3);
  float amplitude = uAmplitude * mix(0.5, 1.0, uMotion) * rough;
  vec3 slope = (a.xyz * uFrequency + b.xyz * uFrequency * 2.7 * 0.22) * amplitude / uRadius;
  p += n * (a.w + b.w * 0.22) * amplitude;
  n = normalize(n - (slope - n * dot(slope, n)));
}`;

/**
 * Soft translucent skin: noise-displaced, folded, lit through, clear in the middle and bright at a thin edge.
 * Draw it after what it contains.
 */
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
  const material = ctx.track.add(
    createShaderMaterial(ctx.uniforms, {
      side: options.back ? BackSide : FrontSide,
      transparent: true,
      depthWrite: true,
      defines: { MU_SPEED: (options.speed ?? 0.12).toFixed(3), ...(options.back && { MU_BACK: '' }) },
      uniforms: { ...uniforms, ...options.uniforms },
      vertexShader: /* glsl */ `
#include <mu_noise>
uniform float uTime;
uniform float uMotion;
varying vec3 vMuPosition;
varying vec3 vNormalW;
varying vec3 vWorld;
varying vec3 vDirection;
varying vec3 vViewLocal;
varying float vDepth;
float muRough = 1.0;
${MEMBRANE_RIPPLE}
${options.shapePars ?? ''}
void mu_shape(vec3 d, out vec3 p, out vec3 n) {
${options.shape ?? 'p = d * uRadius;\nn = d;'}
}
void main() {
  vec3 p;
  vec3 n;
  mu_shape(position, p, n);
  mu_ripple(p, n, muRough);
  mat3 m = mat3(modelMatrix);
  vec4 world = modelMatrix * vec4(p, 1.0);
  vec4 mv = viewMatrix * world;
  vWorld = world.xyz;
  vNormalW = m * n;
  vMuPosition = p;
  // Towards the camera in object space, for a rotation with uniform scale.
  vViewLocal = (cameraPosition - world.xyz) * m;
  vDirection = position;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: /* glsl */ `
#include <mu_presence>
#include <mu_light>
#include <mu_studio>
uniform mat4 modelMatrix;
uniform float uTime;
uniform float uClarity;
uniform float uRadius;
uniform vec3 uOffset;
uniform vec3 uTint;
uniform vec3 uEdge;
varying vec3 vNormalW;
varying vec3 vWorld;
varying vec3 vDirection;
varying vec3 vViewLocal;
varying float vDepth;
${options.surfacePars ?? ''}
void main() {
  mu_presenceDiscard();
  vec3 n = normalize(vNormalW);
  vec3 v = normalize(cameraPosition - vWorld);
  #ifdef MU_BACK
  n = -n;
  #endif
  float ndv = clamp(dot(n, v), 0.0, 1.0);
  float edge = 1.0 - ndv;
  vec3 q = vMuPosition / uRadius;

  // Folds: rounded creases that wander over the skin, with finer ruffles riding on them.
  vec4 fold = mu_snoiseGrad(q * 3.1 + uOffset + vec3(0.0, uTime * 0.012, 0.0));
  float crease = 1.0 / sqrt(fold.w * fold.w + 0.015);
  float ridge = 1.0 - min(1.0, sqrt(fold.w * fold.w + 0.015) * 1.9);
  vec3 bump = fold.xyz * fold.w * crease * 0.055;
  #ifndef MU_BACK
  vec4 ruffle = mu_snoiseGrad(q * 10.5 + fold.xyz * 0.1 - uOffset);
  bump -= ruffle.xyz * 0.022;
  float grain = mu_snoise(q * 58.0);
  #else
  vec4 ruffle = vec4(0.0);
  float grain = 0.0;
  #endif
  bump = mat3(modelMatrix) * bump;
  vec3 nf = normalize(n + bump - n * dot(bump, n));
  float ndf = clamp(dot(nf, v), 0.0, 1.0);

  // Cytoplasm clouds at two depths behind the skin; they slide against it as the view turns.
  vec3 inward = normalize(vViewLocal);
  float cloud = 0.5 + 0.5 * mu_snoise((q - inward * 0.28) * 2.3 + uOffset.zxy + uTime * 0.02);
  float deep = 0.5 + 0.5 * mu_snoise((q - inward * 0.7) * 1.7 - uOffset.yzx - uTime * 0.014);
  float body = cloud * cloud * 0.6 + deep * deep * 0.5;

  float line = pow(edge, 11.0);
  float halo = pow(edge, 3.4);
  float broad = edge * edge;
  // A darker gap just inside the bright line separates the skin from the glow behind it.
  float gap = smoothstep(0.5, 0.74, edge) * (1.0 - smoothstep(0.78, 0.93, edge));
  vec3 lit = mu_wrapLight(nf, 0.65);
  vec3 soft = mu_wrapLight(n, 1.0);
  // Light entering from behind scatters forward and leaves through the rim.
  vec3 through = uRimColor * pow(clamp(dot(-v, uRimDir) * 0.5 + 0.5, 0.0, 1.0), 3.0)
    + uKeyColor * 0.35 * pow(clamp(dot(-v, uKeyDir) * 0.5 + 0.5, 0.0, 1.0), 2.0);
  vec3 deepTint = uTint * mix(vec3(0.55, 0.75, 1.0), vec3(1.0), clamp(body, 0.0, 1.0));

  vec3 color = deepTint * (soft * 0.35 + through * 0.5) * (0.35 + 0.95 * body);
  color += uTint * lit * (0.10 + 0.32 * ridge * ridge + 0.12 * max(ruffle.w, 0.0)) * (0.35 + broad);
  color += uEdge * (halo * (0.35 + 0.35 * ridge + 0.2 * ruffle.w) * (1.0 - 0.45 * gap) + line * 1.15) * (0.3 + 0.6 * soft);
  color += uTint * smoothstep(0.45, 0.9, grain) * (0.10 + 0.25 * broad) * lit;
  vec3 gloss = mu_specular(nf, v, 160.0) * 0.5 + mu_specular(nf, v, 22.0) * 0.05;
  vec3 mirror = mu_studio(reflect(-v, normalize(mix(n, nf, 0.6)))) * (0.012 + 0.35 * pow(1.0 - ndf, 5.0)) * uEnv * 0.5;
  float alpha = uClarity * (0.45 + 0.9 * body + 0.5 * ridge * ridge) + broad * 0.22 + halo * 0.4 * (1.0 - 0.5 * gap)
    + line * 0.6 + smoothstep(0.45, 0.9, grain) * uClarity * 0.35;
  #ifdef MU_BACK
  gloss *= 0.0;
  mirror *= 0.0;
  color *= 0.6;
  alpha *= 0.6;
  #endif
  // Highlights sit on top of the skin, so they must not dim where it is clear.
  float shine = max(max(gloss.r + mirror.r, gloss.g + mirror.g), gloss.b + mirror.b);
  alpha = clamp(alpha + shine, 0.0, 1.0);
  color += (gloss + mirror) / max(alpha, 0.05);
${options.surface ?? ''}
  color = mu_applyFog(color, vDepth);
  gl_FragColor = vec4(color, alpha);
  mu_presenceGlow(gl_FragColor.rgb);
}`,
    }),
  );
  const mesh = new Mesh(options.geometry ?? sphere(ctx, options.detail ?? 48), material);
  mesh.renderOrder = options.back ? -5 : 20;
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}

/** Indexed: shared vertices are shaded once. */
function sphere(ctx: SceneContext, detail: number): BufferGeometry {
  const source = new IcosahedronGeometry(1, detail);
  source.deleteAttribute('uv');
  source.deleteAttribute('normal');
  return ctx.track.add(mergeVertices(source, 1e-5));
}
