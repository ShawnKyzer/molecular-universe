import {
  type IUniform,
  type Material,
  MeshBasicMaterial,
  MeshDepthMaterial,
  type Object3D,
  ShaderChunk,
  ShaderMaterial,
  type ShaderMaterialParameters,
} from 'three';
import light from '../shaders/mu_light.glsl?raw';
import noise from '../shaders/mu_noise.glsl?raw';
import presence from '../shaders/mu_presence.glsl?raw';
import studio from '../shaders/mu_studio.glsl?raw';
import type { SceneUniforms } from '../types';
import { shared } from './shared';

Object.assign(ShaderChunk, {
  mu_noise: noise,
  mu_presence: presence,
  mu_light: light,
  mu_studio: studio,
});

export type Uniforms = Record<string, IUniform>;

/** GLSL added to a built-in three material. Every part is optional. */
export interface MaterialPatch {
  /** Names the shader variant; two patches with different code need different keys. */
  key: string;
  uniforms?: Uniforms;
  vertexPars?: string;
  /** Body of `void mu_deform(inout vec3 p, inout vec3 n)`, in object space, before instancing. */
  deform?: string;
  /** Runs at the end of the vertex shader; `transformed` and `mvPosition` are set. */
  vertexEnd?: string;
  fragmentPars?: string;
  /** May change `diffuseColor`. `vMuLocal` is the object-space position in every fragment part. */
  fragmentColor?: string;
  /** May change `roughnessFactor` and `metalnessFactor`. */
  fragmentMaterial?: string;
  /** May change `normal` (view space). */
  fragmentNormal?: string;
  /** May add to `totalEmissiveRadiance`. */
  fragmentEmissive?: string;
  /** May change `gl_FragColor`, linear and before fog. */
  fragmentEnd?: string;
}

const presenceMaterials = new WeakSet<Material>();

/** Adds the dissolve (and an optional patch) to a built-in material. */
export function patchMaterial<T extends Material>(
  material: T,
  uniforms: SceneUniforms,
  patch: MaterialPatch = { key: 'plain' },
): T {
  const all: Uniforms = { ...shared, ...uniforms, ...patch.uniforms };
  // Unlit materials compile their normal code only with an environment map.
  const lit = !(material instanceof MeshBasicMaterial);
  material.onBeforeCompile = (shader) => {
    for (const [name, uniform] of Object.entries(all)) shader.uniforms[name] ??= uniform;
    const pars = `uniform float uTime;\nuniform float uMotion;\n`;
    shader.vertexShader = insertAfter(shader.vertexShader, 'common', [
      pars,
      'varying vec3 vMuPosition;\nvarying vec3 vMuLocal;',
      patch.vertexPars,
      patch.deform && `void mu_deform(inout vec3 p, inout vec3 n) {\n${patch.deform}\n}`,
    ]);
    if (patch.deform && lit) {
      shader.vertexShader = insertAfter(shader.vertexShader, 'beginnormal_vertex', [
        'vec3 muP = position;\nmu_deform(muP, objectNormal);',
      ]);
      shader.vertexShader = insertAfter(shader.vertexShader, 'begin_vertex', ['transformed = muP;']);
    } else if (patch.deform) {
      shader.vertexShader = insertAfter(shader.vertexShader, 'begin_vertex', [
        'vec3 muN = normal;\nmu_deform(transformed, muN);',
      ]);
    }
    shader.vertexShader = insertAfter(shader.vertexShader, 'project_vertex', [
      'vMuLocal = transformed;',
      '#ifdef USE_INSTANCING\nvMuLocal = (instanceMatrix * vec4(transformed, 1.0)).xyz;\n#endif',
      // The dissolve pattern has the same size on every object, whatever its scale.
      'vMuPosition = vMuLocal * length(modelMatrix[0].xyz);',
      patch.vertexEnd,
    ]);
    let fragment = insertAfter(shader.fragmentShader, 'common', [
      pars,
      'varying vec3 vMuLocal;',
      '#include <mu_presence>',
      patch.fragmentPars,
    ]);
    fragment = insertAfter(fragment, 'clipping_planes_fragment', ['mu_presenceDiscard();']);
    fragment = insertAfter(fragment, 'color_fragment', [patch.fragmentColor]);
    fragment = insertAfter(fragment, 'metalnessmap_fragment', [patch.fragmentMaterial]);
    fragment = insertAfter(fragment, 'normal_fragment_maps', [patch.fragmentNormal]);
    fragment = insertAfter(fragment, 'emissivemap_fragment', [patch.fragmentEmissive]);
    shader.fragmentShader = insertAfter(fragment, 'opaque_fragment', [
      patch.fragmentEnd,
      'mu_presenceGlow(gl_FragColor.rgb);',
    ]);
  };
  material.customProgramCacheKey = () => `mu:${patch.key}`;
  presenceMaterials.add(material);
  return material;
}

/** Depth material for shadows of a mesh whose patch deforms vertices. Assign to `customDepthMaterial`. */
export function createDepthMaterial(uniforms: SceneUniforms, patch: MaterialPatch): MeshDepthMaterial {
  const material = new MeshDepthMaterial();
  const all: Uniforms = { ...shared, ...uniforms, ...patch.uniforms };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, all);
    shader.vertexShader = insertAfter(shader.vertexShader, 'common', [
      'uniform float uTime;\nuniform float uMotion;',
      patch.vertexPars,
      patch.deform && `void mu_deform(inout vec3 p, inout vec3 n) {\n${patch.deform}\n}`,
    ]);
    if (patch.deform) {
      shader.vertexShader = insertAfter(shader.vertexShader, 'begin_vertex', [
        'vec3 muN = normal;\nmu_deform(transformed, muN);',
      ]);
    }
  };
  material.customProgramCacheKey = () => `mu-depth:${patch.key}`;
  return material;
}

/**
 * Custom shader material with the shared light, time and presence uniforms. The shader includes
 * `<mu_presence>` in both stages it needs, sets `vMuPosition`, and calls the presence functions itself.
 */
export function createShaderMaterial(
  uniforms: SceneUniforms,
  parameters: ShaderMaterialParameters & { uniforms?: Uniforms },
): ShaderMaterial {
  const { uniforms: own, ...rest } = parameters;
  const material = new ShaderMaterial(rest);
  // Assigned after construction: the constructor would clone and break the shared references.
  material.uniforms = { ...shared, ...uniforms, ...own };
  presenceMaterials.add(material);
  return material;
}

/** Switches the dissolve code of every material under `root`; it costs early depth rejection when on. */
export function setPresenceEnabled(root: Object3D, enabled: boolean): void {
  root.traverse((object) => {
    const material = (object as { material?: Material | Material[] }).material;
    if (!material) return;
    for (const m of Array.isArray(material) ? material : [material]) {
      if (!presenceMaterials.has(m) || 'MU_PRESENCE' in (m.defines ?? {}) === enabled) continue;
      m.defines ??= {};
      if (enabled) m.defines.MU_PRESENCE = '';
      else delete m.defines.MU_PRESENCE;
      m.needsUpdate = true;
    }
  });
}

function insertAfter(source: string, chunk: string, parts: (string | undefined)[]): string {
  const code = parts.filter(Boolean).join('\n');
  if (!code) return source;
  const include = `#include <${chunk}>`;
  if (!source.includes(include)) return source;
  return source.replace(include, () => `${include}\n${code}`);
}
