import { Color, ShaderMaterial, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

/** Lifts shadows to navy, darkens corners, and adds fine grain and dither against banding. */
export class GradePass extends Pass {
  #material = new ShaderMaterial({
    uniforms: {
      tDiffuse: { value: null },
      uTime: { value: 0 },
      uLift: { value: new Color() },
      uAspect: { value: 1 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float uTime;
      uniform vec3 uLift;
      uniform float uAspect;
      varying vec2 vUv;
      float hash(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * 0.1031);
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      // Slope of linear light per display code value, so noise has equal strength in shadows and highlights.
      vec3 perCode(vec3 c) {
        vec3 v = clamp(c, 0.0, 1.0);
        return mix(vec3(1.0 / 12.92), 2.2 * pow(v, vec3(1.2 / 2.2)), step(0.0031308, v));
      }
      void main() {
        vec3 color = max(texture2D(tDiffuse, vUv).rgb, 0.0);
        float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
        color += uLift * 0.35 * exp(-luma * 60.0);
        vec2 q = (vUv - 0.5) * vec2(min(uAspect, 1.6) / 1.6, 1.0);
        color *= 1.0 - 0.25 * smoothstep(0.25, 0.78, length(q));
        vec2 seed = gl_FragCoord.xy + fract(uTime) * vec2(619.0, 383.0);
        float a = hash(seed);
        float b = hash(seed + 71.7);
        float grain = (hash(seed * 0.5 + 13.1) - 0.5) * 0.012 * smoothstep(0.0, 0.25, luma);
        color += perCode(color) * ((a + b - 1.0) / 255.0 + grain);
        gl_FragColor = vec4(max(color, 0.0), 1.0);
      }`,
    depthTest: false,
    depthWrite: false,
  });
  #quad = new FullScreenQuad(this.#material);

  setTime(time: number): void {
    this.#material.uniforms.uTime!.value = time;
  }

  setLift(color: Color): void {
    (this.#material.uniforms.uLift!.value as Color).copy(color);
  }

  override setSize(width: number, height: number): void {
    this.#material.uniforms.uAspect!.value = width / height;
  }

  override render(
    renderer: WebGLRenderer,
    writeBuffer: WebGLRenderTarget,
    readBuffer: WebGLRenderTarget,
  ): void {
    this.#material.uniforms.tDiffuse!.value = readBuffer.texture;
    renderer.setRenderTarget(writeBuffer);
    this.#quad.render(renderer);
  }

  override dispose(): void {
    this.#material.dispose();
    this.#quad.dispose();
  }
}
