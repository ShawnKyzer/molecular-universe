import {
  AdditiveBlending,
  BackSide,
  Color,
  ConeGeometry,
  DirectionalLight,
  DoubleSide,
  FogExp2,
  Group,
  Mesh,
  PCFShadowMap,
  type Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  type WebGLRenderer,
} from 'three';
import type { LightPreset, Palette } from '../types';
import './materials';
import { shared } from './shared';

const HERO_RADIUS = 14;
const LIGHT_DISTANCE = 60;

export function createLightPreset(): LightPreset {
  return {
    key: new Color(),
    fill: new Color(),
    rim: new Color(),
    keyDir: new Vector3(0, 1, 0),
    intensity: 1,
    env: 1,
    fogDensity: 0.01,
    shaft: 0.5,
  };
}

export function lerpLights(a: LightPreset, b: LightPreset, k: number, out: LightPreset): LightPreset {
  out.key.lerpColors(a.key, b.key, k);
  out.fill.lerpColors(a.fill, b.fill, k);
  out.rim.lerpColors(a.rim, b.rim, k);
  out.keyDir.lerpVectors(a.keyDir, b.keyDir, k).normalize();
  for (const name of ['intensity', 'env', 'fogDensity', 'shaft'] as const) {
    out[name] = a[name] + (b[name] - a[name]) * k;
  }
  return out;
}

/** Key, fill, rim, fog, light shafts and the backdrop. The number of lights never changes, so programs are reused. */
export class LightRig {
  readonly root = new Group();
  #key = new DirectionalLight();
  #fill = new DirectionalLight();
  #rim = new DirectionalLight();
  #fog = new FogExp2(0x030812, 0.01);
  #scene: Scene;
  #shafts: Mesh<ConeGeometry, ShaderMaterial>[] = [];
  #shaftGroup = new Group();
  #backdrop: Mesh<SphereGeometry, ShaderMaterial>;
  #uTime = { value: 0 };

