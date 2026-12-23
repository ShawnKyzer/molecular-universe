import {
  type DepthTexture,
  HalfFloatType,
  type PerspectiveCamera,
  ShaderMaterial,
  Vector2,
  type WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const COC = /* glsl */ `
uniform sampler2D tDepth;
uniform vec2 uClip;
uniform float uFocus;
uniform float uAperture;
uniform float uMaxRadius;
// Signed blur radius in full-resolution pixels: negative in front of the focus plane.
float coc(vec2 uv) {
  float z = texture2D(tDepth, uv).x;
  float depth = uClip.x * uClip.y / (uClip.y - z * (uClip.y - uClip.x));
  float c = (1.0 - uFocus / depth) * uAperture * uMaxRadius * 1.6;
  return clamp(c, -uMaxRadius, uMaxRadius);
}`;

const PREFILTER = /* glsl */ `
uniform sampler2D tColor;
uniform vec2 uTexel;
varying vec2 vUv;
${COC}
void main() {
  vec4 sum = vec4(0.0);
  float nearest = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 uv = vUv + (vec2(i & 1, i >> 1) - 0.5) * uTexel;
    vec3 c = min(texture2D(tColor, uv).rgb, vec3(12.0));
    float w = 1.0 / (1.0 + max(c.r, max(c.g, c.b)));
    sum += vec4(c * w, w);
    nearest += coc(uv);
  }
  gl_FragColor = vec4(sum.rgb / sum.a, nearest * 0.25);
}`;

const GATHER = /* glsl */ `
uniform sampler2D tHalf;
uniform vec2 uTexel;
uniform float uMaxRadius;
varying vec2 vUv;
const float GOLDEN = 2.39996323;
float interleaved(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec4 center = texture2D(tHalf, vUv);
  vec3 far = center.rgb;
  float farWeight = 1.0;
  vec3 near = vec3(0.0);
  float nearWeight = 0.0;
  float turn = interleaved(gl_FragCoord.xy) * 6.2831853;
  for (int i = 0; i < TAPS; i++) {
    float r = sqrt((float(i) + 0.5) / float(TAPS)) * uMaxRadius;
    float a = float(i) * GOLDEN + turn;
    vec4 s = texture2D(tHalf, vUv + vec2(cos(a), sin(a)) * r * uTexel);
    // Background samples may not spread over anything sharper in front of them.
    float limit = s.a > center.a ? max(abs(center.a), 0.0) : s.a;
    float wf = smoothstep(r - 1.5, r + 1.5, max(limit, 0.0));
    far += s.rgb * wf;
    farWeight += wf;
    float wn = smoothstep(r - 1.5, r + 1.5, -s.a);
    near += s.rgb * wn;
    nearWeight += wn;
  }
  far /= farWeight;
  float coverage = clamp(nearWeight / float(TAPS) * 2.2, 0.0, 1.0);
  vec3 color = mix(far, near / max(nearWeight, 1e-4), coverage);
  gl_FragColor = vec4(color, coverage);
}`;

const COMPOSITE = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tBlur;
uniform vec2 uBlurTexel;
varying vec2 vUv;
${COC}
void main() {
  vec4 sharp = texture2D(tColor, vUv);
  // Tent filter hides the per-pixel rotation of the gather.
  vec4 blur = texture2D(tBlur, vUv) * 0.25;
  blur += (texture2D(tBlur, vUv + vec2(uBlurTexel.x, 0.0)) + texture2D(tBlur, vUv - vec2(uBlurTexel.x, 0.0))
    + texture2D(tBlur, vUv + vec2(0.0, uBlurTexel.y)) + texture2D(tBlur, vUv - vec2(0.0, uBlurTexel.y))) * 0.125;
  blur += (texture2D(tBlur, vUv + uBlurTexel) + texture2D(tBlur, vUv - uBlurTexel)
    + texture2D(tBlur, vUv + uBlurTexel * vec2(1.0, -1.0)) + texture2D(tBlur, vUv + uBlurTexel * vec2(-1.0, 1.0))) * 0.0625;
  float k = max(smoothstep(0.7, 2.6, abs(coc(vUv))), blur.a);
  gl_FragColor = vec4(mix(sharp.rgb, blur.rgb, k), sharp.a);
}`;

/** Half-resolution gather blur driven by the scene's own depth, so shader-animated geometry blurs correctly. */
export class DepthOfFieldPass extends Pass {
  /** Read by WebGLRenderer.setEffects: asks for a depth texture through `setDepthTexture`. */
  readonly needsDepthTexture = true;
  #half = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  #blur = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  #coc = {
    tDepth: { value: null as DepthTexture | null },
    uClip: { value: new Vector2(0.1, 400) },
    uFocus: { value: 32 },
    uAperture: { value: 0.3 },
    uMaxRadius: { value: 20 },
  };
  #uTexel = { value: new Vector2() };
  #uBlurTexel = { value: new Vector2() };
  #prefilter = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: PREFILTER,
    depthTest: false,
    depthWrite: false,
  });
  #gather = new ShaderMaterial({
    defines: { TAPS: 32 },
    vertexShader: VERTEX,
    fragmentShader: GATHER,
    depthTest: false,
    depthWrite: false,
  });
  #composite = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: COMPOSITE,
    depthTest: false,
    depthWrite: false,
  });
  #quad = new FullScreenQuad(this.#prefilter);

  constructor() {
    super();
    this.#prefilter.uniforms = { ...this.#coc, uTexel: this.#uTexel, tColor: { value: null } };
    this.#gather.uniforms = {
      uTexel: this.#uTexel,
      uMaxRadius: this.#coc.uMaxRadius,
      tHalf: { value: this.#half.texture },
    };
    this.#composite.uniforms = {
      ...this.#coc,
      uBlurTexel: this.#uBlurTexel,
      tColor: { value: null },
      tBlur: { value: this.#blur.texture },
    };
  }

  /** 0 disables the pass. */
  setTaps(taps: number): void {
    this.enabled = taps > 0;
    if (taps > 0 && this.#gather.defines.TAPS !== taps) {
      this.#gather.defines.TAPS = taps;
      this.#gather.needsUpdate = true;
    }
  }

  setLens(camera: PerspectiveCamera, focus: number, aperture: number): void {
    this.#coc.uClip.value.set(camera.near, camera.far);
    this.#coc.uFocus.value = focus;
    this.#coc.uAperture.value = aperture;
  }

  setDepthTexture(depth: DepthTexture): void {
    this.#coc.tDepth.value = depth;
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, width >> 1);
    const h = Math.max(1, height >> 1);
    this.#half.setSize(w, h);
    this.#blur.setSize(w, h);
    this.#uTexel.value.set(1 / width, 1 / height);
    this.#uBlurTexel.value.set(1 / w, 1 / h);
    // Blur scales with the picture, so 4K and 1080p look alike.
    this.#coc.uMaxRadius.value = Math.min(width, height) * 0.022;
  }

  override render(
    renderer: WebGLRenderer,
    writeBuffer: WebGLRenderTarget,
    readBuffer: WebGLRenderTarget,
  ): void {
    this.#prefilter.uniforms.tColor!.value = readBuffer.texture;
    this.#composite.uniforms.tColor!.value = readBuffer.texture;
    this.#draw(renderer, this.#prefilter, this.#half);
    this.#draw(renderer, this.#gather, this.#blur);
    this.#draw(renderer, this.#composite, writeBuffer);
  }

  #draw(renderer: WebGLRenderer, material: ShaderMaterial, target: WebGLRenderTarget): void {
    renderer.setRenderTarget(target);
    this.#quad.material = material;
    this.#quad.render(renderer);
  }

  override dispose(): void {
    this.#half.dispose();
    this.#blur.dispose();
    this.#prefilter.dispose();
    this.#gather.dispose();
    this.#composite.dispose();
    this.#quad.dispose();
  }
}