  constructor(scene: Scene) {
    this.#scene = scene;
    scene.fog = this.#fog;
    const { shadow } = this.#key;
    shadow.camera.left = shadow.camera.bottom = -HERO_RADIUS;
    shadow.camera.right = shadow.camera.top = HERO_RADIUS;
    shadow.camera.near = LIGHT_DISTANCE - 2.5 * HERO_RADIUS;
    shadow.camera.far = LIGHT_DISTANCE + 2.5 * HERO_RADIUS;
    shadow.bias = -0.0004;
    shadow.normalBias = 0.04;
    shadow.radius = 3;
    this.root.add(this.#key, this.#key.target, this.#fill, this.#rim, this.#shaftGroup);

    const geometry = new ConeGeometry(1, 1, 48, 1, true).translate(0, -0.5, 0);
    for (let i = 0; i < 3; i++) {
      const material = new ShaderMaterial({
        vertexShader: SHAFT_VERTEX,
        fragmentShader: SHAFT_FRAGMENT,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        blending: AdditiveBlending,
      });
      material.uniforms = {
        ...shared,
        uTime: this.#uTime,
        uStrength: { value: 0 },
        uSeed: { value: i * 7.31 },
      };
      const mesh = new Mesh(geometry, material);
      mesh.position.set((i - 1) * 9 + 1.5, 0, (i - 1) * -5 - 6);
      mesh.scale.set(9 + i * 2.5, 95, 9 + i * 2.5);
      mesh.frustumCulled = false;
      mesh.renderOrder = 50;
      this.#shafts.push(mesh);
      this.#shaftGroup.add(mesh);
    }

    const backdrop = new ShaderMaterial({
      vertexShader: BACKDROP_VERTEX,
      fragmentShader: BACKDROP_FRAGMENT,
      side: BackSide,
      depthWrite: false,
    });
    backdrop.uniforms = { ...shared, uTime: this.#uTime };
    this.#backdrop = new Mesh(new SphereGeometry(300, 32, 16), backdrop);
    this.#backdrop.frustumCulled = false;
    this.#backdrop.renderOrder = -100;
    this.root.add(this.#backdrop);
  }

  setShadows(renderer: WebGLRenderer, size: number): void {
    renderer.shadowMap.type = PCFShadowMap;
    // Toggling castShadow would recompile every lit material; an enabled map of size 0 is not allowed either.
    renderer.shadowMap.enabled = size > 0;
    this.#key.castShadow = size > 0;
    if (size > 0 && this.#key.shadow.mapSize.x !== size) {
      this.#key.shadow.mapSize.set(size, size);
      this.#key.shadow.map?.dispose();
      this.#key.shadow.map = null;
    }
  }

  setPalette(palette: Palette): void {
    shared.uFogColor.value.copy(palette.background);
    this.#fog.color.copy(palette.background);
  }

  /** `shadow` fades cast shadows while a scene dissolves. */
  apply(preset: LightPreset, time: number, cameraPosition: Vector3, shadow: number): void {
    const { intensity } = preset;
    this.#key.color.copy(preset.key);
    this.#key.intensity = 2.3 * intensity;
    this.#key.position.copy(preset.keyDir).normalize().multiplyScalar(LIGHT_DISTANCE);
    this.#key.shadow.intensity = shadow;
    // Fill from the opposite side near eye level, rim from behind.
    this.#fill.color.copy(preset.fill);
    this.#fill.intensity = 0.9 * intensity;
    this.#fill.position.set(-preset.keyDir.x, 0.15, Math.abs(preset.keyDir.z) + 0.3).normalize();
    this.#rim.color.copy(preset.rim);
    this.#rim.intensity = 2.2 * intensity;
    this.#rim.position.set(-preset.keyDir.x * 0.8, 0.45, -1).normalize();
    this.#scene.environmentIntensity = preset.env;
    this.#fog.density = preset.fogDensity;

    shared.uKeyDir.value.copy(this.#key.position).normalize();
    shared.uFillDir.value.copy(this.#fill.position);
    shared.uRimDir.value.copy(this.#rim.position);
    // Divided by pi so custom shaders match three's Lambert term.
    shared.uKeyColor.value.copy(preset.key).multiplyScalar(this.#key.intensity / Math.PI);
    shared.uFillColor.value.copy(preset.fill).multiplyScalar(this.#fill.intensity / Math.PI);
    shared.uRimColor.value.copy(preset.rim).multiplyScalar(this.#rim.intensity / Math.PI);
    shared.uFogDensity.value = preset.fogDensity;
    shared.uEnv.value = preset.env;

    this.#uTime.value = time;
    this.#backdrop.position.copy(cameraPosition);
    this.#shaftGroup.position.copy(preset.keyDir).normalize().multiplyScalar(48);
    this.#shaftGroup.quaternion.setFromUnitVectors(UP, shared.uKeyDir.value);
    for (const shaft of this.#shafts) shaft.material.uniforms.uStrength!.value = preset.shaft;
    this.#shaftGroup.visible = preset.shaft > 0.001;
  }

  dispose(): void {
    this.#key.dispose();
    this.#fill.dispose();
    this.#rim.dispose();
    for (const shaft of this.#shafts) shaft.material.dispose();
    this.#shafts[0]?.geometry.dispose();
    this.#backdrop.geometry.dispose();
    this.#backdrop.material.dispose();
  }
}

const UP = new Vector3(0, 1, 0);

const SHAFT_VERTEX = /* glsl */ `
varying vec3 vLocal;
varying vec3 vNormalV;
varying vec3 vView;
void main() {
  vLocal = position;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = mv.xyz;
  vNormalV = normalMatrix * normal;
  gl_Position = projectionMatrix * mv;
}`;

const SHAFT_FRAGMENT = /* glsl */ `
#include <mu_noise>
uniform vec3 uKeyColor;
uniform float uTime;
uniform float uStrength;
uniform float uSeed;
varying vec3 vLocal;
varying vec3 vNormalV;
varying vec3 vView;
void main() {
  float along = -vLocal.y;
  float facing = abs(dot(normalize(vNormalV), normalize(vView)));
  float body = pow(facing, 2.5) * smoothstep(0.0, 0.12, along) * (1.0 - smoothstep(0.35, 1.0, along));
  float angle = atan(vLocal.z, vLocal.x);
  vec2 ring = vec2(cos(angle), sin(angle));
  float beams = 0.55 + 0.45 * mu_snoise(vec3(ring * 1.9 + uSeed, uTime * 0.035));
  float dust = 0.75 + 0.25 * mu_snoise(vec3(ring * 1.2, along * 7.0 + uTime * 0.05 + uSeed));
  float nearFade = smoothstep(4.0, 22.0, length(vView));
  gl_FragColor = vec4(uKeyColor * body * beams * dust * nearFade * uStrength * 0.075, 1.0);
}`;

const BACKDROP_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position.z = gl_Position.w * 0.99999;
}`;

const BACKDROP_FRAGMENT = /* glsl */ `
#include <mu_noise>
uniform vec3 uFogColor;
uniform vec3 uKeyDir;
uniform vec3 uFillColor;
uniform vec3 uRimColor;
uniform float uTime;
varying vec3 vDir;
// Navy with a barely visible glow, so the frame has a horizon without looking grey.
void main() {
  vec3 d = normalize(vDir);
  float cloud = 0.5 + 0.5 * mu_snoise(d * 1.6 + vec3(0.0, uTime * 0.006, 0.0));
  float fine = 0.5 + 0.5 * mu_snoise(d * 4.1 - vec3(uTime * 0.008, 0.0, 0.0));
  float haze = cloud * (0.65 + 0.35 * fine);
  vec3 tint = uFillColor * smoothstep(-0.7, 0.9, d.x) + uRimColor * (1.0 - smoothstep(-0.9, 0.7, d.x)) * 0.5;
  vec3 color = uFogColor * (0.75 + 0.5 * haze) + tint * 0.012 * haze * haze;
  gl_FragColor = vec4(color, 1.0);
}`;
